// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { OCPP_COMMAND_RESPONSE_TIMEOUT_MS } from '@evtivity/load-rules/load-limit-records';
import type postgres from 'postgres';
import type { ServiceLogger } from '@evtivity/lib';
import { isOcpp2x } from '@evtivity/lib/ocpp-version';
import { isDcConnector } from '@evtivity/lib/connector-power';
import {
  circuitConductorPhases,
  effectiveCircuitVoltageV,
} from '@evtivity/load-rules/load-allocation';
import {
  buildTestProfileRequest,
  compositeEquals,
  compositeGate,
  compositeHolds,
  compositeReading,
  evseTestLimit,
  knownProfileOf,
  limitCheckProfileId,
  LIMIT_CHECK_MAX_EVSE,
  LIMIT_CHECK_PROFILE_ID_OFFSET,
  LIMIT_CHECK_SHAPE_ID_STRIDE,
  LIMIT_CHECK_SHAPES,
  shapeProfileKind,
  shapePurpose,
  shapeStackLevel,
  shapeStepIds,
  slotConflicts,
  stepShapeRole,
  updateInPlaceLimit,
  type KnownProfile,
  type LimitCheckConflict,
  type LimitCheckEvseResult,
  type LimitCheckIncompleteReason,
  type LimitCheckPlannedProfile,
  type LimitCheckShape,
  type LimitCheckStep,
  type LimitCheckUnit,
  type PendingClear,
} from '@evtivity/lib/charging-limit-check';
import type { CommandResult } from './ocpp-command.js';
import { loadManagementProfileId } from '@evtivity/load-rules/load-management-profiles';

type SendCommand = (
  stationOcppId: string,
  action: string,
  payload: Record<string, unknown>,
  version?: string,
  options?: { timeoutMs?: number; noQueue?: boolean },
) => Promise<CommandResult>;

export interface LimitCheckDeps {
  sql: postgres.Sql;
  send: SendCommand;
  now: () => Date;
  wait: (ms: number) => Promise<void>;
  log: ServiceLogger;
  /** Aborted when this process stops: the run ends and takes its test limits back. */
  signal?: AbortSignal;
}

interface CheckEvse {
  evseId: number;
  ac: boolean;
  rating: { unit: LimitCheckUnit; limit: number } | null;
}

export interface CheckStation {
  id: string;
  ocppId: string;
  protocol: string;
  firmware: string | null;
  online: boolean;
  siteId: string | null;
  method: string | null;
  unitBoxBudgets: boolean;
  circuit: { voltageV: number; phases: number } | null;
  profileIdBase: number;
  evses: CheckEvse[];
}

/** A run ended early (a session started, the station went offline). */
export class LimitCheckAborted extends Error {
  constructor(readonly reason: LimitCheckIncompleteReason) {
    super(`Charging Limit Check stopped: ${reason}`);
  }
}

/** An operator cancelled the run: no further test limit goes out, and those sent are taken back. */
export class LimitCheckCancelled extends Error {
  constructor() {
    super('Charging Limit Check cancelled');
  }
}

/** Another process took the run over, so this one works on it no more. */
export class LimitCheckLost extends Error {
  constructor() {
    super('Charging Limit Check taken over by another process');
  }
}

/** A known profile holds the id or the slot of a test profile: the step sends nothing more. */
class LimitCheckSlotTaken extends Error {
  constructor(readonly conflicts: LimitCheckConflict[]) {
    super('Charging Limit Check slot taken');
  }
}

export interface StepRun {
  deps: LimitCheckDeps;
  station: CheckStation;
  checkId: string;
  steps: LimitCheckStep[];
  pendingClears: PendingClear[];
  known: KnownProfile[];
  /**
   * Persists the run's steps, known profiles and pending clears (before every send) and keeps the
   * lease. Throws LimitCheckLost when the run is not ours.
   */
  persist: () => Promise<void>;
  /**
   * Keeps the lease before a command, so no other process takes over a run that still works, and
   * says whether the run was cancelled. Throws LimitCheckLost as `persist`.
   */
  renew: () => Promise<{ cancelled: boolean }>;
  /** Test limits whose send outlived the lease: they are taken back once more. */
  lostSends: PendingClear[];
}

const REPORT_WAIT_MS = 10_000;
const REPORT_POLL_MS = 250;
const CLEARED_COPY_WAIT_MS = 5_000;
const COMPOSITE_DURATION_S = 60;
const GATE_DURATION_S = 604_800;
const CONFIG_KEYS_16 = [
  'SupportedFeatureProfiles',
  'ChargingScheduleAllowedChargingRateUnit',
  'ChargeProfileMaxStackLevel',
  'ChargingScheduleMaxPeriods',
  'MaxChargingProfilesInstalled',
];
const SMART_CHARGING_VARIABLES_2X = [
  'RateUnit',
  'ProfileStackLevel',
  'PeriodsPerSchedule',
  'Entries',
  'MaxExternalConstraintsId',
];

function is16(station: CheckStation): boolean {
  return !isOcpp2x(station.protocol);
}

