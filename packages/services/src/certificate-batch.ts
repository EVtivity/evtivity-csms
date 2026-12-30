// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Certificate batches: many chargers in small groups. The only writer of certificate_batches. A
// batch decides only which group may start (`nextGroup`); each charger is a run of its own
// (certificate-install.ts). Everything is in the database, so a worker that stops changes nothing,
// and no total is stored: a run may turn from failed to done days later, so every count comes from
// the rows.

import type postgres from 'postgres';
import { certificateAuditLog, writeAudit } from '@evtivity/database';
import { generateId } from '@evtivity/lib';
import type { Ocpp201NetworkInterface } from '@evtivity/lib';
import { announceCsmsEvent } from '@evtivity/lib/csms-event-announcer';
import { nextGroup } from './certificate-batch-step.js';
import type { BatchDecision, BatchFacts } from './certificate-batch-step.js';
import { BATCH_RUN_OFFLINE_SQL, BATCH_RUN_RESULT_SQL } from './certificate-batch-sql.js';
import { LOST } from './certificate-gate-sql.js';
import { readRootStates, readServerRoot } from './charger-server-roots.js';
import {
  cancelBatchRuns,
  excuseLostRuns,
  insertBatchRuns,
  readInstallStarts,
  readRootStarts,
} from './certificate-install.js';
import type { InstallLogger } from './certificate-install.js';
import type { FailureReason } from './certificate-install-step.js';

export type BatchKind = 'install' | 'renewal' | 'server_root';
export type BatchStatus = 'running' | 'paused' | 'stopped' | 'cancelled' | 'completed';

/** What an operator chose; kept with the batch for its page. */
export type BatchScope =
  | { type: 'stations'; count: number }
  | {
      type: 'filter';
      siteId?: string | undefined;
      search?: string | undefined;
      status?: string | undefined;
    };

/** A station a batch would leave out because of what it is, not of a problem. */
export type BatchSkip =
  | 'has_certificate'
  | 'no_certificate'
  /** The root is Proven on it (`rootState`). */
  | 'has_root'
  | 'running';

export interface BatchStation {
  stationId: string;
  online: boolean;
  charging: boolean;
  /** Nobody asked it yet whether it has certificate functions. */
  supportUnknown: boolean;
  needsInterface: boolean;
}

export interface BatchPreview {
  /** In the order they start. */
  startable: BatchStation[];
  skipped: Partial<Record<BatchSkip, number>>;
  /** Stations that cannot start, by the reason their own page gives. */
  refused: { reason: FailureReason; count: number }[];
}

interface Candidate {
  id: string;
  vendor: string | null;
  model: string | null;
  support: 'unknown' | 'supported' | 'not_supported';
  running: boolean;
}

/** What a batch does with each charger of a selection. */
export type BatchWork =
  | { kind: 'install' | 'renewal' }
  | { kind: 'server_root'; serverRootId: string };

/**
 * Judges every station of a selection as its own page does. The connected ones come first, dealt
 * round by vendor and model, so a model that does not work shows up in the first group.
 */
export async function previewBatch(
  sql: postgres.Sql | postgres.TransactionSql,
  work: BatchWork,
  stationIds: string[],
): Promise<BatchPreview> {
  const root = work.kind === 'server_root' ? await readServerRoot(sql, work.serverRootId) : null;
  if (work.kind === 'server_root' && root == null)
    return { startable: [], skipped: {}, refused: [] };
  const [candidates, starts] = await Promise.all([
    sql<Candidate[]>`
      SELECT cs.id, v.name AS vendor, cs.model,
             cs.certificate_support AS support,
             EXISTS (
               SELECT 1 FROM certificate_installs i
               WHERE i.station_id = cs.id AND i.state NOT IN ('done', 'failed', 'cancelled')
             ) AS running
      FROM charging_stations cs
      LEFT JOIN vendors v ON v.id = cs.vendor_id
      WHERE cs.id = ANY(${stationIds})
      ORDER BY cs.station_id
    `,
    root == null
      ? readInstallStarts(sql, stationIds)
      : readRootStarts(sql, stationIds, root.rootFor),
  ]);
  const states =
    root == null
      ? new Map<string, never>()
      : await readRootStates(sql, stationIds, [root.fingerprint]);
  const hasRoot = (id: string): boolean =>
    root != null && states.get(id)?.get(root.fingerprint) === 'proven';
  const startOf = new Map(starts.map((start) => [start.stationId, start]));
  const preview: BatchPreview = { startable: [], skipped: {}, refused: [] };
  const refused = new Map<FailureReason, number>();
  const dealt = new Map<string, number>();
  const order: { station: BatchStation; round: number; model: string }[] = [];
  for (const candidate of candidates) {
    const start = startOf.get(candidate.id);
    if (start == null) continue;
    const skip = skipOf(work.kind, candidate, start.securityProfile, hasRoot(candidate.id));
    if (skip != null) {
      preview.skipped[skip] = (preview.skipped[skip] ?? 0) + 1;
      continue;
    }
    const reason =
      start.problem ?? (candidate.support === 'not_supported' ? 'not_supported' : null);
    if (reason != null) {
      refused.set(reason, (refused.get(reason) ?? 0) + 1);
      continue;
    }
    const model = JSON.stringify([start.online, candidate.vendor, candidate.model]);
    const round = dealt.get(model) ?? 0;
    dealt.set(model, round + 1);
    order.push({
      model,
      round,
      station: {
        stationId: candidate.id,
        online: start.online,
        charging: start.online && start.charging,
        supportUnknown: candidate.support === 'unknown',
        needsInterface: start.needsInterface,
      },
    });
  }
  order.sort(
    (a, b) =>
      Number(b.station.online) - Number(a.station.online) ||
      // The first one of a root must come back before the others start: not one with a car.
      (root == null ? 0 : Number(a.station.charging) - Number(b.station.charging)) ||
      a.round - b.round ||
      (a.model < b.model ? -1 : a.model > b.model ? 1 : 0),
  );
  preview.startable = order.map(({ station }) => station);
  preview.refused = [...refused]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count);
  return preview;
}

