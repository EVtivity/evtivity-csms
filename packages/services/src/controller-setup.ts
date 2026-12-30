// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A Local Controller that was set up with a code gets its client certificate by itself. The code
// leaves a mark (`local_controllers.setup_redeemed_at`); this opens one run for it and clears the
// mark, so a run that fails is not started again and again.

import type postgres from 'postgres';
import { publishChargerTrustChanged, publishStationDisconnect } from '@evtivity/lib';
import type { PubSubClient } from '@evtivity/lib';
import {
  INSTALL_CONTROLLER_CERTIFICATES_SETTING,
  LC_CERTIFICATE_TYPE,
} from '@evtivity/lib/local-controller';
import {
  afterRevocation,
  readInstallStarts,
  startCertificateInstall,
} from './certificate-install.js';
import type { InstallLogger, Revocation } from './certificate-install.js';

/**
 * After a setup code was used another host may stand there. The certificates of the one before are
 * revoked in the transaction that uses the code (`revokeWithin`), so that they never outlive it. Then
 * every connection that came through that host ends: its own, and those of its chargers, which come
 * back through the new host, or directly when they may (safety rules S24 and S25). Fail-open: the new
 * host must get its answer, and each OCPP server finds what ended by itself within a minute.
 */
export async function endFormerHost(
  sql: postgres.Sql,
  pubsub: PubSubClient,
  controllerId: string,
  revocation: Revocation,
  log: InstallLogger,
): Promise<void> {
  try {
    await disconnectFormerHost(sql, pubsub, controllerId, revocation, log);
  } catch (err) {
    log.warn({ err, localControllerId: controllerId }, 'The former host was not disconnected');
  }
}

async function disconnectFormerHost(
  sql: postgres.Sql,
  pubsub: PubSubClient,
  controllerId: string,
  revocation: Revocation,
  log: InstallLogger,
): Promise<void> {
  await publishChargerTrustChanged(pubsub, log);
  await afterRevocation(controllerId, revocation, log);
  const stations = await sql<{ station_id: string }[]>`
    SELECT station_id FROM charging_stations
    WHERE id = ${controllerId} OR local_controller_id = ${controllerId}
    -- The host first, so that it opens nothing again for them meanwhile.
    ORDER BY id <> ${controllerId}
  `;
  for (const { station_id } of stations) await publishStationDisconnect(pubsub, station_id, log);
}

/** Opens the runs that can start now. Returns how many. */
export async function startSetupInstalls(sql: postgres.Sql, log: InstallLogger): Promise<number> {
  const waiting = await sql<{ id: string }[]>`
    SELECT cs.id FROM local_controllers lc JOIN charging_stations cs ON cs.id = lc.station_id
    WHERE lc.setup_redeemed_at IS NOT NULL
      -- Connected with the password of the code, not the host before.
      AND cs.is_online AND cs.connected_at > lc.setup_redeemed_at
      AND cs.onboarding_status = 'accepted'
      -- It shows its chargers its own certificate first, so they are not out for both: the one of this
      -- host, not of the one before. The CSMS asks for it after the boot (syncLocalControllerAfterBoot).
      AND EXISTS (
        SELECT 1 FROM station_certificates sc
        WHERE sc.station_id = cs.id AND sc.certificate_type = ${LC_CERTIFICATE_TYPE}
          AND sc.status = 'active' AND sc.created_at > lc.setup_redeemed_at
      )
      AND (SELECT value FROM settings WHERE key = ${INSTALL_CONTROLLER_CERTIFICATES_SETTING})
        IS DISTINCT FROM 'false'::jsonb
  `;
  let opened = 0;
  const starts = await readInstallStarts(
    sql,
    waiting.map(({ id }) => id),
  );
  for (const { stationId, problem, securityProfile } of starts) {
    // Without an authority it waits for one; its page says what is missing.
    if (problem != null) continue;
    const run = await openRun(sql, stationId, securityProfile);
    if (run == null) continue;
    opened += 1;
    log.info({ installId: run, stationId }, 'Certificate installation after a setup code');
  }
  return opened;
}

/** A run of the host before is still open. */
class StillOpenError extends Error {}

/**
 * Opens the run and clears the mark, together. While the run of the host before has not ended there is
 * no other one (S10): the mark stays, and the next look tries again.
 */
async function openRun(
  sql: postgres.Sql,
  stationId: string,
  securityProfile: number,
): Promise<string | null> {
  try {
    return await sql.begin(async (tx) => {
      const marked = await tx`
        UPDATE local_controllers SET setup_redeemed_at = NULL, updated_at = now()
        WHERE station_id = ${stationId} AND setup_redeemed_at IS NOT NULL
        RETURNING station_id
      `;
      if (marked.length === 0 || securityProfile === 3) return null;
      const run = await startCertificateInstall(tx, {
        stationId,
        kind: 'install',
        startedBy: 'setup_code',
      });
      if (run == null) throw new StillOpenError();
      return run;
    });
  } catch (err) {
    if (err instanceof StillOpenError) return null;
    throw err;
  }
}
