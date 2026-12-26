// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A signed certificate on its way to a station, for the operator's Sign, the
// PKI providers and the local CA. The certificate is stored as active before
// it is sent: a station that installs it signs in with it (A02.FR.08) whether
// or not its answer arrived. `confirmed_at` is what the station said or
// showed. The certificate before it stays active (A02.FR.28).

import 'reflect-metadata';
import crypto, { webcrypto } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import type postgres from 'postgres';
import { certificateAuditLog, writeAudit } from '@evtivity/database';
import { createLogger, publishOcppCommand } from '@evtivity/lib';
import type { PubSubClient } from '@evtivity/lib';

x509.cryptoProvider.set(webcrypto as unknown as Crypto);

const logger = createLogger('station-certificate-signing');

/** What the station said to the certificate of a request; null while none was sent. */
export type CsrStationStatus = 'sent' | 'installed' | 'refused';

/** The first certificate of a PEM chain, or null. */
function leafPem(chain: string): string | null {
  return chain.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)?.[0] ?? null;
}

/** The fields of a PEM certificate the station_certificates mirror keeps. */
function describeCertificate(pem: string | null): {
  serialNumber: string;
  issuer: string;
  subject: string;
  validFrom: Date;
  validTo: Date;
} | null {
  if (pem == null) return null;
  try {
    const cert = new crypto.X509Certificate(pem);
    return {
      serialNumber: cert.serialNumber,
      issuer: cert.issuer.replace(/\n/g, ', ').slice(0, 500),
      subject: cert.subject.replace(/\n/g, ', ').slice(0, 500),
      validFrom: new Date(cert.validFrom),
      validTo: new Date(cert.validTo),
    };
  } catch {
    // fail-open: an unparseable certificate is reported to the caller as null
    return null;
  }
}

export type SignedChainProblem =
  | 'not_a_certificate'
  | 'other_key'
  | 'wrong_order'
  | 'expired'
  | 'not_yet_valid';

/** The clock of the authority may be a little ahead of ours. */
const CLOCK_TOLERANCE_MS = 5 * 60_000;

const CERTIFICATE_BLOCKS = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

/**
 * Why a signed chain cannot answer a certificate request, or null. The first
 * certificate must carry the public key of the request (no other certificate
 * works with the station's private key; wrong_order: it is further down the
 * chain) and be valid now.
 */
export function signedChainProblem(
  chain: string,
  csrPem: string,
  now: Date = new Date(),
): SignedChainProblem | null {
  const pem = leafPem(chain);
  const fields = describeCertificate(pem);
  if (pem == null || fields == null) return 'not_a_certificate';
  const hasRequestKey = (certificate: string): boolean => {
    try {
      const key = Buffer.from(new x509.X509Certificate(certificate).publicKey.rawData);
      return key.equals(Buffer.from(new x509.Pkcs10CertificateRequest(csrPem).publicKey.rawData));
    } catch {
      // fail-open: a key that cannot be read is not the key of the request, the chain is refused
      return false;
    }
  };
  if (!hasRequestKey(pem)) {
    const inChain = (chain.match(CERTIFICATE_BLOCKS) ?? []).some(hasRequestKey);
    return inChain ? 'wrong_order' : 'other_key';
  }
  if (fields.validTo <= now) return 'expired';
  return fields.validFrom.getTime() > now.getTime() + CLOCK_TOLERANCE_MS ? 'not_yet_valid' : null;
}

/** The subject of a certificate request, for the operator's list; null when it does not parse. */
export function csrSubject(csrPem: string): string | null {
  try {
    return new x509.Pkcs10CertificateRequest(csrPem).subject;
  } catch {
    // fail-open: the list shows the request without a subject
    return null;
  }
}

export type SendSignedCertificateResult = 'sent' | 'not_open' | 'revoked' | SignedChainProblem;

/**
 * Stores the signed certificate of a request and sends it to the station with
 * the requestId of its SignCertificate (A02.FR.25). Request and certificate
 * change in one transaction before the send. With `repeat` (the operator) a
 * request already signed goes again unless the station installed its
 * certificate; without it (a provider's event) a signed request sends nothing
 * (P7). A certificate somebody revoked is never sent again; only one the
 * station itself refused comes back. A failed publish throws: the request then says Sent, and Sign can be
 * repeated.
 */