export async function readCheckStation(
  sql: postgres.Sql,
  stationId: string,
): Promise<CheckStation | null> {
  const [row] = await sql<
    {
      id: string;
      ocpp_id: string;
      protocol: string | null;
      firmware: string | null;
      online: boolean;
      site_id: string | null;
      method: string | null;
      unit_box_budgets: boolean;
      circuit_voltage_v: number | null;
      phase_connections: string | null;
      panel_voltage_v: number | null;
      panel_phases: number | null;
      max_external_id: string | null;
    }[]
  >`
    SELECT cs.id, cs.station_id AS ocpp_id, cs.ocpp_protocol AS protocol,
      cs.firmware_version AS firmware, cs.is_online AS online, cs.site_id,
      cs.load_limit_method AS method,
      EXISTS (SELECT 1 FROM station_unit_load_budgets b WHERE b.station_id = cs.id)
        AS unit_box_budgets,
      c.voltage_v AS circuit_voltage_v, c.phase_connections,
      p.voltage_v AS panel_voltage_v, p.phases AS panel_phases,
      (SELECT sc.value FROM station_configurations sc
        WHERE sc.station_id = cs.id AND sc.variable = 'MaxExternalConstraintsId'
          AND sc.attribute_type = 'Actual'
        LIMIT 1) AS max_external_id
    FROM charging_stations cs
    LEFT JOIN circuits c ON c.id = cs.circuit_id
    LEFT JOIN panels p ON p.id = c.panel_id
    WHERE cs.id = ${stationId}`;
  if (row == null) return null;
  const connectors = await sql<
    {
      evse_id: number;
      connector_type: string | null;
      max_power_kw: string | null;
      max_current_amps: number | string | null;
    }[]
  >`
    SELECT e.evse_id, con.connector_type, con.max_power_kw, con.max_current_amps
    FROM evses e
    JOIN connectors con ON con.evse_id = e.id
    WHERE e.station_id = ${stationId} AND e.evse_id > 0
      AND e.retired_at IS NULL AND con.retired_at IS NULL
    ORDER BY e.evse_id, con.connector_id`;
  const circuit =
    row.panel_voltage_v != null && row.panel_phases != null
      ? {
          voltageV: effectiveCircuitVoltageV(
            row.circuit_voltage_v,
            row.panel_voltage_v,
            row.panel_phases,
          ),
          phases: circuitConductorPhases(row.phase_connections, row.panel_phases),
        }
      : null;
  const byEvse = new Map<
    number,
    { dc: boolean; powerKw: number | null; currentA: number | null }
  >();
  for (const c of connectors) {
    const entry = byEvse.get(c.evse_id) ?? { dc: false, powerKw: null, currentA: null };
    const power = c.max_power_kw != null ? Number(c.max_power_kw) : null;
    const current = c.max_current_amps != null ? Number(c.max_current_amps) : null;
    entry.dc ||= isDcConnector({ connectorType: c.connector_type, maxPowerKw: c.max_power_kw });
    if (power != null && (entry.powerKw == null || power > entry.powerKw)) entry.powerKw = power;
    if (current != null && (entry.currentA == null || current > entry.currentA)) {
      entry.currentA = current;
    }
    byEvse.set(c.evse_id, entry);
  }
  const evses: CheckEvse[] = Array.from(byEvse, ([evseId, e]) => ({
    evseId,
    ac: !e.dc,
    rating: evseTestLimit({
      ac: !e.dc,
      maxCurrentA: e.currentA,
      maxPowerKw: e.powerKw,
      circuit,
    }),
  }));
  return {
    id: row.id,
    ocppId: row.ocpp_id,
    protocol: row.protocol ?? 'ocpp1.6',
    firmware: row.firmware,
    online: row.online,
    siteId: row.site_id,
    method: row.method,
    unitBoxBudgets: row.unit_box_budgets,
    circuit,
    profileIdBase: loadManagementProfileId(row.max_external_id),
    evses,
  };
}

type StationIdleState = 'idle' | 'session' | 'busy' | 'offline' | 'missing';

/**
 * Idle: no active session and every connector of an
 * in-service EVSE reports Available.
 */
export async function stationIdleState(
  sql: postgres.Sql,
  stationId: string,
): Promise<StationIdleState> {
  const [row] = await sql<{ online: boolean; active: boolean; busy: boolean }[]>`
    SELECT cs.is_online AS online,
      EXISTS (SELECT 1 FROM charging_sessions s
        WHERE s.station_id = cs.id AND s.status = 'active') AS active,
      EXISTS (SELECT 1 FROM evses e JOIN connectors con ON con.evse_id = e.id
        WHERE e.station_id = cs.id AND e.evse_id > 0
          AND e.retired_at IS NULL AND con.retired_at IS NULL
          AND con.status IS DISTINCT FROM 'available') AS busy
    FROM charging_stations cs WHERE cs.id = ${stationId}`;
  if (row == null) return 'missing';
  if (row.active) return 'session';
  if (row.busy) return 'busy';
  return row.online ? 'idle' : 'offline';
}

/**
 * A Local Controller sets the limits of a member of its zone (plan I4), and the
 * controller's own station limit is the zone budget: no test profiles. Asked at the
 * start, at the confirmation and before each send: a zone can take the station meanwhile.
 */
