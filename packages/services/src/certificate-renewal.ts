// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The automatic renewal of charger certificates. It only opens runs: `renewalTryAt` says when,
// `startObstacle` whether a charger can start at all, the gate (certificate-gate.ts) how many may
// change, and certificate-install.ts does the rest. It never touches a charger that does not sign
// in with a certificate of the CSMS.

import type postgres from 'postgres';
import { MAX_AUTOMATIC_RENEWALS, renewalTryAt } from '@evtivity/lib/certificate-renewal';
import { CERTIFICATE_DEVICES_SQL, NO_CONTROLLERS_SQL } from './certificate-devices.js';
import { freeRenewals } from './certificate-gate.js';
import type { AllChanging } from './certificate-gate.js';
import { readChanging } from './certificate-gate-sql.js';
import { readInstallStarts, startCertificateInstall } from './certificate-install.js';
import type { InstallLogger } from './certificate-install.js';

interface Candidate {
  id: string;
  valid_from: Date | string;
  valid_to: Date | string;
  renew_after: Date | string | null;
  failed: number;
  /** Its authority signs only for chargers that know only RSA. */
  rsa_only: boolean;
  last_ended_at: Date | string | null;
}
const dateOrNull = (time: Date | string | null): Date | null =>
  time == null ? null : new Date(time);

/**
 * Opens a renewal for every charger whose time has come, the one that ends first first. Returns how
 * many. The worker calls it every minute, not once a day: a charger that is online for minutes only
 * must not be missed. A charger that cannot start (`startObstacle`) is left alone, without a failed
 * try; the daily email names it.
 */
export async function startDueRenewals(sql: postgres.Sql, log: InstallLogger): Promise<number> {
  const started = await sql.begin(async (tx) => {
    const [lock] = await tx<{ free: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtext('certificate-renewals')) AS free
    `;
    if (lock?.free !== true) return 0;
    const { all, now } = await readChanging(tx);
    const authorities = await tx<{ ends: Date | string; rsa_only: boolean }[]>`
      SELECT valid_to AS ends, rsa_only FROM charger_certificate_authorities
      WHERE status = 'signing'
    `;
    const [authority] = authorities.filter((ca) => !ca.rsa_only);
    if (authority == null) return 0;
    const rsa = authorities.find((ca) => ca.rsa_only) ?? authority;

    const due = (await readCandidates(tx)).filter((candidate) => {
      const at = renewalTryAt(
        {
          stationId: candidate.id,
          validFrom: new Date(candidate.valid_from),
          validTo: new Date(candidate.valid_to),
          renewAfter: dateOrNull(candidate.renew_after),
          failed: candidate.failed,
          lastEndedAt: dateOrNull(candidate.last_ended_at),
          authorityEnds: new Date((candidate.rsa_only ? rsa : authority).ends),
        },
        now,
      );
      return at != null && at <= now;
    });
    const starts = new Map(
      (
        await readInstallStarts(
          tx,
          due.map(({ id }) => id),
        )
      ).map((start) => [start.stationId, start]),
    );
    const ready = due.filter(({ id }) => {
      const start = starts.get(id);
      // Security profile 3 again here: an automatic run never switches a charger to certificates.
      return start != null && start.problem == null && start.securityProfile === 3;
    });
    const ends = (candidate: Candidate): Date => new Date(candidate.valid_to);
    let count = 0;
    for (const { id } of renewalsToOpen(ready, ends, await readOpenEnds(tx), all, now)) {
      const run = await startCertificateInstall(tx, {
        stationId: id,
        kind: 'renewal',
        startedBy: 'automatic',
      });
      if (run != null) count += 1;
    }
    return count;
  });
  if (started > 0) log.info({ started }, 'Started automatic certificate renewals');
  return started;
}

/**
 * The renewals to open now, the one that ends first first: only while the gate would let them
 * through, and 20 at work at most. Those that end later count for nothing: they may wait for their
 * turn for days, and must not hold back one that has to change now. Pure, for the simulation too.
 */
export function renewalsToOpen<T>(
  candidates: T[],
  endOf: (candidate: T) => Date,
  openEnds: Date[],
  all: AllChanging,
  now: Date,
): T[] {
  const opened: T[] = [];
  for (const candidate of candidates) {
    if (opened.length >= MAX_AUTOMATIC_RENEWALS) break;
    const end = endOf(candidate);
    if (freeRenewals(all, end, now) <= 0) continue;
    const ahead = openEnds.filter((other) => other <= end).length + opened.length;
    if (ahead < MAX_AUTOMATIC_RENEWALS) opened.push(candidate);
  }
  return opened;
}

/** The ends of the certificates whose automatic renewal is at work; one that waits for a car, its
 * connection or the operator who signs is not. */
async function readOpenEnds(tx: postgres.TransactionSql): Promise<Date[]> {
  const rows = await tx<{ ends: Date | string | null }[]>`
    SELECT (SELECT max(sc.valid_to) FROM station_certificates sc
            WHERE sc.station_id = i.station_id AND sc.last_used_at IS NOT NULL
              AND sc.certificate_type = 'ChargingStationCertificate' AND sc.status <> 'revoked') AS ends
    FROM certificate_installs i JOIN charging_stations cs ON cs.id = i.station_id
    WHERE i.started_by = 'automatic' AND i.state NOT IN ('done', 'failed', 'cancelled')
      AND cs.is_online AND COALESCE(i.reason, '') NOT IN ('waiting_for_car', 'waiting_for_signature')
  `;
  return rows.map(({ ends }) => (ends == null ? new Date(0) : new Date(ends)));
}

/** Connected chargers with a certificate of the CSMS and no open run, while the setting is on. */
const readCandidates = (tx: postgres.TransactionSql): Promise<Candidate[]> => tx<Candidate[]>`
  WITH ${tx.unsafe(NO_CONTROLLERS_SQL)}
  SELECT d.id, d."renewedAt" AS valid_from, d."validTo" AS valid_to, d."renewAfter" AS renew_after,
         d."failedRenewals" AS failed,
         EXISTS (SELECT 1 FROM station_certificates sc
                 JOIN charger_certificate_authorities a ON a.id = sc.authority_id
                 WHERE sc.id = d."certificateId" AND a.rsa_only) AS rsa_only,
         (SELECT max(i.finished_at) FROM certificate_installs i
          WHERE i.station_id = d.id AND i.kind = 'renewal' AND i.state IN ('failed', 'cancelled')
            AND i.created_at > d."renewedAt") AS last_ended_at
  FROM ${tx.unsafe(CERTIFICATE_DEVICES_SQL)}
  WHERE d.renewal = 'csms' AND d.online AND d."renewAutomatically" AND d."runState" IS NULL
    AND d."validTo" IS NOT NULL
    -- The earliest day a renewal of any certificate starts; renewalTryAt decides.
    AND (d."renewAfter" IS NULL OR d."renewAfter" <= now())
  ORDER BY d."validTo"
`;