export async function sendSignedCertificate(
  sql: postgres.Sql,
  pubsub: PubSubClient,
  input: {
    csrId: number | null;
    certificateChain: string;
    providerReference?: string;
    repeat: boolean;
  },
): Promise<SendSignedCertificateResult> {
  const leaf = leafPem(input.certificateChain);
  const fields = describeCertificate(leaf);
  if (leaf == null || fields == null) return 'not_a_certificate';
  const stored = await sql.begin(async (tx) => {
    const [csr] = await tx<
      Array<{
        csr: string;
        certificate_type: string;
        request_id: number | null;
        station_id: string | null;
        ocpp_station_id: string | null;
      }>
    >`
      SELECT r.csr, r.certificate_type, r.request_id, r.station_id,
             st.station_id AS ocpp_station_id
      FROM pki_csr_requests r LEFT JOIN charging_stations st ON st.id = r.station_id
      WHERE r.id = ${input.csrId}
        AND (r.status IN ('pending', 'submitted')
          OR (${input.repeat} AND r.status = 'signed'
            AND r.station_status IS DISTINCT FROM 'installed'))
      FOR UPDATE OF r
    `;
    if (csr == null) return 'not_open' as const;
    const problem = signedChainProblem(input.certificateChain, csr.csr);
    if (problem != null) return problem;
    const [existing] =
      csr.station_id == null
        ? []
        : await tx<Array<{ id: number; revoked: boolean }>>`
            SELECT id, status = 'revoked' AND NOT refused_by_station AS revoked
            FROM station_certificates
            WHERE station_id = ${csr.station_id} AND certificate_type = ${csr.certificate_type}
              AND serial_number = ${fields.serialNumber} AND issuer = ${fields.issuer}
            LIMIT 1 FOR UPDATE
          `;
    if (existing?.revoked === true) return 'revoked' as const;
    await tx`
      UPDATE pki_csr_requests
      SET status = 'signed',
          signed_certificate_chain = ${input.certificateChain},
          provider_reference = COALESCE(${input.providerReference ?? null}, provider_reference),
          station_status = 'sent',
          station_status_reason = NULL,
          completed_at = now(),
          updated_at = now()
      WHERE id = ${input.csrId}
    `;
    if (existing != null) {
      await tx`
        UPDATE station_certificates
        SET status = CASE WHEN refused_by_station THEN 'active' ELSE status END,
            sent_count = CASE WHEN refused_by_station THEN 1 ELSE sent_count + 1 END,
            refused_by_station = false, updated_at = now()
        WHERE id = ${existing.id}
      `;
    } else if (csr.station_id != null) {
      await tx`
        INSERT INTO station_certificates
          (station_id, certificate_type, certificate, serial_number, issuer, subject,
           valid_from, valid_to, source, status, sent_count)
        VALUES (${csr.station_id}, ${csr.certificate_type}, ${leaf}, ${fields.serialNumber},
                ${fields.issuer}, ${fields.subject}, ${fields.validFrom}, ${fields.validTo},
                'pki_provider', 'active', 1)
      `;
    }
    return csr;
  });
  if (typeof stored === 'string') return stored;
  if (stored.ocpp_station_id != null) {
    await publishOcppCommand(pubsub, {
      stationId: stored.ocpp_station_id,
      action: 'CertificateSigned',
      payload: {
        certificateChain: input.certificateChain,
        certificateType: stored.certificate_type,
        ...(stored.request_id != null ? { requestId: stored.request_id } : {}),
      },
    });
  }
  return 'sent';
}

async function auditCertificate(
  certificateId: number,
  action: 'certificate_installed' | 'certificate_refused',
  after: Record<string, unknown>,
): Promise<void> {
  await writeAudit(
    { table: certificateAuditLog, idColumn: 'certificate_id' },
    {
      entityId: String(certificateId),
      entityIdSnapshot: String(certificateId),
      action,
      actor: 'system',
      actorLabel: 'ocpp:CertificateSigned',
      after,
    },
    undefined,
    logger,
  );
}

/**
 * The station answered CertificateSigned. Accepted confirms the certificate
 * (stored here when it was not sent through `sendSignedCertificate`: a Local
 * Controller certificate, a command sent by hand). Refused withdraws it, but
 * only while the station never confirmed it and this certificate was sent once
 * (since a refusal, if any): a station may refuse a repeat of a certificate it
 * already uses. Installed is final (P5).
 * A later Accepted takes back only what the station had refused
 * (`refused_by_station`): a certificate somebody revoked stays revoked.
 */
