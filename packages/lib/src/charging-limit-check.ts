// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  conductorFactor,
  isLoadLimitMethod,
  type LoadLimitMethod,
} from '@evtivity/load-rules/load-allocation';
import { computeCompositeSchedule, type StoredProfile } from './composite-schedule.js';

/** The steps of a Charging Limit Check, in the order they run. */
export const LIMIT_CHECK_STEP_IDS = [
  'settings',
  'profiles',
  'station_limit',
  'station_limit_update',
  'station_limit_pause',
  'connector_default_l1',
  'connector_default_l1_update',
  'connector_default_l1_pause',
  'connector_default_l0',
  'connector_default_l0_update',
  'connector_default_l0_pause',
  'follows_change',
] as const;

export type LimitCheckStepId = (typeof LIMIT_CHECK_STEP_IDS)[number];

export const LIMIT_CHECK_SENDING_STEPS: readonly LimitCheckStepId[] = LIMIT_CHECK_STEP_IDS.filter(
  (id) => id !== 'settings' && id !== 'profiles' && id !== 'follows_change',
);

export const LIMIT_CHECK_STATUSES = ['running', 'completed', 'incomplete', 'cancelled'] as const;
export type LimitCheckStatus = (typeof LIMIT_CHECK_STATUSES)[number];

export const LIMIT_CHECK_INCOMPLETE_REASONS = [
  'session_started',
  'station_not_idle',
  'station_offline',
  'abandoned',
  'interrupted',
  'controller_zone',
  'command_failed',
] as const;
export type LimitCheckIncompleteReason = (typeof LIMIT_CHECK_INCOMPLETE_REASONS)[number];

export const LIMIT_CHECK_STEP_STATES = [
  'pending',
  'running',
  'passed',
  'failed',
  'skipped',
  'warning',
  'conflict',
] as const;
export type LimitCheckStepState = (typeof LIMIT_CHECK_STEP_STATES)[number];

/** The profile shapes the check knows; each has its own block of test profile ids. */
export const LIMIT_CHECK_SHAPES = [
  'station_limit',
  'connector_default_l1',
  'connector_default_l0',
] as const;
export type LimitCheckShape = (typeof LIMIT_CHECK_SHAPES)[number];

/**
 * The order the check tries the shapes in: the whole-station limit, then the
 * EVSE Default Limits levels 1 and 0.
 */
export function limitCheckShapeOrder(): LimitCheckShape[] {
  return [...LIMIT_CHECK_SHAPES];
}

/** The steps of a run in the order they run, each shape with its update in place and pause. */
export function limitCheckStepOrder(): LimitCheckStepId[] {
  return [
    'settings',
    'profiles',
    ...limitCheckShapeOrder().flatMap((shape) => {
      const ids = shapeStepIds(shape);
      return [ids.shape, ids.update, ids.pause];
    }),
    'follows_change',
  ];
}

/** What a sending step does for its shape: the acceptance, the update in place, the pause. */
type LimitCheckStepRole = 'shape' | 'update' | 'pause';

/** The three sending steps of one shape. */
export function shapeStepIds(
  shape: LimitCheckShape,
): Readonly<Record<LimitCheckStepRole, LimitCheckStepId>> {
  return {
    shape,
    update: `${shape}_update`,
    pause: `${shape}_pause`,
  };
}

/** The shape and role of a sending step, or null for a read step. */
export function stepShapeRole(
  id: LimitCheckStepId,
): { shape: LimitCheckShape; role: LimitCheckStepRole } | null {
  for (const shape of LIMIT_CHECK_SHAPES) {
    const ids = shapeStepIds(shape);
    if (id === ids.shape) return { shape, role: 'shape' };
    if (id === ids.update) return { shape, role: 'update' };
    if (id === ids.pause) return { shape, role: 'pause' };
  }
  return null;
}

export const SHAPE_METHOD: Readonly<Record<LimitCheckShape, LoadLimitMethod>> = {
  station_limit: 'station_max',
  connector_default_l1: 'evse_defaults_l1',
  connector_default_l0: 'evse_defaults_l0',
};

export type LimitCheckUnit = 'A' | 'W';

export interface LimitCheckEvseResult {
  evseId: number;
  limit: number | null;
  unit: LimitCheckUnit | null;
  profileId: number | null;
  request: Record<string, unknown> | null;
  reply: Record<string, unknown> | null;
  reasonCode: string | null;
  composite: { reply: Record<string, unknown> | null; limit: number | null } | null;
  clear: { reply: Record<string, unknown> | null } | null;
  outcome: 'passed' | 'failed' | 'skipped' | 'pending';
  problem: string | null;
}

