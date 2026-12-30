// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import {
  certificateAuditLog,
  getOcppFleetHealth,
  isLocalControllerEnabled,
  writeAudit,
} from '@evtivity/database';
import { createLogger, publishOcppCommand } from '@evtivity/lib';
import type { PubSubClient } from '@evtivity/lib';
import { LC_CERTIFICATE_TYPE } from '@evtivity/lib/local-controller';
import { config } from '../../lib/config.js';
import { allServedHosts } from './charger-auto-sign.js';
import { LC_CERTIFICATE_CUSTOM_DATA } from './lc-certificate.js';
import { readLcOperatorCa, signLcCsrWithOperatorCa } from './lc-operator-ca.js';

const logger = createLogger('lc-auto-sign');

/** Audit label of a certificate the operator CA signed on its own. */
export const LC_AUTO_SIGN_ACTOR_LABEL = 'local-controller-ca';

export type LcAutoSignOutcome = 'signed' | 'no-ca' | 'not-pending' | 'held' | 'off' | 'failed';

/**
 * Signs a queued LCCertificate CSR with the operator CA, when one is stored,
 * and sends CertificateSigned with the LCCertificate customData. Runs after
 * the SignCertificate answer went out. The handler already checked the
 * connection and the CSR; this checks them again against the current rows,
 * so a controller deleted or renamed meanwhile gets nothing. Without a CA,
 * after a DNS name change (held until one manual signature) or when signing
 * fails, the CSR stays pending for the operator.
 */
export async function autoSignLcCertificate(
  sql: postgres.Sql,
  pubsub: PubSubClient,
  csrId: number,
  encryptionKey: string = config.SETTINGS_ENCRYPTION_KEY,
  ownHosts?: readonly string[],
): Promise<LcAutoSignOutcome> {
  if (!(await isLocalControllerEnabled())) return 'off';
  const ca = await readLcOperatorCa(encryptionKey);
  if (ca == null) return 'no-ca';
  const [row] = await sql<
    Array<{
      csr: string;
      request_id: number | null;
      station_db_id: string;
      station_id: string;
      dns_name: string;
      other_certificate_enabled: boolean;
      auto_sign_held: boolean;
    }>
  >`
    SELECT r.csr, r.request_id, cs.id AS station_db_id, cs.station_id, lc.dns_name,
           lc.other_certificate_enabled, lc.auto_sign_held
    FROM pki_csr_requests r
    JOIN charging_stations cs ON cs.id = r.station_id AND cs.kind = 'local_controller'
    JOIN local_controllers lc ON lc.station_id = cs.id
    WHERE r.id = ${csrId} AND r.status = 'pending'
      AND r.certificate_type = ${LC_CERTIFICATE_TYPE}
  `;
  if (row == null || !row.other_certificate_enabled) return 'not-pending';
  // After a DNS name change an operator signs once by hand (Sign Certificate).
  if (row.auto_sign_held) {
    logger.warn(
      { csrId, stationId: row.station_id },
      'LCCertificate waits for a manual signature after a DNS name change',
    );
    return 'held';
  }
  let chain: string;
  try {
    const servedHosts = allServedHosts(await getOcppFleetHealth(sql), ownHosts);
    chain = await signLcCsrWithOperatorCa(ca, row.csr, row.dns_name, new Date(), servedHosts);
  } catch (err: unknown) {
    logger.warn(
      { csrId, stationId: row.station_id, reason: err instanceof Error ? err.message : 'unknown' },
      'LCCertificate not signed automatically; it stays pending for the operator',
    );
    return 'failed';
  }
  const signed = await sql<Array<{ id: number }>>`
    UPDATE pki_csr_requests
    SET status = 'signed', signed_certificate_chain = ${chain}, completed_at = NOW(),
        updated_at = NOW()
    WHERE id = ${csrId} AND status = 'pending'
    RETURNING id
  `;
  if (signed[0] == null) return 'not-pending';
  await sql`
    UPDATE local_controllers SET certificate_alert_days = NULL, updated_at = NOW()
    WHERE station_id = ${row.station_db_id}
  `;
  await writeAudit(
    { table: certificateAuditLog, idColumn: 'certificate_id' },
    {
      entityId: String(csrId),
      entityIdSnapshot: String(csrId),
      action: 'csr_signed',
      actor: 'system',
      actorLabel: LC_AUTO_SIGN_ACTOR_LABEL,
      after: {
        status: 'signed',
        stationId: row.station_db_id,
        certificateType: LC_CERTIFICATE_TYPE,
      },
    },
    undefined,
    logger,
  );
  await publishOcppCommand(pubsub, {
    stationId: row.station_id,
    action: 'CertificateSigned',
    payload: {
      certificateChain: chain,
      customData: { ...LC_CERTIFICATE_CUSTOM_DATA },
      ...(row.request_id != null ? { requestId: row.request_id } : {}),
    },
  });
  logger.info({ csrId, stationId: row.station_id }, 'LCCertificate signed by the operator CA');
  return 'signed';
}