function skipOf(
  kind: BatchKind,
  candidate: Candidate,
  securityProfile: number,
  hasRoot: boolean,
): BatchSkip | null {
  if (candidate.running) return 'running';
  if (kind === 'server_root') return hasRoot ? 'has_root' : null;
  if (kind === 'install') return securityProfile === 3 ? 'has_certificate' : null;
  return securityProfile < 3 ? 'no_certificate' : null;
}

export interface NewBatch {
  work: BatchWork;
  stationIds: string[];
  scope: BatchScope;
  groupSize: number;
  userId: string | null;
  ocppInterface: Ocpp201NetworkInterface | null;
  /** How many the preview said can start; another number now starts nothing. */
  expected: number;
}

/** What the caller audits. */
export interface StartedBatch {
  id: string;
  chargers: number;
  groups: number;
}

/** Takes the start of a batch back: fewer stations can start than a moment ago. */
class OtherNumber extends Error {
  constructor(readonly startable: number) {
    super('The number of stations that can start has changed');
  }
}

/**
 * Starts a batch with the stations that can start now, judged again: the preview may be old.
 * `nothing_to_start` when none can, `interface_missing` for OCPP 2.0.1 stations without it, the
 * number that can start when it is not the one the operator saw.
 */
export async function startCertificateBatch(
  sql: postgres.Sql,
  batch: NewBatch,
): Promise<StartedBatch | { startable: number } | 'nothing_to_start' | 'interface_missing'> {
  const { startable } = await previewBatch(sql, batch.work, batch.stationIds);
  if (startable.length === 0) return 'nothing_to_start';
  if (startable.length !== batch.expected) return { startable: startable.length };
  if (batch.ocppInterface == null && startable.some((station) => station.needsInterface)) {
    return 'interface_missing';
  }
  const { kind } = batch.work;
  // The first charger of a root goes alone: a wrong one could shut out a whole group (S11).
  const groupOf = (i: number): number =>
    kind === 'server_root'
      ? 1 + Math.ceil(i / batch.groupSize)
      : 1 + Math.floor(i / batch.groupSize);
  const start = async (tx: postgres.TransactionSql): Promise<StartedBatch> => {
    const id = generateId('certificateBatch');
    await tx`
      INSERT INTO certificate_batches (id, kind, server_root_id, scope, group_size, created_by)
      VALUES (${id}, ${kind}, ${batch.work.kind === 'server_root' ? batch.work.serverRootId : null},
              ${tx.json(batch.scope)}, ${batch.groupSize}, ${batch.userId})
    `;
    const chargers = await insertBatchRuns(tx, {
      batchId: id,
      kind,
      userId: batch.userId,
      ocppInterface: batch.ocppInterface,
      runs: startable.map(({ stationId }, i) => ({
        stationId,
        group: groupOf(i),
      })),
    });
    // Somebody else opened a run on some of them meanwhile: nothing of this batch stays.
    if (chargers !== batch.expected) throw new OtherNumber(chargers);
    return { id, chargers, groups: groupOf(startable.length - 1) };
  };
  let started: StartedBatch;
  try {
    started = await sql.begin(start);
  } catch (err) {
    if (!(err instanceof OtherNumber)) throw err;
    return err.startable === 0 ? 'nothing_to_start' : { startable: err.startable };
  }
  announceBatchChange(started.id);
  return started;
}