export interface LimitCheckConflict {
  evseId: number;
  profileId: number | null;
  purpose: string | null;
  stackLevel: number | null;
  source: 'known_profile' | 'composite' | 'profile_id' | 'pending_clear';
  limit?: number | null;
}

/** A test profile a sending step may send to one EVSE (0: the station), shown in the confirmation. */
export interface LimitCheckPlannedProfile {
  evseId: number;
  purpose: string;
  stackLevel: number;
  kind: 'Absolute' | 'Relative';
  unit: LimitCheckUnit;
  /** The limits sent in order: one, or the rating and then the lower limit (update in place). */
  limits: number[];
}

export interface LimitCheckStep {
  id: LimitCheckStepId;
  kind: 'read' | 'send';
  state: LimitCheckStepState;
  summary: { code: string; params: Record<string, string | number> };
  startedAt: string | null;
  finishedAt: string | null;
  shape: LimitCheckShape | null;
  evses: LimitCheckEvseResult[];
  conflicts: LimitCheckConflict[];
  unchecked: number[];
  data: Record<string, unknown> | null;
  /** Sending steps: the profiles the step may send, set when the run waits for the confirmation. */
  planned?: LimitCheckPlannedProfile[] | null;
}

/**
 * True while a running check waits for the operator's one confirmation (C6):
 * the read steps are done and no sending step has started.
 */
export function limitCheckAwaitingConfirmation(check: {
  status: string;
  steps: readonly LimitCheckStep[];
}): boolean {
  if (check.status !== 'running') return false;
  const reads = check.steps.filter((s) => s.id === 'settings' || s.id === 'profiles');
  const sends = check.steps.filter((s) => s.kind === 'send');
  return (
    reads.length > 0 &&
    reads.every((s) => s.finishedAt != null) &&
    sends.some((s) => s.planned != null) &&
    sends.every((s) => s.startedAt == null && s.state === 'pending')
  );
}

export interface KnownProfile {
  id: number | null;
  evseId: number;
  purpose: string;
  stackLevel: number;
  source: string;
  profile: Record<string, unknown>;
}

export interface PendingClear {
  evseId: number;
  profileId: number;
}

export interface LimitCheckFailure {
  stepId: LimitCheckStepId;
  evseId: number | null;
  problem: string;
}

/**
 * The result of a run: the first shape that passed (accepted and updated in
 * place) and its method, null when none did; the failures of every shape tried.
 */
export interface LimitCheckResult {
  shape: LimitCheckShape | null;
  method: LoadLimitMethod | null;
  pauseAccepted: boolean | null;
  provenUnits: LimitCheckUnit[];
  failures: LimitCheckFailure[];
  blindSpots: boolean;
}

/** Test profile ids sit this far above the station's load management profile id. */
export const LIMIT_CHECK_PROFILE_ID_OFFSET = 1000;
/** Each shape has its own block of test profile ids, this far apart. */
export const LIMIT_CHECK_SHAPE_ID_STRIDE = 1000;
/** EVSE numbers a test profile id can carry (0 for the station). */
export const LIMIT_CHECK_MAX_EVSE = 999;
/** The lowest test profile id: the load management id of a station without MaxExternalConstraintsId plus the offset. */
export const LIMIT_CHECK_PROFILE_ID_MIN = 1_000_000_000 + LIMIT_CHECK_PROFILE_ID_OFFSET;
/** The highest test profile id: one below the TxProfile ids of transactions (2^30 and up). */
export const LIMIT_CHECK_PROFILE_ID_MAX = 0x3fffffff;

/**
 * The id of the check's test profile of one shape on one EVSE (0 for the
 * station): above the load management ids of the station (its profile id, the
 * credit id and one default per EVSE), below the TxProfile ids of transactions,
 * each shape in its own block. Null when no such id exists (a
 * MaxExternalConstraintsId near the int32 maximum).
 */
export function limitCheckProfileId(
  loadManagementProfileId: number,
  shape: LimitCheckShape,
  evseId: number,
): number | null {
  if (
    !Number.isSafeInteger(loadManagementProfileId) ||
    evseId < 0 ||
    evseId > LIMIT_CHECK_MAX_EVSE
  ) {
    return null;
  }
  const id =
    loadManagementProfileId +
    LIMIT_CHECK_PROFILE_ID_OFFSET +
    LIMIT_CHECK_SHAPES.indexOf(shape) * LIMIT_CHECK_SHAPE_ID_STRIDE +
    evseId;
  return id >= LIMIT_CHECK_PROFILE_ID_MIN && id <= LIMIT_CHECK_PROFILE_ID_MAX ? id : null;
}