export async function recordCertificateSignedAnswer(
  sql: postgres.Sql,
  stationUuid: string,
  certificateChain: string,
  certificateType: string,
  answer: { status: string; reason: string | null },
): Promise<void> {
  const accepted = answer.status === 'Accepted';
  await sql`
    UPDATE pki_csr_requests
    SET station_status = ${accepted ? 'installed' : 'refused'},
        station_status_reason = ${accepted ? null : answer.reason},
        updated_at = now()
    WHERE id = (
      SELECT id FROM pki_csr_requests
      WHERE station_id = ${stationUuid} AND certificate_type = ${certificateType}
        AND status = 'signed' AND signed_certificate_chain = ${certificateChain}
      ORDER BY id DESC LIMIT 1
    ) AND (station_status IS DISTINCT FROM 'installed' OR ${accepted})
  `;
  const leaf = leafPem(certificateChain);
  const fields = describeCertificate(leaf);
  if (leaf == null || fields == null) {
    logger.warn({ stationUuid, certificateType }, 'Answered certificate chain does not parse');
    return;
  }
  const after = {
    stationId: stationUuid,
    certificateType,
    serialNumber: fields.serialNumber,
    validTo: fields.validTo.toISOString(),
  };
  if (!accepted) {
    logger.warn(
      { stationUuid, certificateType, ...answer },
      'CertificateSigned refused by the station',
    );
    const [withdrawn] = await sql<Array<{ id: number }>>`
      UPDATE station_certificates
      SET status = 'revoked', refused_by_station = true, updated_at = now()
      WHERE station_id = ${stationUuid} AND certificate_type = ${certificateType}
        AND serial_number = ${fields.serialNumber} AND issuer = ${fields.issuer}
        AND status = 'active' AND confirmed_at IS NULL AND sent_count <= 1
      RETURNING id
    `;
    if (withdrawn != null) {
      await auditCertificate(withdrawn.id, 'certificate_refused', {
        ...after,
        reason: answer.reason,
      });
    }
    return;
  }
  const confirmed = await sql.begin(async (tx) => {
    const [existing] = await tx<Array<{ id: number; confirmed: boolean }>>`
      SELECT id, confirmed_at IS NOT NULL AS confirmed FROM station_certificates
      WHERE station_id = ${stationUuid} AND certificate_type = ${certificateType}
        AND serial_number = ${fields.serialNumber} AND issuer = ${fields.issuer}
      LIMIT 1 FOR UPDATE
    `;
    if (existing?.confirmed === true) return null;
    if (existing != null) {
      await tx`
        UPDATE station_certificates
        SET confirmed_at = now(),
            status = CASE WHEN refused_by_station THEN 'active' ELSE status END,
            refused_by_station = false, updated_at = now()
        WHERE id = ${existing.id}
      `;
      return existing.id;
    }
    const [row] = await tx<Array<{ id: number }>>`
      INSERT INTO station_certificates
        (station_id, certificate_type, certificate, serial_number, issuer, subject,
         valid_from, valid_to, source, status, confirmed_at)
      VALUES (${stationUuid}, ${certificateType}, ${leaf}, ${fields.serialNumber},
              ${fields.issuer}, ${fields.subject}, ${fields.validFrom}, ${fields.validTo},
              'pki_provider', 'active', now())
      RETURNING id
    `;
    return row?.id ?? null;
  });
  if (confirmed == null) return;
  await auditCertificate(confirmed, 'certificate_installed', after);
  logger.info({ stationUuid, certificateType, certificateId: confirmed }, 'Certificate confirmed');
}

/**
 * The station signed in with a certificate it never answered for: the lost
 * answer was Accepted. Fail-open: the sign-in does not wait for it.
 */
export async function confirmUsedCertificate(
  sql: postgres.Sql,
  certificateId: number,
): Promise<void> {
  try {
    const [row] = await sql<
      Array<{ station_id: string; certificate_type: string; certificate: string }>
    >`
      UPDATE station_certificates SET confirmed_at = now(), updated_at = now()
      WHERE id = ${certificateId} AND confirmed_at IS NULL
      RETURNING station_id, certificate_type, certificate
    `;
    if (row == null) return;
    await sql`
      UPDATE pki_csr_requests
      SET station_status = 'installed', station_status_reason = NULL, updated_at = now()
      WHERE station_id = ${row.station_id} AND certificate_type = ${row.certificate_type}
        AND status = 'signed' AND position(${row.certificate} IN signed_certificate_chain) > 0
    `;
    await auditCertificate(certificateId, 'certificate_installed', {
      stationId: row.station_id,
      certificateType: row.certificate_type,
      confirmedBy: 'sign-in',
    });
  } catch (err) {
    logger.warn({ err, certificateId }, 'Certificate use not recorded; the sign-in stands');
  }
}