/** The open batch pages read it again. Only users of all sites get the event; the page polls too. */
function announceBatchChange(id: string): void {
  announceCsmsEvent(`certificate:${id}`, {
    eventType: 'certificate.changed',
    stationId: null,
    siteId: null,
    sessionId: null,
  });
}

/** What an operator does with a batch, and in which states it can be done. */
const ACTIONS = {
  pause: { from: ['running'], to: 'paused' },
  resume: { from: ['paused', 'stopped'], to: 'running' },
  cancel: { from: ['running', 'paused', 'stopped'], to: 'cancelled' },
} as const satisfies Record<string, { from: BatchStatus[]; to: BatchStatus }>;
export type BatchAction = keyof typeof ACTIONS;

export interface BatchChange {
  before: BatchStatus;
  after: BatchStatus;
  /** The charger that had stopped it; Resume goes on without it (Continue Anyway). */
  stoppedByStationId: string | null;
  /** Resume of a stopped batch: chargers it goes on without. */
  excused: number;
  /** Cancel: chargers that were not told to change yet. */
  cancelledRuns: number;
}

/**
 * Pause, Resume and Cancel. A charger that was told to change goes on to the end of its run; one
 * that was not waits at the gate, or is cancelled with the batch. A stopped batch goes on without
 * the chargers the operator saw as Not Back Online, at the sites the operator sees: `notBack` is their
 * number, and the answer is the number of now when it differs. One at another site stays lost, so the
 * batch stops again until somebody of that site looks at it. Null when the batch is in a state that does not allow it.
 */
export async function changeCertificateBatch(
  sql: postgres.Sql,
  id: string,
  action: BatchAction,
  siteIds: string[] | null,
  notBack = 0,
): Promise<BatchChange | { notBack: number } | null> {
  const { from, to } = ACTIONS[action];
  const change = await sql.begin(async (tx) => {
    const [batch] = await tx<{ status: BatchStatus; stopped_by_station_id: string | null }[]>`
      SELECT status, stopped_by_station_id FROM certificate_batches WHERE id = ${id} FOR UPDATE
    `;
    if (batch == null || !(from as readonly BatchStatus[]).includes(batch.status)) return null;
    const excuses = action === 'resume' && batch.status === 'stopped';
    if (excuses) {
      const { lost } = await excuseLostRuns(tx, { batchId: id, siteIds }, notBack);
      if (lost !== notBack) return { notBack: lost };
    }
    await tx`
      UPDATE certificate_batches SET
        status = ${to},
        pause_reason = ${action === 'pause' ? 'operator' : null},
        stopped_by_station_id =
          CASE WHEN ${action === 'cancel'} THEN stopped_by_station_id END,
        alerted_at = NULL,
        finished_at = CASE WHEN ${action === 'cancel'} THEN now() END,
        updated_at = now()
      WHERE id = ${id}
    `;
    const cancelledRuns = action === 'cancel' ? await cancelBatchRuns(tx, id) : 0;
    return {
      before: batch.status,
      after: to,
      stoppedByStationId: batch.stopped_by_station_id,
      excused: excuses ? notBack : 0,
      cancelledRuns,
    };
  });
  if (change != null && !('notBack' in change)) announceBatchChange(id);
  return change;
}

/**
 * Moves every running batch on by one step: the next group, a stop, a pause, its end. The worker calls it
 * every few seconds; two at once share the work by the row lock.
 */
export async function advanceCertificateBatches(
  sql: postgres.Sql,
  log: InstallLogger,
): Promise<void> {
  const running = await sql<{ id: string }[]>`
    SELECT id FROM certificate_batches WHERE status = 'running' ORDER BY created_at
  `;
  for (const { id } of running) {
    try {
      const decision = await advanceBatch(sql, id);
      if (decision == null || decision.action === 'wait') continue;
      announceBatchChange(id);
      await auditDecision(id, decision, log);
    } catch (err) {
      // The next look tries again, and one batch holds up no other.
      log.error({ err, batchId: id }, 'Certificate batch step failed');
    }
  }
}

