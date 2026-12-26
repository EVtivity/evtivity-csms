// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import {
  client,
  db,
  recordStationRateUnit,
  requestLoadManagementRecompute,
  stationAuditLog,
  stationEvseSet,
  toIsoOrNull,
  writeAudit,
  type AuditActor,
} from '@evtivity/database';
import { generateId, type ServiceLogger } from '@evtivity/lib';
import {
  SHAPE_METHOD,
  emptyStep,
  limitCheckAwaitingConfirmation,
  limitCheckShapeOrder,
  limitCheckStepOrder,
  limitMethodStatus,
  passedMethod,
  shapePassed,
  shapeStepIds,
  stepShapeRole,
  type KnownProfile,
  type LimitCheckFailure,
  type LimitCheckIncompleteReason,
  type LimitCheckResult,
  type LimitCheckShape,
  type LimitCheckStatus,
  type LimitCheckStep,
  type LimitCheckStepId,
  type LimitCheckUnit,
  type LimitMethodStatus,
  type PendingClear,
} from '@evtivity/lib/charging-limit-check';
import type { LoadLimitMethod } from '@evtivity/lib';
import { parseAppliedAllocations } from '@evtivity/load-rules/load-limit-records';
import {
  stationLimitRecordView,
  type LimitRecordStatus,
} from '@evtivity/load-rules/load-limit-views';
import { isOcpp2x } from '@evtivity/lib/ocpp-version';
import { sendOcppCommandAndWait } from './ocpp-command.js';
import { changeStationLoadLimitMethodForCheck } from './station-limit-method.js';
import {
  LimitCheckAborted,
  clearTestProfile,
  hasTestProfileIds,
  plannedProfiles,
  readCheckStation,
  runPauseStep,
  runProfilesStep,
  runSettingsStep,
  runShapeStep,
  runUpdateInPlaceStep,
  type CheckStation,
  type LimitCheckDeps,
  type StepRun,
  stationIdleState,
} from './station-limit-check-steps.js';
import type { AuditChange } from '@evtivity/database';

export type { LimitCheckDeps } from './station-limit-check-steps.js';

/** A step lease: how long one request may run a step before another may take the run. */
const LEASE_MS = 3 * 60_000;
/** A run nobody touched for this long is abandoned and its test profiles cleared. */
const ABANDONED_AFTER_MS = 30 * 60_000;

export interface LimitCheckActor {
  actor: AuditActor;
  actorUserId?: string | null;
  actorApiKeyId?: string | null;
  userId: string | null;
}

export interface LimitCheckView {
  id: string;
  stationId: string;
  status: LimitCheckStatus;
  incompleteReason: string | null;
  ocppProtocol: string | null;
  firmwareVersion: string | null;
  startedBy: string | null;
  startedAt: string;
  finishedAt: string | null;
  steps: LimitCheckStep[];
  /** The run waits for the operator's one confirmation before its first sending step (C6). */
  awaitingConfirmation: boolean;
  pendingClears: PendingClear[];
  result: LimitCheckResult | null;
  appliedMethod: string | null;
  appliedBy: string | null;
  appliedAt: string | null;
  followState: string;
  outOfDateAt: string | null;
}

export type LimitCheckError =
  | 'station_not_found'
  | 'station_offline'
  | 'station_charging'
  | 'station_not_idle'
  | 'no_profile_id'
  | 'controller_zone'
  | 'check_outdated'
  | 'check_running'
  | 'check_not_found'
  | 'step_not_ready'
  | 'confirmation_required'
  | 'method_not_passed'
  | 'evse_defaults_only'
  | 'station_not_on_site';

export type LimitCheckOutcome =
  | { ok: true; check: LimitCheckView }
  | { ok: false; error: LimitCheckError };

interface CheckRow {
  id: string;
  station_id: string;
  status: LimitCheckStatus;
  incomplete_reason: string | null;
  ocpp_protocol: string | null;
  firmware_version: string | null;
  started_by: string | null;
  started_at: Date | string;
  finished_at: Date | string | null;
  steps: LimitCheckStep[];
  known_profiles: KnownProfile[] | null;
  pending_clears: PendingClear[];
  result: LimitCheckResult | null;
  applied_method: string | null;
  applied_by: string | null;
  applied_at: Date | string | null;
  follow_state: string;
  out_of_date_at: Date | string | null;
  /** The station's EVSE and connector set at the start (`stationEvseSet`); null: an earlier build. */
  evse_set: string | null;
}