/** True for an id the Charging Limit Check reserves for its test profiles on any station. */
export function isLimitCheckProfileId(profileId: number): boolean {
  return profileId >= LIMIT_CHECK_PROFILE_ID_MIN && profileId <= LIMIT_CHECK_PROFILE_ID_MAX;
}

/** Tolerance when a composite limit is compared with the limit sent. */
function limitTolerance(unit: LimitCheckUnit): number {
  return unit === 'A' ? 0.1 : 1;
}

interface EvseRating {
  ac: boolean;
  maxCurrentA: number | null;
  maxPowerKw: number | null;
  circuit: { voltageV: number; phases: number } | null;
}

/**
 * The test limit of an EVSE: its own rating. AC in A per phase when the current
 * is known (the connector rating, else the power on the circuit's supply), else
 * null, never W (decision 2026-11-27); DC always in W. Null when nothing rates the EVSE: the
 * check then sends nothing and asks for the rating.
 */
export function evseTestLimit(rating: EvseRating): { unit: LimitCheckUnit; limit: number } | null {
  if (rating.ac && rating.maxCurrentA != null && rating.maxCurrentA > 0) {
    return { unit: 'A', limit: Math.floor(rating.maxCurrentA * 10) / 10 };
  }
  if (rating.ac) {
    if (rating.maxPowerKw == null || rating.maxPowerKw <= 0 || rating.circuit == null) return null;
    const amps =
      (rating.maxPowerKw * 1000) /
      (rating.circuit.voltageV * conductorFactor(rating.circuit.phases));
    return { unit: 'A', limit: Math.floor(amps * 10) / 10 };
  }
  if (rating.maxPowerKw != null && rating.maxPowerKw > 0) {
    return { unit: 'W', limit: Math.floor(rating.maxPowerKw * 1000) };
  }
  return null;
}

/** The lower limit the update in place step sends: half the rating, at least 6 A for A. */
export function updateInPlaceLimit(unit: LimitCheckUnit, rating: number): number {
  if (unit === 'A') return Math.max(6, Math.floor((rating / 2) * 10) / 10);
  return Math.max(1, Math.floor(rating / 2));
}

export function shapePurpose(shape: LimitCheckShape): string {
  return shape === 'station_limit' ? 'ChargingStationMaxProfile' : 'TxDefaultProfile';
}

export function shapeStackLevel(shape: LimitCheckShape): number {
  return shape === 'connector_default_l0' ? 0 : 1;
}

export function shapeProfileKind(shape: LimitCheckShape): 'Absolute' | 'Relative' {
  return shape === 'connector_default_l0' ? 'Relative' : 'Absolute';
}

/** The OCPP 2.1 SetChargingProfile payload of a test profile (translated for 1.6 by the server). */
export function buildTestProfileRequest(input: {
  shape: LimitCheckShape;
  evseId: number;
  profileId: number;
  unit: LimitCheckUnit;
  limit: number;
  now: Date;
}): Record<string, unknown> {
  const kind = shapeProfileKind(input.shape);
  const schedule: Record<string, unknown> = {
    id: input.profileId,
    chargingRateUnit: input.unit,
    chargingSchedulePeriod: [{ startPeriod: 0, limit: input.limit }],
  };
  if (kind === 'Absolute')
    schedule['startSchedule'] = new Date(input.now.getTime() - 60_000).toISOString();
  return {
    evseId: input.evseId,
    chargingProfile: {
      id: input.profileId,
      stackLevel: shapeStackLevel(input.shape),
      chargingProfilePurpose: shapePurpose(input.shape),
      chargingProfileKind: kind,
      chargingSchedule: [schedule],
    },
  };
}

function normalizedPurpose(purpose: unknown): string {
  if (purpose === 'ChargePointMaxProfile') return 'ChargingStationMaxProfile';
  return typeof purpose === 'string' ? purpose : '';
}

/** A stored profile (2.1 or native 1.6 form) as a known profile of one EVSE. */
export function knownProfileOf(
  raw: Record<string, unknown>,
  evseId: number | null,
  source: string,
): KnownProfile {
  const id = raw['id'] ?? raw['chargingProfileId'];
  return {
    id: typeof id === 'number' && Number.isInteger(id) ? id : null,
    evseId: evseId ?? 0,
    purpose: normalizedPurpose(raw['chargingProfilePurpose']),
    stackLevel: typeof raw['stackLevel'] === 'number' ? raw['stackLevel'] : 0,
    source,
    profile: raw,
  };
}

