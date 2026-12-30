// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { X509Certificate } from 'node:crypto';
import type postgres from 'postgres';
import { certificateAuditLog, writeAudit } from '@evtivity/database';
import { createLogger } from '@evtivity/lib';
import type { PubSubClient } from '@evtivity/lib';
import {
  namesCertificate,
  storedCertificateType,
  type HashColumns,
} from './installed-certificates.js';
import { markCsrFailed } from './csr-requests.js';
import { storeStationRoot } from '@evtivity/services/charger-server-roots';
import {
  describeCertificate,
  insertStationCertificate,
} from '@evtivity/services/station-certificate-row';
import { leafPem, sendSignedCertificate } from './station-certificate-signing.js';

const logger = createLogger('certificate-projections');

export async function handleCsrSigned(
  sql: postgres.Sql,
  stationId: string,
  stationUuid: string,
  payload: {
    /** The pki_csr_requests row the SignCertificate handler recorded. */
    csrId: number | null;
    requestId: number | null;
    certificateChain: string;
    certificateType: string;
    providerReference: string;
  },
  pubsub: PubSubClient,
): Promise<void> {
  // A replayed event finds the CSR signed already and sends nothing again (P7).
  const result = await sendSignedCertificate(sql, pubsub, { ...payload, repeat: false });
  if (result === 'not_open') {
    logger.warn(
      { stationId, csrId: payload.csrId, certificateType: payload.certificateType },
      'Signed CSR is not open; CertificateSigned not dispatched again',
    );
    return;
  }
  if (result !== 'sent') {
    logger.error(
      { stationId, csrId: payload.csrId, certificateType: payload.certificateType, result },
      'The PKI provider returned a certificate that does not answer the request; not sent',
    );
    if (payload.csrId != null) {
      await markCsrFailed(payload.csrId, `The signed certificate was refused: ${result}`);
    }
    return;
  }
  await auditCsrSigned(sql, payload.csrId, stationUuid, payload);

  logger.info(
    { stationId, certificateType: payload.certificateType },
    'CertificateSigned command dispatched',
  );
}

/**
 * The `certificate.csr_signed` row of a CSR the PKI provider signed (the id
 * is the CSR request's, as the operator sign route writes). Actor `system`,
 * label `pki:<pnc.provider>`. No certificate chain. Fail-open (writeAudit).
 */
async function auditCsrSigned(
  sql: postgres.Sql,
  csrId: number | null,
  stationUuid: string,
  payload: { certificateType: string; providerReference: string },
): Promise<void> {
  let provider = 'unknown';
  try {
    const [row] = await sql<Array<{ value: unknown }>>`
      SELECT value FROM settings WHERE key = 'pnc.provider'
    `;
    provider = typeof row?.value === 'string' && row.value !== '' ? row.value : 'manual';
  } catch (err) {
    // fail-open: the label is informational, the audit row still goes out.
    logger.warn({ err }, 'Failed to read pnc.provider for the CSR audit label');
  }
  await writeAudit(
    { table: certificateAuditLog, idColumn: 'certificate_id' },
    {
      entityId: String(csrId),
      entityIdSnapshot: String(csrId),
      action: 'csr_signed',
      actor: 'system',
      actorLabel: `pki:${provider}`,
      after: {
        status: 'signed',
        stationId: stationUuid,
        certificateType: payload.certificateType,
        providerReference: payload.providerReference,
      },
    },
    undefined,
    logger,
  );
}

/** Whether a stored PEM text is the certificate with this content. */
function sameCertificate(pem: string, der: Buffer): boolean {
  try {
    return new X509Certificate(leafPem(pem) ?? '').raw.equals(der);
  } catch {
    // fail-open: a stored text that does not parse is another certificate
    return false;
  }
}

/**
 * The station answered InstallCertificate. An accepted certificate is stored
 * once, with the subject and validity it holds: only the
 * certificate itself, never another PEM block of the text that was sent.
 */
export async function handleInstallCertificateResult(
  sql: postgres.Sql,
  stationUuid: string,
  certificate: string,
  sentType: string,
  status: string,
): Promise<void> {
  // OCPP 1.6 has its own name for the CSMS root, whose rows charger-server-roots.ts alone writes.
  const certificateType = storedCertificateType(sentType);
  if (status !== 'Accepted') {
    logger.warn({ stationUuid, certificateType, status }, 'InstallCertificate rejected by station');
    return;
  }
  const leaf = leafPem(certificate);
  const fields = describeCertificate(leaf);
  if (leaf == null || fields == null) {
    logger.warn({ stationUuid, certificateType }, 'Installed certificate does not parse');
    return;
  }
  if (certificateType === 'CSMSRootCertificate') {
    // The installation of a charger certificate gives the station the roots it needs.
    const [run] = await sql`
      SELECT 1 FROM certificate_installs
      WHERE station_id = ${stationUuid} AND state NOT IN ('done', 'failed', 'cancelled')
    `;
    const source = run == null ? 'manual_install' : 'certificate_install';
    await storeStationRoot(sql, stationUuid, leaf, source);
    logger.info({ stationUuid, certificateType }, 'Certificate installed on station');
    return;
  }
  await sql.begin(async (tx) => {
    // Two certificates can share the serial number and the issuer name: the content decides.
    const der = new X509Certificate(leaf).raw;
    const rows = await tx<Array<HashColumns & { id: number; certificate: string }>>`
      SELECT id, certificate, serial_number, hash_algorithm, issuer_name_hash, issuer_key_hash
      FROM station_certificates
      WHERE station_id = ${stationUuid}
        AND certificate_type = ${certificateType}
        AND (certificate = ''
          OR (serial_number = ${fields.serialNumber} AND issuer = ${fields.issuer}))
      ORDER BY id
      FOR UPDATE
    `;
    const same = rows.filter((row) => sameCertificate(row.certificate, der));
    if (same.length > 0) {
      await tx`
        UPDATE station_certificates
        SET status = 'active', refused_by_station = false, confirmed_at = now(), updated_at = now()
        WHERE id IN ${tx(same.map((row) => row.id))}
      `;
      return;
    }
    // The station listed it before, so its row knows only the hash data.
    const listed = rows.find((row) => row.certificate === '' && namesCertificate(row, leaf));
    if (listed != null) {
      await tx`
        UPDATE station_certificates
        SET certificate = ${leaf}, serial_number = ${fields.serialNumber},
            issuer = ${fields.issuer}, subject = ${fields.subject},
            valid_from = ${fields.validFrom}, valid_to = ${fields.validTo},
            fingerprint = ${fields.fingerprint},
            source = 'manual_install', status = 'active', refused_by_station = false,
            confirmed_at = now(), updated_at = now()
        WHERE id = ${listed.id}
      `;
      return;
    }
    await insertStationCertificate(tx, {
      stationId: stationUuid,
      certificateType,
      certificate: leaf,
      source: 'manual_install',
      confirmed: true,
    });
  });
  logger.info({ stationUuid, certificateType }, 'Certificate installed on station');
}