export function defaultLimitCheckDeps(log: ServiceLogger): LimitCheckDeps {
  return {
    sql: client,
    send: sendOcppCommandAndWait,
    now: () => new Date(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log,
  };
}

function viewOf(row: CheckRow): LimitCheckView {
  return {
    id: row.id,
    stationId: row.station_id,
    status: row.status,
    incompleteReason: row.incomplete_reason,
    ocppProtocol: row.ocpp_protocol,
    firmwareVersion: row.firmware_version,
    startedBy: row.started_by,
    startedAt: toIsoOrNull(row.started_at) ?? '',
    finishedAt: toIsoOrNull(row.finished_at),
    steps: row.steps,
    awaitingConfirmation: limitCheckAwaitingConfirmation(row),
    pendingClears: row.pending_clears,
    result: row.result,
    appliedMethod: row.applied_method,
    appliedBy: row.applied_by,
    appliedAt: toIsoOrNull(row.applied_at),
    followState: row.follow_state,
    outOfDateAt: toIsoOrNull(row.out_of_date_at),
  };
}

async function readCheck(
  sql: postgres.Sql,
  stationId: string,
  checkId: string,
): Promise<CheckRow | null> {
  const [row] = await sql<CheckRow[]>`
    SELECT * FROM station_limit_checks WHERE id = ${checkId} AND station_id = ${stationId}`;
  return row ?? null;
}

async function audit<B, A>(
  actor: LimitCheckActor,
  stationId: string,
  notes: string,
  change: AuditChange<B, A> = {},
  log?: ServiceLogger,
): Promise<void> {
  await writeAudit<unknown, unknown>(
    { table: stationAuditLog, idColumn: 'station_id' },
    {
      entityId: stationId,
      entityIdSnapshot: stationId,
      action: 'updated',
      actor: actor.actor,
      actorUserId: actor.actorUserId ?? null,
      actorApiKeyId: actor.actorApiKeyId ?? null,
      notes,
      before: change.before,
      after: change.after,
      facts: change.facts,
    },
    db,
    log,
  );
}

/** Takes the step lease of a running check; null when another request holds it. */
async function claim(sql: postgres.Sql, checkId: string): Promise<CheckRow | null> {
  const [row] = await sql<CheckRow[]>`
    UPDATE station_limit_checks
    SET busy_until = now() + ${`${String(LEASE_MS / 1000)} seconds`}::interval, updated_at = now()
    WHERE id = ${checkId} AND status = 'running'
      AND (busy_until IS NULL OR busy_until < now())
    RETURNING *`;
  return row ?? null;
}

async function release(sql: postgres.Sql, checkId: string): Promise<void> {
  await sql`UPDATE station_limit_checks SET busy_until = NULL WHERE id = ${checkId} AND status = 'running'`;
}

function stepRun(deps: LimitCheckDeps, station: CheckStation, row: CheckRow): StepRun {
  const run: StepRun = {
    deps,
    station,
    checkId: row.id,
    steps: row.steps,
    pendingClears: row.pending_clears,
    known: row.known_profiles ?? [],
    persist: async () => {
      const [kept] = await deps.sql<{ id: string }[]>`
        UPDATE station_limit_checks
        SET steps = ${deps.sql.json(run.steps)},
          pending_clears = ${deps.sql.json(run.pendingClears)},
          known_profiles = ${deps.sql.json(run.known)},
          busy_until = now() + ${`${String(LEASE_MS / 1000)} seconds`}::interval,
          updated_at = now()
        WHERE id = ${row.id} AND status = 'running'
        RETURNING id`;
      if (kept == null) throw new LimitCheckAborted('abandoned');
    },
  };
  return run;
}

/** Clears pending test profiles of a run that may have ended meanwhile: the clears are kept unguarded. */
function clearTarget(
  run: StepRun,
): Pick<StepRun, 'deps' | 'station' | 'pendingClears' | 'persist'> {
  return {
    deps: run.deps,
    station: run.station,
    pendingClears: run.pendingClears,
    persist: async () => {
      await run.deps.sql`
        UPDATE station_limit_checks
        SET pending_clears = ${run.deps.sql.json(run.pendingClears)},
          updated_at = now()
        WHERE id = ${run.checkId}`;
    },
  };
}

/** Load management holds a station while its check runs or a test profile may remain: ask it to look again. */
async function releaseLoadManagementHold(deps: LimitCheckDeps, stationId: string): Promise<void> {
  try {
    await requestLoadManagementRecompute(deps.sql, { stationUuid: stationId }, 'limit_check_ended');
  } catch (err: unknown) {
    deps.log.warn(
      { err, stationId },
      'Load management recompute after a Charging Limit Check failed',
    );
  }
}

/** Ends a running check once (P5); false when another path ended it first. */
async function finish(
  run: StepRun,
  status: LimitCheckStatus,
  reason: LimitCheckIncompleteReason | null,
): Promise<boolean> {
  const result = status === 'completed' ? resultOf(run) : null;
  const ended = await run.deps.sql<{ id: string }[]>`
    UPDATE station_limit_checks
    SET status = ${status}, incomplete_reason = ${reason}, finished_at = now(), busy_until = NULL,
      steps = ${run.deps.sql.json(run.steps)},
      pending_clears = ${run.deps.sql.json(run.pendingClears)},
      result = ${result == null ? null : run.deps.sql.json(result)},
      updated_at = now()
    WHERE id = ${run.checkId} AND status = 'running'
    RETURNING id`;
  await releaseLoadManagementHold(run.deps, run.station.id);
  return ended.length > 0;
}

/** The shapes a run tries, in the order its steps run. */
function shapesOf(steps: readonly LimitCheckStep[]): LimitCheckShape[] {
  return steps
    .map((s) => stepShapeRole(s.id))
    .filter((r) => r?.role === 'shape')
    .map((r) => (r as { shape: LimitCheckShape }).shape);
}

function resultOf(run: StepRun): LimitCheckResult {
  const passed = shapesOf(run.steps).find((shape) => shapePassed(run.steps, shape)) ?? null;
  const units = new Set<LimitCheckUnit>();
  const failures: LimitCheckFailure[] = [];
  for (const step of run.steps) {
    const role = stepShapeRole(step.id);
    if (role == null) continue;
    for (const evse of step.evses) {
      if (role.shape === passed && evse.outcome === 'passed' && evse.unit != null) {
        units.add(evse.unit);
      }
      if (role.role !== 'pause' && evse.outcome === 'failed') {
        failures.push({ stepId: step.id, evseId: evse.evseId, problem: evse.problem ?? 'failed' });
      }
    }
    for (const c of step.conflicts) {
      failures.push({ stepId: step.id, evseId: c.evseId, problem: `conflict_${c.source}` });
    }
    if (role.role === 'shape' && step.state === 'failed' && step.evses.length === 0) {
      failures.push({ stepId: step.id, evseId: null, problem: step.summary.code });
    }
  }
  const pause = passed == null ? undefined : run.steps.find((s) => s.id === `${passed}_pause`);
  return {
    shape: passed,
    method: passed == null ? null : SHAPE_METHOD[passed],
    pauseAccepted: pause?.state === 'passed' ? true : pause?.state === 'warning' ? false : null,
    provenUnits: Array.from(units).sort(),
    failures,
    blindSpots: !isOcpp2x(run.station.protocol),
  };
}

function skip(run: StepRun, id: LimitCheckStepId, code: string): void {
  const step = run.steps.find((s) => s.id === id);
  if (step == null) return;
  step.state = 'skipped';
  step.summary = { code, params: {} };
  step.finishedAt = run.deps.now().toISOString();
}

/** True when a 2.x station refused a TxDefaultProfile shape as an unsupported purpose. */
function txDefaultUnsupported(run: StepRun, shape: LimitCheckShape): boolean {
  if (shape === 'station_limit') return false;
  return run.steps.some(
    (s) =>
      s.id !== shape &&
      (s.id === 'connector_default_l1' || s.id === 'connector_default_l0') &&
      s.evses.some((e) => e.reasonCode === 'UnsupportedPurpose'),
  );
}

/**
 * What happens to a pending sending step instead of sending: a skip reason, a
 * failure without a send, or null when it sends.
 */
function stepDecision(
  run: StepRun,
  id: LimitCheckStepId,
): { kind: 'skip' | 'fail'; code: string } | null {
  const role = stepShapeRole(id);
  if (role == null) return null;
  const ids = shapeStepIds(role.shape);
  if (role.role === 'shape') {
    if (shapesOf(run.steps).some((shape) => shapePassed(run.steps, shape))) {
      return { kind: 'skip', code: 'skipped_earlier_shape' };
    }
    return txDefaultUnsupported(run, role.shape)
      ? { kind: 'fail', code: 'unsupported_purpose' }
      : null;
  }
  if (run.steps.find((s) => s.id === ids.shape)?.state !== 'passed') {
    return { kind: 'skip', code: 'skipped_not_accepted' };
  }
  if (role.role === 'pause' && !shapePassed(run.steps, role.shape)) {
    return { kind: 'skip', code: 'skipped_not_passed' };
  }
  if (role.role === 'pause' && !run.station.evses.some((e) => e.ac)) {
    return { kind: 'skip', code: 'skipped_no_ac' };
  }
  return null;
}

/**
 * Runs the steps in order. `reads` stops at the first step that would send,
 * records what every sending step may send and waits for the operator's one
 * confirmation (C6); `all` runs every step to the end.
 */
async function advance(run: StepRun, mode: 'reads' | 'all'): Promise<'waiting' | 'done'> {
  for (const step of run.steps) {
    const id = step.id;
    if (step.state !== 'pending') continue;
    if (id === 'follows_change') {
      step.summary = { code: 'pending_b6', params: {} };
      continue;
    }
    if (id === 'settings') {
      await runSettingsStep(run);
      await run.persist();
      continue;
    }
    if (id === 'profiles') {
      await runProfilesStep(run);
      await run.persist();
      continue;
    }
    const decision = stepDecision(run, id);
    if (decision?.kind === 'skip') {
      skip(run, id, decision.code);
      continue;
    }
    if (decision?.kind === 'fail') {
      step.state = 'failed';
      step.summary = { code: decision.code, params: {} };
      step.finishedAt = run.deps.now().toISOString();
      continue;
    }
    if (mode === 'reads') {
      for (const other of run.steps) {
        if (other.kind === 'send') other.planned = plannedProfiles(run, other.id);
      }
      await run.persist();
      return 'waiting';
    }
    const role = stepShapeRole(id);
    if (role?.role === 'shape') await runShapeStep(run, role.shape);
    else if (role?.role === 'update') await runUpdateInPlaceStep(run, role.shape);
    else if (role?.role === 'pause') await runPauseStep(run, role.shape);
    await run.persist();
  }
  return 'done';
}

/** Clears every pending test profile it can (C3); the ones the station did not confirm stay. */
async function clearPending(
  run: Pick<StepRun, 'deps' | 'station' | 'pendingClears' | 'persist'>,
): Promise<void> {
  for (const clear of [...run.pendingClears]) {
    try {
      await clearTestProfile(run, clear);
    } catch (err) {
      run.deps.log.warn(
        { err, stationId: run.station.ocppId, profileId: clear.profileId },
        'Charging Limit Check clear failed; kept for the cleanup',
      );
    }
  }
}

async function runGuarded(
  run: StepRun,
  actor: LimitCheckActor | null,
  mode: 'reads' | 'all',
): Promise<void> {
  try {
    const state = await advance(run, mode);
    if (state === 'done') {
      const ended = await finish(run, 'completed', null);
      if (actor != null && ended) {
        const passed = passedMethod(resultOf(run));
        await audit(
          actor,
          run.station.id,
          passed != null
            ? `Charging Limit Check completed: passed ${passed}`
            : 'Charging Limit Check completed: no shape passed',
          { after: { limitCheckId: run.checkId, passedMethod: passed } },
          run.deps.log,
        );
      }
    } else {
      await release(run.deps.sql, run.checkId);
    }
  } catch (err) {
    const reason: LimitCheckIncompleteReason =
      err instanceof LimitCheckAborted ? err.reason : 'command_failed';
    if (!(err instanceof LimitCheckAborted)) {
      run.deps.log.error(
        { err, stationId: run.station.ocppId, checkId: run.checkId },
        'Charging Limit Check step failed',
      );
    }
    const target = clearTarget(run);
    await clearPending(target);
    await target.persist();
    const ended = await finish(run, 'incomplete', reason);
    if (actor != null && ended) {
      await audit(
        actor,
        run.station.id,
        `Charging Limit Check incomplete: ${reason}`,
        { after: { limitCheckId: run.checkId, incompleteReason: reason } },
        run.deps.log,
      );
    }
  }
}

export async function startLimitCheck(
  deps: LimitCheckDeps,
  input: { stationId: string; actor: LimitCheckActor },
): Promise<LimitCheckOutcome> {
  await clearInterruptedLimitChecks(deps, input.stationId);
  const station = await readCheckStation(deps.sql, input.stationId);
  if (station == null) return { ok: false, error: 'station_not_found' };
  if (!station.online) return { ok: false, error: 'station_offline' };
  // A Local Controller sets the limits of a member of its zone (plan I4), and
  // the controller's own station limit is the zone budget: no test profiles.
  const [zone] = await deps.sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM charging_stations cs
    JOIN panels p ON p.local_controller_id = COALESCE(cs.local_controller_id, cs.id)
    WHERE cs.id = ${station.id}
      AND (cs.local_controller_id IS NOT NULL OR cs.kind = 'local_controller')`;
  if ((zone?.n ?? 0) > 0) return { ok: false, error: 'controller_zone' };
  const idle = await stationIdleState(deps.sql, station.id);
  if (idle === 'session') return { ok: false, error: 'station_charging' };
  if (idle === 'busy') return { ok: false, error: 'station_not_idle' };
  if (idle === 'offline') return { ok: false, error: 'station_offline' };
  if (!hasTestProfileIds(station)) return { ok: false, error: 'no_profile_id' };
  const steps = limitCheckStepOrder().map(emptyStep);
  const evseSet = await stationEvseSet(deps.sql, station.id);
  let row: CheckRow | undefined;
  try {
    [row] = await deps.sql<CheckRow[]>`
      INSERT INTO station_limit_checks
        (id, station_id, status, ocpp_protocol, firmware_version, started_by, busy_until, steps,
          evse_set)
      VALUES (${generateId('stationLimitCheck')}, ${station.id}, 'running', ${station.protocol},
        ${station.firmware}, ${input.actor.userId},
        now() + ${`${String(LEASE_MS / 1000)} seconds`}::interval,
        ${deps.sql.json(steps)}, ${evseSet})
      ON CONFLICT (station_id) WHERE status = 'running' DO NOTHING
      RETURNING *`;
  } catch (err) {
    deps.log.warn({ err, stationId: station.id }, 'Charging Limit Check start failed');
    throw err;
  }
  if (row == null) return { ok: false, error: 'check_running' };
  await audit(
    input.actor,
    station.id,
    'Charging Limit Check started',
    {
      after: {
        limitCheckId: row.id,
        ocppProtocol: station.protocol,
        firmwareVersion: station.firmware,
        shapeOrder: limitCheckShapeOrder(),
      },
    },
    deps.log,
  );
  const run = stepRun(deps, station, row);
  await runGuarded(run, input.actor, 'reads');
  const fresh = await readCheck(deps.sql, station.id, row.id);
  return { ok: true, check: viewOf(fresh ?? row) };
}

/**
 * The operator's one confirmation (C6): runs every sending step to the end,
 * each still idle only, never replacing and clearing by id, stopping at any abort.
 */
export async function runLimitCheck(
  deps: LimitCheckDeps,
  input: {
    stationId: string;
    checkId: string;
    confirmUnchecked: boolean;
    actor: LimitCheckActor;
  },
): Promise<LimitCheckOutcome> {
  const current = await readCheck(deps.sql, input.stationId, input.checkId);
  if (current == null) return { ok: false, error: 'check_not_found' };
  if (!limitCheckAwaitingConfirmation(current)) return { ok: false, error: 'step_not_ready' };
  const profiles = current.steps.find((s) => s.id === 'profiles');
  if ((profiles?.unchecked.length ?? 0) > 0 && !input.confirmUnchecked) {
    return { ok: false, error: 'confirmation_required' };
  }
  const station = await readCheckStation(deps.sql, input.stationId);
  if (station == null) return { ok: false, error: 'station_not_found' };
  const row = await claim(deps.sql, input.checkId);
  if (row == null) return { ok: false, error: 'step_not_ready' };
  if (!limitCheckAwaitingConfirmation(row)) {
    await release(deps.sql, input.checkId);
    return { ok: false, error: 'step_not_ready' };
  }
  const run = stepRun(deps, station, row);
  await runGuarded(run, input.actor, 'all');
  const fresh = await readCheck(deps.sql, input.stationId, input.checkId);
  return { ok: true, check: viewOf(fresh ?? row) };
}

export async function cancelLimitCheck(
  deps: LimitCheckDeps,
  input: { stationId: string; checkId: string; actor: LimitCheckActor },
): Promise<LimitCheckOutcome> {
  const current = await readCheck(deps.sql, input.stationId, input.checkId);
  if (current == null) return { ok: false, error: 'check_not_found' };
  if (current.status !== 'running') return { ok: true, check: viewOf(current) };
  const station = await readCheckStation(deps.sql, input.stationId);
  if (station == null) return { ok: false, error: 'station_not_found' };
  const row = await claim(deps.sql, input.checkId);
  if (row == null) return { ok: false, error: 'step_not_ready' };
  const run = stepRun(deps, station, row);
  if (station.online) await clearPending(clearTarget(run));
  await finish(run, 'cancelled', null);
  await audit(
    input.actor,
    station.id,
    'Charging Limit Check cancelled',
    {
      after: { limitCheckId: row.id },
    },
    deps.log,
  );
  const fresh = await readCheck(deps.sql, input.stationId, input.checkId);
  return { ok: true, check: viewOf(fresh ?? row) };
}

/** Reads a check and changes nothing (the AI read tool). */
export async function readLimitCheck(
  sql: postgres.Sql,
  input: { stationId: string; checkId: string },
): Promise<LimitCheckView | null> {
  const row = await readCheck(sql, input.stationId, input.checkId);
  return row == null ? null : viewOf(row);
}

/**
 * Reads a check for the operator who watches it (C4): the station's
 * interrupted checks are cleaned up first, and a running check whose station
 * is no longer idle stops and clears its test profiles.
 */
export async function getLimitCheck(
  deps: LimitCheckDeps,
  input: { stationId: string; checkId: string; actor: LimitCheckActor },
): Promise<LimitCheckView | null> {
  const current = await readCheck(deps.sql, input.stationId, input.checkId);
  if (current == null) return null;
  await clearInterruptedLimitChecks(deps, input.stationId);
  if (current.status === 'running') {
    const idle = await stationIdleState(deps.sql, input.stationId);
    const reason: LimitCheckIncompleteReason | null =
      idle === 'session' ? 'session_started' : idle === 'busy' ? 'station_not_idle' : null;
    const row = reason != null ? await claim(deps.sql, input.checkId) : null;
    const station = row != null ? await readCheckStation(deps.sql, input.stationId) : null;
    if (reason != null && row != null && station != null) {
      const run = stepRun(deps, station, row);
      if (station.online) await clearPending(clearTarget(run));
      if (await finish(run, 'incomplete', reason)) {
        await audit(
          input.actor,
          station.id,
          `Charging Limit Check incomplete: ${reason}`,
          { after: { limitCheckId: run.checkId, incompleteReason: reason } },
          deps.log,
        );
      }
    }
  }
  const fresh = await readCheck(deps.sql, input.stationId, input.checkId);
  return fresh == null ? null : viewOf(fresh);
}

export async function listLimitChecks(
  sql: postgres.Sql,
  input: { stationId: string; page: number; limit: number },
): Promise<{ data: LimitCheckView[]; total: number }> {
  const offset = (input.page - 1) * input.limit;
  const [rows, [count]] = await Promise.all([
    sql<CheckRow[]>`
      SELECT * FROM station_limit_checks WHERE station_id = ${input.stationId}
      ORDER BY started_at DESC, id DESC LIMIT ${input.limit} OFFSET ${offset}`,
    sql<{ total: number }[]>`
      SELECT count(*)::int AS total FROM station_limit_checks WHERE station_id = ${input.stationId}`,
  ]);
  return { data: rows.map(viewOf), total: count?.total ?? 0 };
}

function newestFinishedOf(
  row: CheckRow | undefined,
): Parameters<typeof limitMethodStatus>[0]['newestFinished'] {
  return row == null
    ? null
    : {
        status: row.status,
        firmwareVersion: row.firmware_version,
        outOfDateAt: row.out_of_date_at,
        result: row.result,
      };
}

export interface LimitMethodStatusView {
  status: LimitMethodStatus;
  method: string | null;
  checkId: string | null;
  appliedAt: string | null;
  appliedBy: string | null;
  followState: string | null;
  runningCheckId: string | null;
  pendingClears: number;
}

export async function stationLimitMethodStatus(
  sql: postgres.Sql,
  stationId: string,
): Promise<LimitMethodStatusView | null> {
  const [station] = await sql<{ method: string | null; firmware: string | null }[]>`
    SELECT load_limit_method AS method, firmware_version AS firmware
    FROM charging_stations WHERE id = ${stationId}`;
  if (station == null) return null;
  const [[applied], [finished], [running], [pending]] = await Promise.all([
    sql<CheckRow[]>`
      SELECT * FROM station_limit_checks WHERE station_id = ${stationId} AND applied_method IS NOT NULL
      ORDER BY applied_at DESC, id DESC LIMIT 1`,
    sql<CheckRow[]>`
      SELECT * FROM station_limit_checks WHERE station_id = ${stationId} AND status <> 'running'
      ORDER BY started_at DESC, id DESC LIMIT 1`,
    sql<{ id: string }[]>`
      SELECT id FROM station_limit_checks WHERE station_id = ${stationId} AND status = 'running' LIMIT 1`,
    sql<{ total: number }[]>`
      SELECT COALESCE(sum(jsonb_array_length(pending_clears)), 0)::int AS total
      FROM station_limit_checks WHERE station_id = ${stationId} AND status <> 'running'`,
  ]);
  return {
    status: limitMethodStatus({
      stationMethod: station.method,
      stationFirmware: station.firmware,
      newestFinished: newestFinishedOf(finished),
    }),
    method: station.method,
    checkId: applied?.id ?? null,
    appliedAt: toIsoOrNull(applied?.applied_at ?? null),
    appliedBy: applied?.applied_by ?? null,
    followState: applied?.follow_state ?? null,
    runningCheckId: running?.id ?? null,
    pendingClears: pending?.total ?? 0,
  };
}

/**
 * Apply <method>: the method the run passed becomes the station's load limit
 * method, and load management computes the station again at once.
 */
export async function applyLimitCheckMethod(
  deps: LimitCheckDeps,
  input: { stationId: string; checkId: string; method: LoadLimitMethod; actor: LimitCheckActor },
): Promise<LimitCheckOutcome> {
  const current = await readCheck(deps.sql, input.stationId, input.checkId);
  if (current == null) return { ok: false, error: 'check_not_found' };
  const passed = current.status === 'completed' ? passedMethod(current.result) : null;
  if (passed == null || passed !== input.method) return { ok: false, error: 'method_not_passed' };
  const station = await readCheckStation(deps.sql, input.stationId);
  if (station == null) return { ok: false, error: 'station_not_found' };
  if (station.siteId == null) return { ok: false, error: 'station_not_on_site' };
  const method = input.method;
  // The running check, the newest check, the firmware, the protocol and the EVSE set
  // are read under the method writer's site and station locks.
  const change = await changeStationLoadLimitMethodForCheck(deps.sql, {
    siteId: station.siteId,
    stationId: station.id,
    method,
    limitCheck: {
      checkId: current.id,
      firmwareVersion: current.firmware_version,
      ocppProtocol: current.ocpp_protocol,
      evseSet: current.evse_set,
    },
  });
  if (change.kind === 'not_found') return { ok: false, error: 'station_not_found' };
  if (change.kind === 'check_running') return { ok: false, error: 'check_running' };
  if (change.kind === 'check_outdated') return { ok: false, error: 'check_outdated' };
  if (change.kind === 'active_session') return { ok: false, error: 'station_charging' };
  if (change.kind === 'evse_defaults_only') return { ok: false, error: 'evse_defaults_only' };
  for (const unit of current.result?.provenUnits ?? []) {
    await recordStationRateUnit(deps.sql, station.id, unit);
  }
  await deps.sql`
    UPDATE station_limit_checks
    SET applied_method = ${method}, applied_by = ${input.actor.userId}, applied_at = now(),
      updated_at = now()
    WHERE id = ${current.id}`;
  await audit(
    input.actor,
    station.id,
    'load limit method changed by the Charging Limit Check',
    {
      before: { loadLimitMethod: change.before },
      after: { loadLimitMethod: method },
      facts: { limitCheckId: current.id },
    },
    deps.log,
  );
  try {
    await requestLoadManagementRecompute(
      deps.sql,
      { stationUuid: station.id },
      'limit_method_applied',
    );
  } catch (err: unknown) {
    deps.log.warn(
      { err, stationId: station.id },
      'Load management recompute after an applied limit method failed; the next cycle applies it',
    );
  }
  const fresh = await readCheck(deps.sql, input.stationId, input.checkId);
  return { ok: true, check: viewOf(fresh ?? current) };
}

/**
 * Ends abandoned runs and clears the test profiles of finished runs the station
 * did not confirm (C3). Runs for one station, or for every station (the cron).
 */
export async function clearInterruptedLimitChecks(
  deps: LimitCheckDeps,
  stationId?: string,
): Promise<{ abandoned: number; cleared: number }> {
  const abandoned = await deps.sql<{ id: string; station_id: string }[]>`
    UPDATE station_limit_checks
    SET status = 'incomplete', incomplete_reason = 'abandoned', finished_at = now(),
      busy_until = NULL, updated_at = now()
    WHERE status = 'running'
      AND (${stationId ?? null}::text IS NULL OR station_id = ${stationId ?? null})
      AND COALESCE(busy_until, updated_at) < now() - ${`${String(ABANDONED_AFTER_MS / 1000)} seconds`}::interval
    RETURNING id, station_id`;
  for (const row of abandoned) await releaseLoadManagementHold(deps, row.station_id);
  const rows = await deps.sql<CheckRow[]>`
    SELECT lc.* FROM station_limit_checks lc
    JOIN charging_stations cs ON cs.id = lc.station_id
    WHERE lc.status <> 'running' AND jsonb_array_length(lc.pending_clears) > 0
      AND cs.is_online
      AND (${stationId ?? null}::text IS NULL OR lc.station_id = ${stationId ?? null})
    LIMIT 100`;
  let cleared = 0;
  for (const row of rows) {
    const station = await readCheckStation(deps.sql, row.station_id);
    if (station == null) continue;
    const pendingClears = [...row.pending_clears];
    const before = pendingClears.length;
    const target = {
      deps,
      station,
      pendingClears,
      persist: async () => {
        await deps.sql`
          UPDATE station_limit_checks
          SET pending_clears = ${deps.sql.json(pendingClears)},
            updated_at = now()
          WHERE id = ${row.id}`;
      },
    };
    await clearPending(target);
    cleared += before - pendingClears.length;
    if (before > 0 && pendingClears.length === 0) {
      await releaseLoadManagementHold(deps, row.station_id);
    }
  }
  return { abandoned: abandoned.length, cleared };
}

/** The method status of many stations at once, for the load management station rows. */
export async function stationLimitMethodStatuses(
  sql: postgres.Sql,
  stationIds: readonly string[],
): Promise<Map<string, LimitMethodStatus>> {
  const out = new Map<string, LimitMethodStatus>();
  if (stationIds.length === 0) return out;
  const ids = [...stationIds];
  const [stations, finished] = await Promise.all([
    sql<{ id: string; method: string | null; firmware: string | null }[]>`
      SELECT id, load_limit_method AS method, firmware_version AS firmware
      FROM charging_stations WHERE id = ANY(${ids})`,
    sql<CheckRow[]>`
      SELECT DISTINCT ON (station_id) * FROM station_limit_checks
      WHERE station_id = ANY(${ids}) AND status <> 'running'
      ORDER BY station_id, started_at DESC, id DESC`,
  ]);
  const finishedBy = new Map(finished.map((r) => [r.station_id, r]));
  for (const station of stations) {
    const f = finishedBy.get(station.id);
    out.set(
      station.id,
      limitMethodStatus({
        stationMethod: station.method,
        stationFirmware: station.firmware,
        newestFinished: newestFinishedOf(f),
      }),
    );
  }
  return out;
}

/** The method each station's newest finished check passed, while it still
 * counts (the station's current firmware, not marked out of date); a station
 * without such a run has no entry. The CSMS marks that method's option. */
export async function stationLimitCheckPassedMethods(
  sql: postgres.Sql,
  stationIds: readonly string[],
): Promise<Map<string, LoadLimitMethod>> {
  const out = new Map<string, LoadLimitMethod>();
  if (stationIds.length === 0) return out;
  const ids = [...stationIds];
  const [stations, finished] = await Promise.all([
    sql<{ id: string; firmware: string | null }[]>`
      SELECT id, firmware_version AS firmware FROM charging_stations WHERE id = ANY(${ids})`,
    sql<CheckRow[]>`
      SELECT DISTINCT ON (station_id) * FROM station_limit_checks
      WHERE station_id = ANY(${ids}) AND status <> 'running'
      ORDER BY station_id, started_at DESC, id DESC`,
  ]);
  const finishedBy = new Map(finished.map((r) => [r.station_id, r]));
  for (const station of stations) {
    const f = finishedBy.get(station.id);
    if (f == null) continue;
    const passed = passedMethod(f.result);
    if (
      passed != null &&
      (f.firmware_version ?? null) === (station.firmware ?? null) &&
      f.out_of_date_at == null
    ) {
      out.set(station.id, passed);
    }
  }
  return out;
}

interface LimitSwitchOver {
  managed: boolean;
  method: string | null;
  newLimits: {
    kind: 'evse_defaults' | 'station_limit';
    /** Limits the station accepted. */
    inForce: number;
    total: number;
    problems: Array<{ evseId: number; reason: 'refused' | 'no_answer' }>;
  } | null;
  oldLimitsWaiting: number;
  /** Every new limit is in force and every old one cleared. */
  done: boolean;
}

function limitProblem(status: LimitRecordStatus): 'refused' | 'no_answer' | null {
  if (status === 'refused') return 'refused';
  if (status === 'lost') return 'no_answer';
  return null;
}

/**
 * The switch-over of a station to its applied method, read from its load
 * management entry: the new limits in force, the old ones still to clear.
 */
export async function stationLimitSwitchOver(
  sql: postgres.Sql,
  stationId: string,
): Promise<LimitSwitchOver | null> {
  const [row] = await sql<{ method: string | null; applied: unknown }[]>`
    SELECT cs.load_limit_method AS method, slm.applied_allocations AS applied
    FROM charging_stations cs
    LEFT JOIN site_load_management slm ON slm.site_id = cs.site_id
    WHERE cs.id = ${stationId}`;
  if (row == null) return null;
  const entry = (parseAppliedAllocations(row.applied) ?? []).find(
    (e) => e.stationDbId === stationId,
  );
  if (entry == null) {
    return {
      managed: false,
      method: row.method,
      newLimits: null,
      oldLimitsWaiting: 0,
      done: false,
    };
  }
  const view = stationLimitRecordView(entry);
  const newLimits: LimitSwitchOver['newLimits'] =
    view.records.length === 0
      ? null
      : {
          kind: view.kind,
          inForce: view.records.filter((r) => r.status === 'accepted').length,
          total: view.records.length,
          problems: view.records.flatMap((r) => {
            const reason = limitProblem(r.status);
            return reason == null ? [] : [{ evseId: r.evseNumber, reason }];
          }),
        };
  const oldLimitsWaiting = view.retired.length;
  return {
    managed: true,
    method: row.method,
    newLimits,
    oldLimitsWaiting,
    done: newLimits != null && newLimits.inForce === newLimits.total && oldLimitsWaiting === 0,
  };
}

interface StationLoadManagementContext {
  siteId: string | null;
  siteName: string | null;
  circuitId: string | null;
  circuitName: string | null;
  /** Load management is on at the station's site. */
  enabled: boolean;
}

/** Where the station sits in load management: its site, its circuit and whether it is on. */
export async function stationLoadManagementContext(
  sql: postgres.Sql,
  stationId: string,
): Promise<StationLoadManagementContext | null> {
  const [row] = await sql<
    {
      site_id: string | null;
      site_name: string | null;
      circuit_id: string | null;
      circuit_name: string | null;
      enabled: boolean;
    }[]
  >`
    SELECT cs.site_id, s.name AS site_name, c.id AS circuit_id, c.name AS circuit_name,
      COALESCE(slm.is_enabled, false) AS enabled
    FROM charging_stations cs
    LEFT JOIN sites s ON s.id = cs.site_id
    LEFT JOIN (circuits c JOIN panels p ON p.id = c.panel_id)
      ON c.id = cs.circuit_id AND p.site_id = cs.site_id
    LEFT JOIN site_load_management slm ON slm.site_id = cs.site_id
    WHERE cs.id = ${stationId}`;
  if (row == null) return null;
  const onCircuit = row.circuit_id != null;
  return {
    siteId: row.site_id,
    siteName: row.site_name,
    circuitId: onCircuit ? row.circuit_id : null,
    circuitName: onCircuit ? row.circuit_name : null,
    enabled: row.enabled,
  };
}