/**
 * The known profiles a step would replace or collide with:
 * a known profile with one of the test ids, or one in the same slot
 * (purpose, stack level, EVSE; a profile on EVSE 0 counts on every EVSE).
 */
export function slotConflicts(
  shape: LimitCheckShape,
  targets: ReadonlyArray<{ evseId: number; profileId: number }>,
  known: readonly KnownProfile[],
): LimitCheckConflict[] {
  const purpose = shapePurpose(shape);
  const stackLevel = shapeStackLevel(shape);
  const conflicts: LimitCheckConflict[] = [];
  for (const target of targets) {
    for (const profile of known) {
      const sameId = profile.id != null && profile.id === target.profileId;
      const sameEvse =
        profile.evseId === target.evseId || profile.evseId === 0 || target.evseId === 0;
      const sameSlot = sameEvse && profile.purpose === purpose && profile.stackLevel === stackLevel;
      if (!sameId && !sameSlot) continue;
      conflicts.push({
        evseId: target.evseId,
        profileId: profile.id,
        purpose: profile.purpose,
        stackLevel: profile.stackLevel,
        source: sameId ? 'profile_id' : 'known_profile',
      });
    }
  }
  return conflicts;
}

type CompositeReading =
  | { kind: 'limit'; limit: number }
  | { kind: 'none' }
  | { kind: 'unavailable'; reason: string };

/** The limit now of a GetCompositeSchedule answer (2.1 form, as the server returns it for 1.6 too). */
export function compositeReading(
  reply: Record<string, unknown> | null | undefined,
): CompositeReading {
  if (reply == null) return { kind: 'unavailable', reason: 'no_answer' };
  if (reply['status'] !== 'Accepted') {
    const status = reply['status'];
    return { kind: 'unavailable', reason: typeof status === 'string' ? status : 'no_status' };
  }
  const schedule = reply['schedule'] as Record<string, unknown> | undefined;
  const periods = schedule?.['chargingSchedulePeriod'] as Array<{ limit?: number }> | undefined;
  const first = periods?.[0];
  if (first == null || typeof first.limit !== 'number' || first.limit < 0) return { kind: 'none' };
  return { kind: 'limit', limit: first.limit };
}

/** Every period limit of a composite answer, for the 1.6 composite gate. */
function compositePeriods(
  reply: Record<string, unknown> | null | undefined,
): Array<{ startPeriod: number; limit: number }> {
  const schedule = reply?.['schedule'] as Record<string, unknown> | undefined;
  const periods = schedule?.['chargingSchedulePeriod'] as
    | Array<{ startPeriod?: number; limit?: number }>
    | undefined;
  return (periods ?? [])
    .filter((p) => typeof p.limit === 'number')
    .map((p) => ({ startPeriod: p.startPeriod ?? 0, limit: p.limit as number }));
}

/** The composite shows the sent limit in force: a limit at most the one sent. */
export function compositeHolds(
  reading: CompositeReading,
  unit: LimitCheckUnit,
  sent: number,
): boolean {
  return reading.kind === 'limit' && reading.limit <= sent + limitTolerance(unit);
}

/** The composite shows exactly the expected limit (the update in place proof). */
export function compositeEquals(
  reading: CompositeReading,
  unit: LimitCheckUnit,
  expected: number,
): boolean {
  return reading.kind === 'limit' && Math.abs(reading.limit - expected) <= limitTolerance(unit);
}

/**
 * The 1.6 composite gate of one connector: the station's 7-day composite must
 * match the composite of the profiles EVtivity knows (capped at the connector
 * rating), or show no limit at all. A lower limit anywhere is a profile set
 * outside EVtivity.
 */
export function compositeGate(input: {
  reply: Record<string, unknown> | null;
  known: readonly KnownProfile[];
  connectorId: number;
  rating: number;
  unit: LimitCheckUnit;
  voltageV: number;
  phases: number;
  now: Date;
  durationS: number;
}): { kind: 'match' } | { kind: 'differs'; limit: number } | { kind: 'unchecked'; reason: string } {
  const reading = compositeReading(input.reply);
  if (reading.kind === 'unavailable') return { kind: 'unchecked', reason: reading.reason };
  const periods = compositePeriods(input.reply).filter((p) => p.limit >= 0);
  const knownProfiles: StoredProfile[] = input.known.map((p) => ({
    ...p.profile,
    chargingProfilePurpose: p.purpose,
    stackLevel: p.stackLevel,
    _evseId: p.evseId,
  }));
  const expected = computeCompositeSchedule({
    profiles: knownProfiles,
    evseId: input.connectorId,
    now: input.now,
    durationS: input.durationS,
    localLimit: input.rating,
    unit: input.unit,
    voltage: input.voltageV,
    numberPhases: input.phases,
    transactionId: null,
    transactionStart: null,
  });
  const tolerance = limitTolerance(input.unit);
  const expectedAt = (offset: number): number => {
    let limit = input.rating;
    for (const p of expected) if (p.startPeriod <= offset) limit = p.limit;
    return limit;
  };
  for (const period of periods) {
    const want = expectedAt(period.startPeriod);
    if (period.limit + tolerance < want) return { kind: 'differs', limit: period.limit };
  }
  return { kind: 'match' };
}