function advanceBatch(sql: postgres.Sql, id: string): Promise<BatchDecision | null> {
  return sql.begin(async (tx) => {
    const [batch] = await tx`
      SELECT 1 FROM certificate_batches
      WHERE id = ${id} AND status = 'running' FOR UPDATE SKIP LOCKED
    `;
    if (batch == null) return null;
    const decision = nextGroup(await readBatchFacts(tx, id));
    if (decision.action === 'wait') return decision;
    await tx`
      UPDATE certificate_batches SET
        status = ${STATUS_AFTER[decision.action]},
        current_group = ${'group' in decision ? decision.group : tx`current_group`},
        stopped_by_station_id = ${'stationId' in decision ? decision.stationId : null},
        pause_reason = ${decision.action === 'pause' ? 'group_failed' : null},
        finished_at = CASE WHEN ${decision.action === 'complete'} THEN now() END,
        updated_at = now()
      WHERE id = ${id}
    `;
    return decision;
  });
}

const STATUS_AFTER = {
  start: 'running',
  pause: 'paused',
  stop: 'stopped',
  complete: 'completed',
} as const satisfies Record<Exclude<BatchDecision['action'], 'wait'>, BatchStatus>;

async function readBatchFacts(tx: postgres.TransactionSql, id: string): Promise<BatchFacts> {
  const [facts] = await tx<BatchFacts[]>`
    SELECT b.current_group AS "currentGroup",
           b.kind = 'server_root' AND b.current_group = 1 AS "firstAlone",
           COALESCE((SELECT max(i.group_number) FROM certificate_installs i WHERE i.batch_id = b.id), 0)
             AS "lastGroup",
           (
             SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'result', ${tx.unsafe(BATCH_RUN_RESULT_SQL)},
               'offline', ${tx.unsafe(BATCH_RUN_OFFLINE_SQL)})), '[]'::jsonb)
             FROM certificate_installs i JOIN charging_stations cs ON cs.id = i.station_id
             WHERE i.batch_id = b.id AND i.group_number = b.current_group
           ) AS "group",
           (
             SELECT i.station_id FROM certificate_installs i
             JOIN charging_stations cs ON cs.id = i.station_id
             WHERE i.batch_id = b.id AND i.progress ? 'changing' AND ${tx.unsafe(LOST)}
             ORDER BY i.state_since LIMIT 1
           ) AS "lostStationId",
           (
             SELECT count(*)::int FROM certificate_installs i
             WHERE i.batch_id = b.id AND i.state NOT IN ('done', 'failed', 'cancelled')
           ) AS open
    FROM certificate_batches b WHERE b.id = ${id}
  `;
  if (facts == null) throw new Error(`No certificate batch ${id}`);
  return facts;
}

/** A stop, a pause and the end; the start of each group is on the page only. */
async function auditDecision(
  id: string,
  decision: BatchDecision,
  log: InstallLogger,
): Promise<void> {
  if (decision.action === 'wait' || decision.action === 'start') return;
  const action = {
    pause: 'batch_paused',
    stop: 'batch_stopped',
    complete: 'batch_completed',
  }[decision.action];
  const status = STATUS_AFTER[decision.action];
  await writeAudit(
    { table: certificateAuditLog, idColumn: 'certificate_id' },
    {
      entityId: id,
      entityIdSnapshot: id,
      action,
      actor: 'system',
      actorLabel: 'certificate-batch',
      before: { status: 'running' },
      after: { status },
      facts: {
        ...(decision.action === 'stop' ? { stationId: decision.stationId } : {}),
        ...(decision.action === 'pause' ? { reason: 'group_failed' } : {}),
      },
    },
    undefined,
    log,
  );
  log.info({ batchId: id, status }, 'Certificate batch changed');
}

export interface BatchAlert {
  id: string;
  status: string;
  created_by: string | null;
  station_name: string | null;
  station_site: string | null;
  site_ids: (string | null)[];
}

/** The batches that stopped or paused by themselves and had no email about it, for one each. */
export const readBatchAlerts = (sql: postgres.Sql): Promise<BatchAlert[]> => sql<BatchAlert[]>`
  SELECT b.id, b.status::text, b.created_by, cs.station_id AS station_name,
    cs.site_id AS station_site,
    ARRAY(SELECT DISTINCT s.site_id FROM certificate_installs i
          JOIN charging_stations s ON s.id = i.station_id WHERE i.batch_id = b.id) AS site_ids
  FROM certificate_batches b
  LEFT JOIN charging_stations cs ON cs.id = b.stopped_by_station_id
  WHERE b.alerted_at IS NULL
    AND (b.status = 'stopped' OR (b.status = 'paused' AND b.pause_reason = 'group_failed'))
  ORDER BY b.id
`;

/** Its email went out. One that went on meanwhile has the next stop as news again. */
export async function confirmBatchAlert(sql: postgres.Sql, sent: BatchAlert): Promise<void> {
  await sql`
    UPDATE certificate_batches SET alerted_at = now()
    WHERE id = ${sent.id} AND status::text = ${sent.status} AND alerted_at IS NULL
  `;
}