export async function isInControllerZone(sql: postgres.Sql, stationId: string): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM charging_stations cs
    JOIN panels p ON p.local_controller_id = COALESCE(cs.local_controller_id, cs.id)
    WHERE cs.id = ${stationId}
      AND (cs.local_controller_id IS NOT NULL OR cs.kind = 'local_controller') LIMIT 1`;
  return rows.length > 0;
}

/** The station is online and idle, else the run stops (C1, C4). */
async function assertIdle(run: Pick<StepRun, 'deps' | 'station'>): Promise<void> {
  const state = await stationIdleState(run.deps.sql, run.station.id);
  if (state === 'session' || state === 'missing') throw new LimitCheckAborted('session_started');
  if (state === 'busy') throw new LimitCheckAborted('station_not_idle');
  if (state === 'offline') throw new LimitCheckAborted('station_offline');
}

/** The test profile id of a shape on one EVSE (0: the station); a station without one never starts a check. */
function testProfileId(station: CheckStation, shape: LimitCheckShape, evseId: number): number {
  const id = limitCheckProfileId(station.profileIdBase, shape, evseId);
  if (id == null) throw new Error(`No safe test profile id for EVSE ${String(evseId)}`);
  return id;
}

/** True when every shape has a safe test profile id on every EVSE and the station. */
export function hasTestProfileIds(station: CheckStation): boolean {
  return LIMIT_CHECK_SHAPES.every((shape) =>
    [0, ...station.evses.map((e) => e.evseId)].every(
      (evseId) =>
        evseId <= LIMIT_CHECK_MAX_EVSE &&
        limitCheckProfileId(station.profileIdBase, shape, evseId) != null,
    ),
  );
}

/** The shape a test profile id of this station belongs to, or null for any other id. */
function shapeOfTestProfileId(station: CheckStation, profileId: number): LimitCheckShape | null {
  const offset = profileId - station.profileIdBase - LIMIT_CHECK_PROFILE_ID_OFFSET;
  if (!Number.isSafeInteger(offset) || offset < 0) return null;
  return LIMIT_CHECK_SHAPES[Math.floor(offset / LIMIT_CHECK_SHAPE_ID_STRIDE)] ?? null;
}

function stepOf(run: StepRun, id: LimitCheckStep['id']): LimitCheckStep {
  const step = run.steps.find((s) => s.id === id);
  if (step == null) throw new Error(`Unknown limit check step ${id}`);
  return step;
}

function startStep(run: StepRun, id: LimitCheckStep['id']): LimitCheckStep {
  const step = stepOf(run, id);
  step.state = 'running';
  step.startedAt = run.deps.now().toISOString();
  return step;
}

function endStep(
  run: StepRun,
  step: LimitCheckStep,
  state: LimitCheckStep['state'],
  code: string,
  params: Record<string, string | number> = {},
): void {
  step.state = state;
  step.summary = { code, params };
  step.finishedAt = run.deps.now().toISOString();
}

async function command(
  run: StepRun,
  action: string,
  payload: Record<string, unknown>,
  version?: string,
): Promise<CommandResult> {
  if (run.deps.signal?.aborted === true) throw new LimitCheckAborted('interrupted');
  const { cancelled } = await run.renew();
  // The one gate of every test limit: a cancel stored before this point stops it. A clear is
  // sent by `clearTestProfile`, never held back.
  if (cancelled && action === 'SetChargingProfile') throw new LimitCheckCancelled();
  const result = await run.deps.send(run.station.ocppId, action, payload, version, {
    timeoutMs: OCPP_COMMAND_RESPONSE_TIMEOUT_MS,
    noQueue: true,
  });
  if (result.offline === true) throw new LimitCheckAborted('station_offline');
  return result;
}

function replyOf(result: CommandResult): Record<string, unknown> | null {
  if (result.response != null) return result.response;
  return result.error != null ? { error: result.error, timedOut: result.timedOut === true } : null;
}

function reasonCodeOf(result: CommandResult): string | null {
  const info = result.response?.['statusInfo'] as { reasonCode?: unknown } | undefined;
  return typeof info?.reasonCode === 'string' ? info.reasonCode : null;
}

export async function runSettingsStep(run: StepRun): Promise<void> {
  const step = startStep(run, 'settings');
  const result = is16(run.station)
    ? await command(run, 'GetConfiguration', { key: CONFIG_KEYS_16 }, 'ocpp1.6')
    : await command(run, 'GetVariables', {
        getVariableData: SMART_CHARGING_VARIABLES_2X.map((name) => ({
          component: { name: 'SmartChargingCtrlr' },
          variable: { name },
        })),
      });
  step.data = { reply: replyOf(result) };
  if (result.error != null) endStep(run, step, 'warning', 'settings_unavailable');
  else endStep(run, step, 'passed', 'settings_read');
}

async function readReportedProfiles(run: StepRun): Promise<KnownProfile[] | null> {
  const requestId = 1 + Math.floor(Math.random() * 2_000_000_000);
  const result = await command(run, 'GetChargingProfiles', { requestId, chargingProfile: {} });
  const status = result.response?.['status'];
  if (status === 'NoProfiles') return [];
  if (status !== 'Accepted') return null;
  const deadline = run.deps.now().getTime() + REPORT_WAIT_MS;
  for (;;) {
    const rows = await run.deps.sql<
      { evse_id: number | null; tbc: boolean; profile_data: unknown }[]
    >`
      SELECT evse_id, tbc, profile_data FROM charging_profiles
      WHERE station_id = ${run.station.id} AND source = 'station_reported'
        AND request_id = ${requestId}`;
    if (rows.some((r) => !r.tbc)) {
      return rows.flatMap((r) =>
        (Array.isArray(r.profile_data) ? (r.profile_data as Record<string, unknown>[]) : []).map(
          (p) => knownProfileOf(p, r.evse_id, 'station_reported'),
        ),
      );
    }
    if (run.deps.now().getTime() >= deadline) return null;
    await run.deps.wait(REPORT_POLL_MS);
  }
}

async function readCsmsSetProfiles(
  run: Pick<StepRun, 'deps' | 'station'>,
): Promise<KnownProfile[]> {
  const rows = await run.deps.sql<{ evse_id: number | null; profile_data: unknown }[]>`
    SELECT evse_id, profile_data FROM charging_profiles
    WHERE station_id = ${run.station.id} AND source = 'csms_set'`;
  return rows
    .filter((r) => r.profile_data != null && typeof r.profile_data === 'object')
    .map((r) => knownProfileOf(r.profile_data as Record<string, unknown>, r.evse_id, 'csms_set'));
}

/** The ids of this station's own test profiles not confirmed cleared yet, in every check run. */
async function ownPendingIds(run: StepRun): Promise<Set<number>> {
  const rows = await run.deps.sql<{ pending_clears: PendingClear[] }[]>`
    SELECT pending_clears FROM station_limit_checks WHERE station_id = ${run.station.id}`;
  const ids = new Set(run.pendingClears.map((c) => c.profileId));
  for (const row of rows) for (const c of row.pending_clears) ids.add(c.profileId);
  return ids;
}

/** What the station holds now: 2.x its report (the csms_set copies when unreadable), 1.6 the copies. */
async function currentProfiles(
  run: StepRun,
): Promise<{ known: KnownProfile[]; readable: boolean }> {
  const copies = await readCsmsSetProfiles(run);
  if (is16(run.station)) return { known: copies, readable: true };
  const reported = await readReportedProfiles(run);
  return reported == null
    ? { known: copies, readable: false }
    : { known: reported, readable: true };
}

/**
 * The one decision of C2, made from fresh data immediately before every
 * SetChargingProfile: a known profile with a test id or in a test slot
 * (purpose, stack level, EVSE; EVSE 0 on every EVSE) is a conflict, except a
 * test profile of this station still waiting for its clear.
 */
export async function slotConflictsNow(
  run: StepRun,
  shape: LimitCheckShape,
  targets: ReadonlyArray<{ evseId: number; profileId: number }>,
): Promise<LimitCheckConflict[]> {
  const exempt = await ownPendingIds(run);
  const { known } = await currentProfiles(run);
  const others = known.filter((p) => p.id == null || !exempt.has(p.id));
  const outside = stepOf(run, 'profiles').conflicts.filter((c) =>
    targets.some((t) => t.evseId === 0 || t.evseId === c.evseId),
  );
  return [
    ...outside,
    ...otherShapeHeld(run.station, shape, exempt),
    ...slotConflicts(shape, targets, others),
  ];
}

/** Test profiles of another shape still waiting for their clear: one shape is held at a time. */
function otherShapeHeld(
  station: CheckStation,
  shape: LimitCheckShape,
  pendingIds: ReadonlySet<number>,
): LimitCheckConflict[] {
  return [...pendingIds]
    .filter((id) => shapeOfTestProfileId(station, id) !== shape)
    .map((id) => ({
      evseId:
        (id - station.profileIdBase - LIMIT_CHECK_PROFILE_ID_OFFSET) % LIMIT_CHECK_SHAPE_ID_STRIDE,
      profileId: id,
      purpose: null,
      stackLevel: null,
      source: 'pending_clear' as const,
    }));
}

export async function runProfilesStep(run: StepRun): Promise<void> {
  const step = startStep(run, 'profiles');
  const exempt = await ownPendingIds(run);
  const { known, readable } = await currentProfiles(run);
  run.known = known.filter((p) => p.id == null || !exempt.has(p.id));
  if (!is16(run.station)) {
    step.data = { knownCount: run.known.length };
    if (!readable) {
      step.unchecked = run.station.evses.map((e) => e.evseId);
      endStep(run, step, 'warning', 'profiles_unreadable');
      return;
    }
    endStep(run, step, 'passed', 'profiles_known', { count: run.known.length });
    return;
  }
  // The 1.6 composite gate: a profile set outside EVtivity shows as a lower limit.
  for (const evse of run.station.evses) {
    if (evse.rating == null) continue;
    const result = await command(run, 'GetCompositeSchedule', {
      evseId: evse.evseId,
      duration: GATE_DURATION_S,
      chargingRateUnit: evse.rating.unit,
    });
    const gate = compositeGate({
      reply: result.response ?? null,
      known: run.known,
      connectorId: evse.evseId,
      rating: evse.rating.limit,
      unit: evse.rating.unit,
      voltageV: run.station.circuit?.voltageV ?? 230,
      phases: run.station.circuit?.phases ?? 3,
      now: run.deps.now(),
      durationS: GATE_DURATION_S,
    });
    if (gate.kind === 'differs') {
      step.conflicts.push({
        evseId: evse.evseId,
        profileId: null,
        purpose: null,
        stackLevel: null,
        source: 'composite',
        limit: gate.limit,
      });
    } else if (gate.kind === 'unchecked') {
      step.unchecked.push(evse.evseId);
    }
  }
  step.data = { knownCount: run.known.length, blindSpots: true };
  if (step.conflicts.length > 0) {
    endStep(run, step, 'conflict', 'profiles_outside', { count: step.conflicts.length });
  } else if (step.unchecked.length > 0) {
    endStep(run, step, 'warning', 'profiles_unchecked', { count: step.unchecked.length });
  } else {
    endStep(run, step, 'passed', 'profiles_known', { count: run.known.length });
  }
}

interface Target {
  evseId: number;
  unit: LimitCheckUnit;
  limit: number;
  profileId: number;
}

/** Where a shape sends its test profiles: one on EVSE 0 for the station limit, else one per EVSE. */
function shapeTargets(run: StepRun, shape: LimitCheckShape): Target[] | null {
  const rated: Array<{ evseId: number; unit: LimitCheckUnit; limit: number }> = [];
  for (const e of run.station.evses) {
    if (e.rating == null) return null;
    rated.push({ evseId: e.evseId, unit: e.rating.unit, limit: e.rating.limit });
  }
  if (rated.length === 0) return null;
  if (shape !== 'station_limit') {
    return rated.map((e) => ({ ...e, profileId: testProfileId(run.station, shape, e.evseId) }));
  }
  const allAmps = rated.every((e) => e.unit === 'A');
  const voltageV = run.station.circuit?.voltageV ?? 230;
  const limit = rated.reduce(
    (sum, e) => sum + (allAmps || e.unit === 'W' ? e.limit : e.limit * voltageV * 3),
    0,
  );
  return [
    {
      evseId: 0,
      unit: allAmps ? 'A' : 'W',
      limit: Math.round(limit * 10) / 10,
      profileId: testProfileId(run.station, shape, 0),
    },
  ];
}

function evseResult(target: Target): LimitCheckEvseResult {
  return {
    evseId: target.evseId,
    limit: target.limit,
    unit: target.unit,
    profileId: target.profileId,
    request: null,
    reply: null,
    reasonCode: null,
    composite: null,
    clear: null,
    outcome: 'pending',
    problem: null,
  };
}

/** Records the test profile as pending, then sends it (eager: a crash leaves the clear known). */
async function sendTestProfile(
  run: StepRun,
  shape: LimitCheckShape,
  target: Target,
  limit: number,
  result: LimitCheckEvseResult,
): Promise<boolean> {
  await assertIdle(run);
  const conflicts = await slotConflictsNow(run, shape, [target]);
  if (conflicts.length > 0) throw new LimitCheckSlotTaken(conflicts);
  if (await isInControllerZone(run.deps.sql, run.station.id)) {
    throw new LimitCheckAborted('controller_zone');
  }
  const held = run.pendingClears.some((c) => c.profileId === target.profileId);
  if (!held) run.pendingClears.push({ evseId: target.evseId, profileId: target.profileId });
  await run.persist();
  const request = buildTestProfileRequest({
    shape,
    evseId: target.evseId,
    profileId: target.profileId,
    unit: target.unit,
    limit,
    now: run.deps.now(),
  });
  result.request = request;
  const [clock] = await run.deps.sql<{ at: Date | string }[]>`SELECT now() AS at`;
  let reply: CommandResult;
  try {
    reply = await command(run, 'SetChargingProfile', request);
  } catch (err) {
    // Never sent, so there is nothing to take back.
    const isUnsent =
      err instanceof LimitCheckCancelled ||
      (err instanceof LimitCheckAborted && err.reason === 'interrupted');
    if (isUnsent && !held) run.pendingClears.pop();
    throw err;
  }
  // Still ours after the answer: whoever takes the run over later clears a limit that is in
  // place. Lost meanwhile, the clear of the other process may have passed the limit.
  try {
    await run.renew();
  } catch (err) {
    if (err instanceof LimitCheckLost) {
      run.lostSends.push({ evseId: target.evseId, profileId: target.profileId });
    }
    throw err;
  }
  await assertIdle(run);
  result.reply = replyOf(reply);
  result.reasonCode = reasonCodeOf(reply);
  if (reply.response?.['status'] === 'Accepted') {
    await waitForStoredCopy(run, target.profileId, clock?.at ?? null);
    return true;
  }
  result.problem =
    reply.error != null ? (reply.timedOut === true ? 'no_answer' : 'error') : 'rejected';
  return false;
}

async function readComposite(
  run: StepRun,
  target: Target,
  result: LimitCheckEvseResult,
): Promise<ReturnType<typeof compositeReading>> {
  const reply = await command(run, 'GetCompositeSchedule', {
    evseId: target.evseId,
    duration: COMPOSITE_DURATION_S,
    chargingRateUnit: target.unit,
  });
  const reading = compositeReading(reply.response ?? null);
  result.composite = {
    reply: replyOf(reply),
    limit: reading.kind === 'limit' ? reading.limit : null,
  };
  await assertIdle(run);
  return reading;
}

/** Clears one test profile by its id; only Accepted or Unknown drop the pending clear. */
export async function clearTestProfile(
  run: Pick<StepRun, 'deps' | 'station' | 'pendingClears' | 'persist' | 'renew'>,
  clear: PendingClear,
  result?: LimitCheckEvseResult,
): Promise<boolean> {
  await run.renew();
  const reply = await run.deps.send(
    run.station.ocppId,
    'ClearChargingProfile',
    { chargingProfileId: clear.profileId },
    undefined,
    { timeoutMs: OCPP_COMMAND_RESPONSE_TIMEOUT_MS, noQueue: true },
  );
  if (result != null) result.clear = { reply: replyOf(reply) };
  const status = reply.response?.['status'];
  if (status !== 'Accepted' && status !== 'Unknown') return false;
  if (status === 'Accepted') await waitForClearedCopy(run, clear.profileId);
  const index = run.pendingClears.findIndex((c) => c.profileId === clear.profileId);
  if (index >= 0) run.pendingClears.splice(index, 1);
  await run.persist();
  return true;
}

/**
 * The stored copy of an accepted test profile is written by its own projection;
 * the clear waits for it, so the clear's delete never runs before that insert.
 */
async function waitForStoredCopy(
  run: Pick<StepRun, 'deps' | 'station'>,
  profileId: number,
  sentAfter: Date | string | null,
): Promise<void> {
  if (sentAfter == null) return;
  const deadline = run.deps.now().getTime() + CLEARED_COPY_WAIT_MS;
  for (;;) {
    const [row] = await run.deps.sql<{ found: number }[]>`
      SELECT 1 AS found FROM charging_profiles
      WHERE station_id = ${run.station.id} AND source = 'csms_set'
        AND COALESCE(profile_data ->> 'id', profile_data ->> 'chargingProfileId') = ${String(profileId)}
        AND sent_at >= ${sentAfter}
      LIMIT 1`;
    if (row != null || run.deps.now().getTime() >= deadline) return;
    await run.deps.wait(REPORT_POLL_MS);
  }
}

/**
 * The stored copy of a cleared test profile goes when the clear's projection
 * runs; the next send's check reads the copies, so it waits for that.
 */
async function waitForClearedCopy(
  run: Pick<StepRun, 'deps' | 'station'>,
  profileId: number,
): Promise<void> {
  const deadline = run.deps.now().getTime() + CLEARED_COPY_WAIT_MS;
  for (;;) {
    const [row] = await run.deps.sql<{ found: number }[]>`
      SELECT 1 AS found FROM charging_profiles
      WHERE station_id = ${run.station.id} AND source = 'csms_set'
        AND COALESCE(profile_data ->> 'id', profile_data ->> 'chargingProfileId') = ${String(profileId)}
      LIMIT 1`;
    if (row == null || run.deps.now().getTime() >= deadline) return;
    await run.deps.wait(REPORT_POLL_MS);
  }
}

/**
 * C2 before a step sends: every target's slot must be free. A slot held by a
 * profile of the shape's own purpose and stack level (the live load management
 * limits) comes back as 'held' instead of a conflict: the shape step then
 * proves the station applies the held default by reading the composite, the
 * update and pause steps skip it.
 */
async function precheck(
  run: StepRun,
  step: LimitCheckStep,
  shape: LimitCheckShape,
  targets: Target[],
): Promise<'free' | 'held' | 'blocked'> {
  step.conflicts = await slotConflictsNow(run, shape, targets);
  if (step.conflicts.length === 0) return 'free';
  if (step.conflicts.every((c) => isShapeSlotHold(run, c, shape))) return 'held';
  endStep(run, step, 'conflict', 'conflict', { count: step.conflicts.length });
  return 'blocked';
}

/**
 * A known profile with one of the live load management default ids holds the
 * slot: the defaults load management sent. Any other profile stays a conflict.
 */
function isShapeSlotHold(run: StepRun, c: LimitCheckConflict, shape: LimitCheckShape): boolean {
  return (
    c.source === 'known_profile' &&
    c.purpose === shapePurpose(shape) &&
    c.stackLevel === shapeStackLevel(shape) &&
    c.profileId != null &&
    c.profileId > run.station.profileIdBase &&
    c.profileId < run.station.profileIdBase + LIMIT_CHECK_PROFILE_ID_OFFSET
  );
}

/** The limit a stored default profile holds, with its unit, else null. */
function heldProfileLimit(p: KnownProfile): { limit: number; unit: LimitCheckUnit } | null {
  const schedule = (
    p.profile['chargingSchedule'] as Array<Record<string, unknown>> | undefined
  )?.[0];
  const unit = schedule?.['chargingRateUnit'];
  const period = (
    schedule?.['chargingSchedulePeriod'] as Array<{ limit?: unknown }> | undefined
  )?.[0];
  const limit = period?.limit;
  if ((unit !== 'A' && unit !== 'W') || typeof limit !== 'number' || limit < 0) return null;
  return { limit, unit };
}

/**
 * A shape whose slot the live load management defaults hold: C2 blocks every
 * send, so the step reads the composite and passes when the station applies
 * the held default. Nothing is sent or cleared.
 */
async function runReadBackPass(
  run: StepRun,
  step: LimitCheckStep,
  shape: LimitCheckShape,
  targets: Target[],
): Promise<void> {
  const pairs = targets.map((target) => ({ target, result: evseResult(target) }));
  step.evses = pairs.map((p) => p.result);
  const exempt = await ownPendingIds(run);
  const { known } = await currentProfiles(run);
  const others = known.filter((p) => p.id == null || !exempt.has(p.id));
  for (const { target, result } of pairs) {
    const held = others
      .filter(
        (p) =>
          p.purpose === shapePurpose(shape) &&
          p.stackLevel === shapeStackLevel(shape) &&
          p.evseId === target.evseId,
      )
      .map(heldProfileLimit)
      .find((l) => l != null);
    if (held == null || held.unit !== target.unit) {
      result.outcome = 'failed';
      result.problem = 'composite_unavailable';
      continue;
    }
    const reading = await readComposite(run, target, result);
    if (compositeHolds(reading, target.unit, held.limit)) {
      result.outcome = 'passed';
    } else {
      result.outcome = 'failed';
      result.problem =
        reading.kind === 'unavailable' ? 'composite_unavailable' : 'composite_mismatch';
    }
  }
  const failed = step.evses.filter((e) => e.outcome !== 'passed');
  const first = failed[0];
  if (first == null) {
    endStep(run, step, 'passed', 'existing_default_applied', { count: step.evses.length });
  } else {
    endStep(run, step, 'failed', first.problem ?? 'rejected', {
      failed: failed.length,
      count: step.evses.length,
      evseId: first.evseId,
    });
  }
}

function slotTaken(run: StepRun, step: LimitCheckStep, err: unknown): boolean {
  if (!(err instanceof LimitCheckSlotTaken)) return false;
  step.conflicts = err.conflicts;
  return true;
}

/** A shape step: send every target, read every composite, clear every test profile. */
export async function runShapeStep(run: StepRun, shape: LimitCheckShape): Promise<void> {
  const step = startStep(run, shape);
  step.shape = shape;
  const targets = shapeTargets(run, shape);
  if (targets == null) {
    endStep(run, step, 'failed', 'unrated');
    return;
  }
  const gate = await precheck(run, step, shape, targets);
  if (gate === 'blocked') return;
  if (gate === 'held') {
    await runReadBackPass(run, step, shape, targets);
    return;
  }
  const pairs = targets.map((target) => ({ target, result: evseResult(target), accepted: false }));
  step.evses = pairs.map((p) => p.result);
  let taken = false;
  try {
    for (const pair of pairs) {
      pair.accepted = await sendTestProfile(
        run,
        shape,
        pair.target,
        pair.target.limit,
        pair.result,
      );
    }
    for (const { target, result, accepted } of pairs) {
      if (!accepted) {
        result.outcome = 'failed';
        continue;
      }
      const reading = await readComposite(run, target, result);
      if (compositeHolds(reading, target.unit, target.limit)) {
        result.outcome = 'passed';
      } else {
        result.outcome = 'failed';
        result.problem =
          reading.kind === 'unavailable' ? 'composite_unavailable' : 'composite_mismatch';
      }
    }
  } catch (err) {
    if (!slotTaken(run, step, err)) throw err;
    taken = true;
  } finally {
    await clearTargets(run, targets, step.evses);
  }
  if (taken) {
    endStep(run, step, 'conflict', 'conflict', { count: step.conflicts.length });
    return;
  }
  const failed = step.evses.filter((e) => e.outcome !== 'passed');
  const first = failed[0];
  if (first == null) {
    endStep(run, step, 'passed', 'accepted_all', { count: step.evses.length });
  } else {
    endStep(run, step, 'failed', first.problem ?? 'rejected', {
      failed: failed.length,
      count: step.evses.length,
      evseId: first.evseId,
    });
  }
}

async function clearTargets(
  run: StepRun,
  targets: Target[],
  results: LimitCheckEvseResult[],
): Promise<void> {
  for (const [i, target] of targets.entries()) {
    const pending = run.pendingClears.find((c) => c.profileId === target.profileId);
    if (pending == null) continue;
    try {
      await clearTestProfile(run, pending, results[i]);
    } catch (err) {
      run.deps.log.warn(
        { err, stationId: run.station.ocppId, profileId: target.profileId },
        'Charging Limit Check clear failed; kept for the cleanup',
      );
    }
  }
  await assertIdle(run);
}

/** D5 step 5: the same profile id with another limit must replace the first. */
export async function runUpdateInPlaceStep(run: StepRun, shape: LimitCheckShape): Promise<void> {
  const step = startStep(run, shapeStepIds(shape).update);
  step.shape = shape;
  const targets = shapeTargets(run, shape) ?? [];
  const gate = await precheck(run, step, shape, targets);
  if (gate === 'blocked') return;
  if (gate === 'held') {
    endStep(run, step, 'skipped', 'skipped_lm_holds_slot');
    return;
  }
  const pairs = targets.map((target) => ({ target, result: evseResult(target) }));
  step.evses = pairs.map((p) => p.result);
  let taken = false;
  try {
    for (const { target, result } of pairs) {
      const lower = updateInPlaceLimit(target.unit, target.limit);
      const first = await sendTestProfile(run, shape, target, target.limit, result);
      const second = first && (await sendTestProfile(run, shape, target, lower, result));
      result.limit = lower;
      if (!second) {
        result.outcome = 'failed';
        continue;
      }
      const reading = await readComposite(run, target, result);
      if (compositeEquals(reading, target.unit, lower)) {
        result.outcome = 'passed';
      } else {
        result.outcome = 'failed';
        result.problem = reading.kind === 'unavailable' ? 'composite_unavailable' : 'not_replaced';
      }
    }
    if (!is16(run.station) && shape !== 'station_limit') {
      const reported = await readReportedProfiles(run);
      const own = await ownPendingIds(run);
      for (const t of targets) own.add(t.profileId);
      step.conflicts = (reported ?? [])
        .filter(
          (p) =>
            p.purpose === 'TxDefaultProfile' &&
            p.stackLevel === (shape === 'connector_default_l0' ? 0 : 1) &&
            (p.id == null || !own.has(p.id)),
        )
        .map((p) => ({
          evseId: p.evseId,
          profileId: p.id,
          purpose: p.purpose,
          stackLevel: p.stackLevel,
          source: 'known_profile' as const,
        }));
    }
  } catch (err) {
    if (!slotTaken(run, step, err)) throw err;
    taken = true;
  } finally {
    await clearTargets(run, targets, step.evses);
  }
  if (taken) {
    endStep(run, step, 'conflict', 'conflict', { count: step.conflicts.length });
    return;
  }
  const failed = step.evses.filter((e) => e.outcome !== 'passed');
  const firstFailed = failed[0];
  if (firstFailed != null || step.evses.length === 0) {
    endStep(run, step, 'failed', firstFailed?.problem ?? 'unrated', {
      failed: failed.length,
      count: step.evses.length,
      evseId: firstFailed?.evseId ?? 0,
    });
  } else if (step.conflicts.length > 0) {
    endStep(run, step, 'warning', 'replaced_with_conflicts', { count: step.conflicts.length });
  } else {
    endStep(run, step, 'passed', 'replaced_all', { count: step.evses.length });
  }
}

/** Where the pause step sends: the station for the station limit, else the first in-service AC EVSE; null without an AC EVSE. */
function pauseTarget(run: StepRun, shape: LimitCheckShape): Target | null {
  const all = shapeTargets(run, shape) ?? [];
  const acEvse = run.station.evses.find((e) => e.ac);
  if (acEvse == null) return null;
  return (shape === 'station_limit' ? all[0] : all.find((t) => t.evseId === acEvse.evseId)) ?? null;
}

/** The test profiles a sending step may send, for the operator's one confirmation (C6). */
export function plannedProfiles(
  run: StepRun,
  id: LimitCheckStep['id'],
): LimitCheckPlannedProfile[] | null {
  const role = stepShapeRole(id);
  if (role == null) return null;
  const targets =
    role.role === 'pause'
      ? [pauseTarget(run, role.shape)].filter((t): t is Target => t != null)
      : (shapeTargets(run, role.shape) ?? []);
  return targets.map((t) => ({
    evseId: t.evseId,
    purpose: shapePurpose(role.shape),
    stackLevel: shapeStackLevel(role.shape),
    kind: shapeProfileKind(role.shape),
    unit: t.unit,
    limits:
      role.role === 'pause'
        ? [0]
        : role.role === 'update'
          ? [t.limit, updateInPlaceLimit(t.unit, t.limit)]
          : [t.limit],
  }));
}

/** D5 step 5a: a 0 A (0 W) limit; refusing it is recorded, not a failure (D6). */
export async function runPauseStep(run: StepRun, shape: LimitCheckShape): Promise<boolean | null> {
  const step = startStep(run, shapeStepIds(shape).pause);
  step.shape = shape;
  const target = pauseTarget(run, shape);
  if (target == null) {
    endStep(run, step, 'skipped', 'skipped_no_ac');
    return null;
  }
  const gate = await precheck(run, step, shape, [target]);
  if (gate === 'blocked') return null;
  if (gate === 'held') {
    endStep(run, step, 'skipped', 'skipped_lm_holds_slot');
    return null;
  }
  const result = evseResult(target);
  result.limit = 0;
  step.evses = [result];
  let paused = false;
  let taken = false;
  try {
    if (await sendTestProfile(run, shape, target, 0, result)) {
      const reading = await readComposite(run, target, result);
      paused = compositeEquals(reading, target.unit, 0);
      if (!paused) result.problem = 'composite_mismatch';
    }
  } catch (err) {
    if (!slotTaken(run, step, err)) throw err;
    taken = true;
  } finally {
    await clearTargets(run, [target], step.evses);
  }
  if (taken) {
    endStep(run, step, 'conflict', 'conflict', { count: step.conflicts.length });
    return null;
  }
  result.outcome = paused ? 'passed' : 'failed';
  endStep(run, step, paused ? 'passed' : 'warning', paused ? 'pause_accepted' : 'pause_refused', {
    evseId: target.evseId,
  });
  return paused;
}