/** True when the shape was accepted and its update in place step passed. */
export function shapePassed(steps: readonly LimitCheckStep[], shape: LimitCheckShape): boolean {
  const ids = shapeStepIds(shape);
  const update = steps.find((s) => s.id === ids.update);
  return (
    steps.find((s) => s.id === ids.shape)?.state === 'passed' &&
    (update?.state === 'passed' ||
      (update?.state === 'skipped' && update.summary.code === 'skipped_lm_holds_slot'))
  );
}

/**
 * The steps of a run that ended before its last step (incomplete, cancelled,
 * abandoned): a step still open did not finish, and nothing will run it.
 */
export function closeOpenSteps(
  steps: readonly LimitCheckStep[],
  finishedAt: string | null,
): LimitCheckStep[] {
  return steps.map((s) =>
    s.id !== 'follows_change' && (s.state === 'pending' || s.state === 'running')
      ? { ...s, state: 'skipped', summary: { code: 'skipped_check_ended', params: {} }, finishedAt }
      : s,
  );
}

/**
 * How a shape did as a whole: its acceptance, and once accepted its update in
 * place, the two steps `shapePassed` asks for (the pause step decides nothing).
 * The result line is the one of the step that decided. Null when the run holds
 * no step of the shape.
 */
export function shapeOutcome(
  steps: readonly LimitCheckStep[],
  shape: LimitCheckShape,
): Pick<LimitCheckStep, 'state' | 'summary'> | null {
  const ids = shapeStepIds(shape);
  const accepted = steps.find((s) => s.id === ids.shape);
  if (accepted == null) return null;
  const update = steps.find((s) => s.id === ids.update);
  if (accepted.state !== 'passed' || update == null || shapePassed(steps, shape)) {
    return { state: accepted.state, summary: accepted.summary };
  }
  // Accepted, but the limit change has not run yet: the method is still being tested.
  const state = update.state === 'pending' ? 'running' : update.state;
  return { state, summary: update.summary };
}

/** The method a finished run passed, or null. */
export function passedMethod(result: LimitCheckResult | null | undefined): LoadLimitMethod | null {
  const method = result?.method;
  return isLoadLimitMethod(method) ? method : null;
}

export function emptyStep(id: LimitCheckStepId): LimitCheckStep {
  return {
    id,
    kind: LIMIT_CHECK_SENDING_STEPS.includes(id) ? 'send' : 'read',
    state: 'pending',
    summary: { code: 'pending', params: {} },
    startedAt: null,
    finishedAt: null,
    shape: null,
    evses: [],
    conflicts: [],
    unchecked: [],
    data: null,
    planned: null,
  };
}

export type LimitMethodStatus =
  | 'confirmed'
  | 'not_confirmed'
  | 'not_checked'
  | 'out_of_date'
  | 'failed';

/**
 * The method status of a station: Confirmed when its method (no pick: the
 * Whole-Station Limit, which then runs) is the method the newest finished run passed on the
 * station's current firmware, Out of date when a run on other firmware passed
 * it, Not Confirmed when a method passed but the station uses another, Failed
 * when the newest completed run passed no shape, Not Checked without a finished
 * run that passed or failed (none, or one cancelled or left incomplete).
 */
export function limitMethodStatus(input: {
  stationMethod: string | null;
  stationFirmware: string | null;
  newestFinished: {
    status: string;
    firmwareVersion: string | null;
    outOfDateAt?: string | Date | null;
    result: LimitCheckResult | null;
  } | null;
}): LimitMethodStatus {
  const run = input.newestFinished;
  if (run == null) return 'not_checked';
  const passed = passedMethod(run.result);
  if (passed != null && passed === (input.stationMethod ?? 'station_max')) {
    const sameFirmware = (run.firmwareVersion ?? null) === (input.stationFirmware ?? null);
    return sameFirmware && run.outOfDateAt == null ? 'confirmed' : 'out_of_date';
  }
  if (passed == null) return run.status === 'completed' ? 'failed' : 'not_checked';
  return 'not_confirmed';
}
