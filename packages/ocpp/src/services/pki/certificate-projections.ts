// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { certificateAuditLog, writeAudit } from '@evtivity/database';
import { createLogger } from '@evtivity/lib';
import type { PubSubClient } from '@evtivity/lib';
import { markCsrFailed } from './csr-requests.js';
import { sendSignedCertificate } from './station-certificate-signing.js';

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

export async function handleInstallCertificateResult(
  sql: postgres.Sql,
  stationUuid: string,
  certificate: string,
  certificateType: string,
  status: string,
): Promise<void> {
  if (status === 'Accepted') {
    await sql`
      INSERT INTO station_certificates (station_id, certificate_type, certificate, source, confirmed_at)
      VALUES (${stationUuid}, ${certificateType}, ${certificate}, 'manual_install', now())
      ON CONFLICT DO NOTHING
    `;

    logger.info({ stationUuid, certificateType }, 'Certificate installed on station');
  } else {
    logger.warn({ stationUuid, certificateType, status }, 'InstallCertificate rejected by station');
  }
}
