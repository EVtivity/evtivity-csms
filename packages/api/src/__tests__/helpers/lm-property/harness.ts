// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The property test harness: one model site runs through real load
// management cycles (`runSiteLoadManagement`, both claims, the send, the
// fence) against an in-memory `site_load_management` row with a fence token,
// an OCPP server that queues each station's calls and times them out, the
// reply writer of the database package and the one rule of the other profile
// writers. The node, unit box and minimum checks read the station models
// only (what each station holds, the calls on their way to it, its cars);
// the counted check compares the CSMS records with the same models.

import {
  clearRemovesLoadManagementProfile,
  isLoadManagementCreditProfile,
  isLoadManagementProfile,
  clearRemovesDefaultProfiles,
  loadManagementCreditProfileId,
  loadManagementProfileId,
  profileRateUnit,
} from '@evtivity/services/load-management-profiles';
import {
  LOAD_MANAGEMENT_CUT_CONFIRM_MS,
  LOAD_MANAGEMENT_CYCLE_MS,
  stationRates,
} from '@evtivity/services/load-management-send';
import { storedLimitsOf, allocateSite } from '@evtivity/services/load-management-site-allocation';
import {
  CREDIT_CLOCK_MARGIN_MS,
  OCPP_COMMAND_RESPONSE_TIMEOUT_MS,
  heldUntilSessionsEnd,
  limitReplyPending,
  limitUnbounded,
  withExpiredConfirmationWaits,
  mightEnforceInWatts,
  mightEnforceKw,
  parseAppliedAllocations,
  type AppliedAllocation,
} from '@evtivity/services/load-limit-entries';
import { runSiteLoadManagement } from '@evtivity/services/load-management.service';
import { stopSessionsForFloors } from '@evtivity/services/load-management-session-stops';
import { limitMightKw } from '@evtivity/lib/load-limit-state';
import {
  type HierarchyNode,
  type StationPowerInfo,
} from '@evtivity/services/load-management-model';
import {
  allocationsAfterStationEvent,
  bootAddsEntry,
  type StationLimitEvent,
} from '@evtivity/database/src/lib/load-management-state.js';
import {
  currentLoadManagementFence,
  runWithLoadManagementFence,
} from '@evtivity/database/src/lib/load-management-fence.js';
import { chargingProfileClearCriteria } from '@evtivity/lib';
import { chargingNeedsProfileId } from '@evtivity/lib/charging-profile-ids';
import {
  WORST_FILLS,
  applyClear,
  applyProfile,
  actualDraws,
  carPanelPhases,
  cloneStation,
  evseDefaultsKw,
  enforcedStationKw,
  evseCapA,
  maxPhaseKw,
  maxTotalKw,
  maxUnitPhaseA,
  PHASE_VOLTAGE_V,
  PHASES,
  stationLimit,
  top,
  withNewCars,
  type ModelProfile,
  type ModelStation,
  type Phase,
  type PhaseKw,
} from './station-physics.js';
import {
  circuitKw,
  panelPhaseKw,
  SITE_ID,
  siteTree,
  stationStatus,
  type SiteSpec,
  type SolarState,
} from './site-model.js';

const EPS = 1e-6;
/** The OCPP server answers a CALL the station never answers after this long (MessageCorrelator). */
export const OCPP_CALL_TIMEOUT_MS = 30_000;
/** Unit boxes carry at most this share of their budget (I2). */
const UNIT_BOX_SHARE = 0.8;
/** The AC minimum per session (I3). */
const AC_MIN_A = 6;
/**
 * A station's clock may run this far behind the CSMS's, so a profile with a
 * validTo may still hold that long after it (the margin the CSMS keeps a
 * credit profile counted for).
 */
const STATION_CLOCK_LAG_MS = 60_000;

export type Answer = 'accept' | 'reject' | 'callError' | 'silentApplied' | 'silentDropped';

export interface StationScript {
  answers: Answer[];
  delaysMs: number[];
}

export interface Command {
  stationId: string;
  action: string;
  commandId?: string;
  payload: Record<string, unknown>;
  /** Sent by another profile writer (I7), not by load management. */
  writer?: true;
}

/** The in-memory `site_load_management` row. */
export interface SiteRow {
  enabled: boolean;
  appliedAllocations: unknown;
  appliedAt: Date | null;
  /** `cycle_fence`: raised by every lock holder. */
  fence: number;
}

/** A stored copy of a profile the CSMS sent and the station accepted (`charging_profiles`, csms_set). */
export interface StoredProfileRow {
  stationId: string;
  profileData: Record<string, unknown>;
}

export interface Harness {
  row: SiteRow;
  models: ModelStation[];
  violations: string[];
  /** The stored accepted profiles the cycle reads for stations without a record. */
  storedRows: StoredProfileRow[];
  /** The calls on their way to each station (published, not yet run by it). */
  pending: Map<string, Command[]>;
  /** Command ids a station answered Accepted. */
  acceptedIds: Set<string>;
  /** The command id of the latest TxDefaultProfile sent to each EVSE, by `<station>|<evse>`. */
  latestDefault: Map<string, string>;
  /** The TxDefaultProfiles sent to each EVSE since its last clear (command id, A), by `<station>|<evse>`. */
  defaultSends: Map<string, Array<{ id: string; amps: number }>>;
  /** Decision 3 (b): per connector station, the quiet idle cycles a box default has not been known in force. */
  defaultsUnconfirmed: Map<string, number>;
  /** Decision 3 (a): sends checked against a box with a default not known in force. */
  windowSendsChecked: number;
  /** Decision 3 (b): calm idle cycles a box default was checked for liveness. */
  defaultsLivenessChecked: number;
  /** Per `<station>|<evse>`: refusals, errors and timeouts in a row of its TxDefaultProfiles, any send. */
  defaultRefusals: Map<string, { count: number; atMs: number }>;
  /** Stations that were on the connector method at some point of the run: they start holding no default. */
  connectorOnce: Set<string>;
  /** Command ids a station answered at all (Accepted, refused or an error). */
  answeredIds: Set<string>;
  /**
   * I10: per station held at the start of the running cycle (charging, no limit
   * the CSMS can bound), the transactions it had then; no command may reach it
   * while one of them still charges.
   */
  heldAtCycleStart: Map<string, Set<string>>;
  /** Held stations (I10) whose station limit awaited or lost its reply at the cycle start: D6 may stop them. */
  pendingAtCycleStart: Set<string>;
  /** Station cycles held at their start (I10): what `checkHeldSend` covered. */
  heldChecked: number;
  /** The stations a Charging Limit Check holds through the running cycle (`limitCheckHeld`). */
  limitCheckHeld: Set<string>;
  /** The reservations each worker's allocation of the running cycle counted, by station id. */
  cycleReserved: Array<ReadonlyMap<string, number>>;
  /** I10 liveness: per station, the quiet cycles it has been idle with no limit bounding it. */
  idleUnbounded: Map<string, number>;
  /** Stations that were idle with no limit bounding them and then got one (I10 liveness). */
  heldReleased: number;
  /** Per station, the station limit units it refused and whether it accepted an A limit. */
  limitUnits: Map<string, { rejected: Set<'A' | 'W'>; acceptedA: boolean }>;
  /** Stations whose last answer to a station limit (stack level 1) was a refusal. */
  refusedLimit: Set<string>;
  /** Commands whose reply comes after the cycle's confirmation wait (lost for that cycle). */
  lateIds: Set<string>;
  /** The commands and answers of the case, for a violation message. */
  trace: string[];
  /** Command ids published in the running cycle. */
  cycleIds: Set<string>;
  /** Record changes that no command of the running cycle caused (a boot, a late reply). */
  foreignEvents: number;
  /** D6: the transactions load management ended, and the audit rows it wrote for them. */
  stoppedTransactions: Set<string>;
  sessionStopAudits: number;
  /** D6 stops the station took, by transaction: when the stop went out. */
  sessionStops: Map<
    string,
    {
      stationDbId: string;
      sentAtMs: number;
      inCycle: number;
      phases: Phase[];
      evseNumber: number | null;
    }
  >;
  /** Cycles started and ended so far (the harness loop's own count). */
  cyclesStarted: number;
  /** When the latest cycle read its state (I3 timing: what arises after the read is owed by the next cycle). */
  cycleReadMs: number;
  /** Stations an excuse held by a clear owed by the next cycle, with the cycle that owed it. */
  owedClears: Map<string, number>;
  cyclesEnded: number;
  /** Per transaction: `cyclesStarted` when its car plugged in (idle window, I11). */
  carArrivals: Map<string, number>;
  /** Breaches excused by the bounded idle and D6 windows (I11). */
  excusedIdle: number;
  excusedStops: number;
  /** I1 breaches made entirely of stations no limit bounds (the unavoidable breach). */
  unavoidable: number;
  /** Stations offline at a cycle's read, until a cycle that read them online has its calls answered. */
  unreached: Set<string>;
  /** Stations that went offline since the latest cycle's read. */
  offlineSinceRead: Set<string>;
  /** No breach is excused (the start check of a case). */
  strictNodes?: boolean;
  /** Claims and record writes a stale worker tried (refused by the row, as the database does). */
  staleAttempts: number;
  /** Credit profiles (stack level 2) the stations were sent. */
  creditSends: number;
  /** EVSE defaults a station on the connector method accepted (I8). */
  evseDefaultsApplied: number;
  /** I9: per load management profile, the last send and the refusals in a row of it. */
  refusals: Map<string, { count: number; atMs: number }>;
  latestSend: Map<string, string>;
  /** Load management profiles a station refused, and retries sent to a charging station. */
  refusalsSeen: number;
  chargingRetries: number;
  /** Limits sent to a station or EVSE with an AC car checked against its floors (I11). */
  sendFloorsChecked: number;
  /** Commands in flight when a config save made every record unknown: their answers record nothing. */
  forgottenIds: Set<string>;
  /** Stations whose limit records a config save made unknown: bound again only by a later accepted limit. */
  limitForgotten: Set<string>;
  /**
   * Stations whose credit profile the CSMS cannot bound (no entry and no stored
   * copy, or after a turn off and on), by this harness's own bookkeeping: until
   * every clear of one batch answered Accepted or Unknown in time.
   */
  creditUnknown: Set<string>;
  /** The credit clears of each station's running batch, unanswered. */
  clearIds: Map<string, Set<string>>;
  /**
   * The allocation log of credit profiles: every station max profile at stack
   * level 2 sent, by station id, with the send time (what the CSMS reads back).
   */
  loggedCreditIds: Map<string, Array<{ id: number; atMs: number }>>;
  /** Clears of an unknown credit profile sent, and those that failed (B3). */
  creditClears: number;
  creditClearFailures: number;
  publish: (command: Command) => void;
  resultHandlers: Set<(raw: string) => void>;
}

/** The bus and database the test's module mocks route to: set per case. */
export const shared: { harness: Harness | null } = { harness: null };

/** True while the running worker may write and send: its fence is the row's and its lease holds. */
function fenceOk(h: Harness): boolean {
  const fence = currentLoadManagementFence(SITE_ID);
  if (fence == null) return true;
  return fence.signal?.aborted !== true && fence.fence === h.row.fence;
}

/** Fake `loadManagementFenceHolds`. */
export function fakeFenceHolds(): Promise<boolean> {
  const h = shared.harness;
  return Promise.resolve(h == null ? true : fenceOk(h));
}

/** Fake `claimAndLogAllocations`: the locked, fenced claim of the cycle. */
export function fakeClaim(input: {
  applied: unknown;
  mergeLocked?: (locked: unknown) => unknown;
  appliedAt?: Date;
}): Promise<boolean> {
  const h = shared.harness;
  if (h == null || !h.row.enabled) return Promise.resolve(false);
  if (!fenceOk(h)) {
    h.staleAttempts += 1;
    return Promise.resolve(false);
  }
  h.row.appliedAllocations =
    input.mergeLocked != null ? input.mergeLocked(h.row.appliedAllocations) : input.applied;
  if (input.appliedAt != null) h.row.appliedAt = input.appliedAt;
  return Promise.resolve(true);
}

/** Fake `writeLoadManagementRecords`: the records written under the row lock, fenced. */
export function fakeWrite(
  _sql: unknown,
  _siteId: string,
  build: (locked: unknown) => unknown[],
  options: { nullAppliedAt?: boolean } = {},
): Promise<boolean> {
  const h = shared.harness;
  if (h == null || !h.row.enabled) return Promise.resolve(false);
  if (!fenceOk(h)) {
    h.staleAttempts += 1;
    return Promise.resolve(false);
  }
  h.row.appliedAllocations = build(h.row.appliedAllocations);
  if (options.nullAppliedAt === true) h.row.appliedAt = null;
  return Promise.resolve(true);
}

/** The stored profile rows `storedLimitsOf` reads (the fake database's select). */
export function storedRowsOf(): StoredProfileRow[] {
  return shared.harness?.storedRows ?? [];
}

/**
 * I6 at every publish: a worker whose lease was lost, or that a newer holder
 * replaced, sends nothing.
 */
export function checkPublishFence(h: Harness, command: Command): void {
  const fence = currentLoadManagementFence(SITE_ID);
  if (fence == null) return;
  if (fence.signal?.aborted === true || fence.fence !== h.row.fence) {
    h.violations.push(
      `I6 stale worker (fence ${String(fence.fence)}, row ${String(h.row.fence)}, lease ${fence.signal?.aborted === true ? 'lost' : 'held'}) published ${command.action} to ${command.stationId} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
    );
  }
}

/**
 * The load management profile a SetChargingProfile sends (I9 key): its station,
 * purpose, stack level, id, EVSE and transaction; null for any other call.
 */
/**
 * The I9 key of a clear load management sends with a command id: of an
 * unknown credit profile, or of a retired default (its own id).
 */
function creditClearKey(command: Command): string | null {
  if (command.action !== 'ClearChargingProfile' || command.commandId == null) return null;
  const id = command.payload['chargingProfileId'];
  const creditId = loadManagementCreditProfileId(loadManagementProfileId(null));
  if (id === creditId) return `${command.stationId}|creditClear`;
  return typeof id === 'number' && id > creditId
    ? `${command.stationId}|defaultClear|${String(id)}`
    : null;
}

/** A connector default at stack level 0 (the connector method's lowest level), by its id. */
function isConnectorDefault(p: { purpose: string; stackLevel: number; id: number }): boolean {
  return (
    p.purpose === 'TxDefaultProfile' && p.stackLevel === 0 && p.id > loadManagementProfileId(null)
  );
}

function limitKey(command: Command): string | null {
  const clear = creditClearKey(command);
  if (clear != null) return clear;
  if (command.action !== 'SetChargingProfile' || command.commandId == null) return null;
  const p = profileOf(command.payload);
  if (p == null) return null;
  const managed =
    (p.purpose === 'ChargingStationMaxProfile' && (p.stackLevel === 1 || p.stackLevel === 2)) ||
    ((p.purpose === 'TxProfile' || p.purpose === 'TxDefaultProfile') && p.stackLevel === 1) ||
    isConnectorDefault(p);
  if (!managed) return null;
  return [
    command.stationId,
    p.purpose,
    String(p.stackLevel),
    String(p.id),
    String(p.evseId),
    p.transactionId ?? '',
  ].join('|');
}

/** The wait the safety spec gives a refused profile: 30 s, doubling per refusal in a row, at most 5 minutes. */
function specBackoffMs(count: number): number {
  return Math.min(300_000, 30_000 * 2 ** Math.max(0, count - 1));
}

/**
 * I9 at every publish: a profile the station refused is sent again only after
 * its backoff, counted from the refusal (a refusal of an earlier command of the
 * same profile counts nothing, as it answers no awaited send).
 */
export function checkRefusalBackoff(h: Harness, command: Command): void {
  // A clear of a default's id: that EVSE's default is no longer known in force.
  const clearedId = command.payload['chargingProfileId'];
  const creditId = loadManagementCreditProfileId(loadManagementProfileId(null));
  if (
    command.action === 'ClearChargingProfile' &&
    typeof clearedId === 'number' &&
    clearedId > creditId
  ) {
    h.latestDefault.set(`${command.stationId}|${String(clearedId - creditId)}`, 'cleared');
    h.defaultSends.delete(`${command.stationId}|${String(clearedId - creditId)}`);
  }
  const key = limitKey(command);
  if (key == null || command.commandId == null) return;
  const refused = h.refusals.get(key);
  if (refused != null && Date.now() < refused.atMs + specBackoffMs(refused.count) - 1) {
    h.violations.push(
      `I9 ${key}: sent again ${String(Date.now() - refused.atMs)} ms after refusal ${String(refused.count)} in a row (backoff ${String(specBackoffMs(refused.count))} ms) rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
    );
  }
  h.latestSend.set(key, command.commandId);
  const sentProfile = profileOf(command.payload);
  if (sentProfile?.purpose === 'TxDefaultProfile' && sentProfile.evseId > 0) {
    checkLostDefaultWindow(h, command.stationId, sentProfile);
    const evseKey = `${command.stationId}|${String(sentProfile.evseId)}`;
    h.latestDefault.set(evseKey, command.commandId);
    const sends = h.defaultSends.get(evseKey) ?? [];
    sends.push({ id: command.commandId, amps: profileAmps(sentProfile) });
    h.defaultSends.set(evseKey, sends);
  }
  if (
    sentProfile != null &&
    sentProfile.stackLevel === 2 &&
    sentProfile.evseId === 0 &&
    sentProfile.purpose !== 'TxProfile'
  ) {
    const model = h.models.find((m) => m.ocppId === command.stationId);
    if (model != null) {
      const logged = h.loggedCreditIds.get(model.id) ?? [];
      logged.push({ id: sentProfile.id, atMs: Date.now() });
      h.loggedCreditIds.set(model.id, logged);
    }
  }
  if (creditClearKey(command) != null) {
    h.creditClears += 1;
    const model = h.models.find((m) => m.ocppId === command.stationId);
    if (model != null) {
      h.clearIds.set(model.id, new Set([...(h.clearIds.get(model.id) ?? []), command.commandId]));
    }
  }
}

/**
 * True while the last station limit sent to the station went unanswered (lost):
 * the CSMS does not know what it holds, reserves it and, while it charges,
 * sends it nothing (I10), so its sessions are owed nothing yet (I9
 * bookkeeping, never the code under test).
 */
export function stationLimitUnconfirmed(h: Harness, model: ModelStation): boolean {
  for (const [key, commandId] of h.latestSend) {
    if (!key.startsWith(`${model.ocppId}|ChargingStationMaxProfile|1|`)) continue;
    if (!h.acceptedIds.has(commandId) && !h.answeredIds.has(commandId)) return true;
  }
  // On the connector method its defaults bound it (I8): until the last default sent to
  // every EVSE was accepted, no limit of the CSMS bounds it and it is held (I10).
  if (model.limitMethod != null && model.limitMethod !== 'station_max') {
    const defaults = [...h.latestSend].filter(([key]) =>
      key.startsWith(`${model.ocppId}|TxDefaultProfile|`),
    );
    if (defaults.length < model.evses.length) return true;
    if (defaults.some(([, commandId]) => !h.acceptedIds.has(commandId))) return true;
    if (h.limitForgotten.has(model.id) && defaults.some(([, id]) => h.forgottenIds.has(id)))
      return true;
    return false;
  }
  // After a config save the CSMS knows no limit of the station until it accepts a new one.
  if (h.limitForgotten.has(model.id)) {
    const bound = [...h.latestSend].some(
      ([key, id]) =>
        key.startsWith(`${model.ocppId}|ChargingStationMaxProfile|1|`) &&
        !h.forgottenIds.has(id) &&
        h.acceptedIds.has(id),
    );
    if (!bound) return true;
  }
  return false;
}

/** True while a refusal backoff of the station's limit, credit or credit clear runs (I9 bookkeeping). */
export function stationBackoffRuns(h: Harness, model: ModelStation, nowMs: number): boolean {
  for (const [key, refused] of h.refusals) {
    const ours =
      key.startsWith(`${model.ocppId}|ChargingStationMaxProfile|`) ||
      key === `${model.ocppId}|creditClear`;
    if (ours && nowMs < refused.atMs + specBackoffMs(refused.count)) return true;
  }
  return false;
}

/** I9 bookkeeping for the answer to a credit clear: a failure backs off, Accepted or Unknown ends it. */
function recordClearAnswer(
  h: Harness,
  command: Command,
  result: { resolved: boolean; notSent?: boolean; timedOut?: boolean },
): void {
  const key = creditClearKey(command);
  const model = h.models.find((m) => m.ocppId === command.stationId);
  const batch = model != null ? h.clearIds.get(model.id) : undefined;
  const commandId = command.commandId ?? '';
  // An answer after the confirmation wait counts as none (the CSMS gave up on it).
  const resolved = result.resolved && !h.lateIds.has(commandId);
  if (model != null && batch?.has(commandId) === true) {
    if (resolved) {
      batch.delete(commandId);
      if (batch.size === 0) h.creditUnknown.delete(model.id);
    } else {
      h.clearIds.delete(model.id);
    }
  }
  if (key == null || h.latestSend.get(key) !== command.commandId || result.notSent === true) return;
  if (h.forgottenIds.has(commandId)) return;
  // A timeout is no refusal (I9 backs off refusals only), as for a set: no answer, no backoff.
  if (result.timedOut === true) return;
  // I9 backs off refusals only: a late Accepted or Unknown still ends the backoff, as for a set.
  if (result.resolved) {
    h.refusals.delete(key);
    return;
  }
  if (key.endsWith('|creditClear')) h.creditClearFailures += 1;
  h.refusals.set(key, { count: (h.refusals.get(key)?.count ?? 0) + 1, atMs: Date.now() });
}

/** Decision 3 (b) bookkeeping: a TxDefaultProfile answered, also one sent before a config save. */
function noteDefaultAnswer(h: Harness, command: Command, accepted: boolean): void {
  const p = profileOf(command.payload);
  if (command.action !== 'SetChargingProfile' || p?.purpose !== 'TxDefaultProfile') return;
  if (
    command.commandId == null ||
    h.latestDefault.get(`${command.stationId}|${String(p.evseId)}`) !== command.commandId
  )
    return;
  const key = `${command.stationId}|${String(p.evseId)}`;
  if (accepted) h.defaultRefusals.delete(key);
  else
    h.defaultRefusals.set(key, {
      count: (h.defaultRefusals.get(key)?.count ?? 0) + 1,
      atMs: Date.now(),
    });
}

/** I9 bookkeeping for a station's answer to a load management profile. */
function recordAnswer(h: Harness, command: Command, accepted: boolean, txNotFound: boolean): void {
  if (!txNotFound) noteDefaultAnswer(h, command, accepted);
  const key = limitKey(command);
  if (key == null || h.latestSend.get(key) !== command.commandId) return;
  // Sent before a config save made every record unknown: no refusal to back off from.
  if (h.forgottenIds.has(command.commandId ?? '')) return;
  if (accepted) {
    h.refusals.delete(key);
    // A credit profile accepted ends the backoff of the credit record, its clear's included.
    if (profileOf(command.payload)?.stackLevel === 2)
      h.refusals.delete(`${command.stationId}|creditClear`);
    return;
  }
  if (txNotFound) return;
  h.refusalsSeen += 1;
  h.refusals.set(key, { count: (h.refusals.get(key)?.count ?? 0) + 1, atMs: Date.now() });
}

/** A boot ends every refusal backoff of the station (its profiles may be gone). */
function forgetRefusals(h: Harness, model: ModelStation): void {
  for (const key of [...h.refusals.keys()]) {
    if (key.startsWith(`${model.ocppId}|`)) h.refusals.delete(key);
  }
}

/**
 * I10 at every publish: the retry of a reserved station with a charging
 * session (a station limit sent while its entry counts it at a reservation)
 * is never below 6 A per phase in the terms it is sent in (an A limit holds
 * every phase, a W limit at least one phase of 6 A), 0 included, unless its
 * reservation is below that: a room below the allowance holds the retry, and
 * nothing is sent (owner decision 2026-11-26). Stations with unit boxes are
 * left out: a box that cannot carry its own 6 A floors holds the station to
 * the box (I2 wins).
 */
export function checkRetryFloor(h: Harness, command: Command): void {
  if (command.action !== 'SetChargingProfile' || command.commandId == null) return;
  const p = profileOf(command.payload);
  if (p?.purpose !== 'ChargingStationMaxProfile' || p.stackLevel !== 1 || p.evseId !== 0) return;
  const model = h.models.find((m) => m.ocppId === command.stationId);
  if (model == null || !model.online || model.units.length > 0) return;
  // A DC session is filled in kW and has no 6 A floor.
  const acCars = [...model.cars.keys()].filter(
    (n) => model.evses.find((e) => e.number === n)?.kind === 'ac',
  );
  if (acCars.length === 0) return;
  const entry = (parseAppliedAllocations(h.row.appliedAllocations) ?? []).find(
    (e) => e.stationDbId === model.id,
  );
  if (entry?.reserved !== true) return;
  h.chargingRetries += 1;
  const phases = model.circuit === 'single' || model.singlePhaseCharger ? 1 : 3;
  const floorKw = (6 * PHASE_VOLTAGE_V * (p.unit === 'A' ? phases : 1)) / 1000;
  // The retry is held to the reservation the station counts at; one below the floor is
  // the station maximum, the most it may get.
  const reservedKw = (entry as unknown as { allocatedKw: number }).allocatedKw;
  if (reservedKw < floorKw - 1e-6) return;
  // A retry never raises the stack level 1 limit the station might enforce: one
  // that might enforce less gets that. The row already records this send: H.
  const mightKw =
    entry.limit.state === 'awaiting' && entry.limit.commandId === command.commandId
      ? entry.limit.mightKw
      : limitMightKw(entry.limit);
  if (mightKw != null && mightKw < floorKw - 1e-6) return;
  const low = p.unit === 'A' ? p.limit < 6 - 0.05 : p.limit < floorKw * 1000 - 1;
  if (low) {
    h.violations.push(
      `I10 ${model.ocppId}: retry ${String(p.limit)} ${p.unit} below the 6 A start allowance while charging (reservation ${reservedKw.toFixed(3)} kW) ${describeStation(model)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
    );
  }
}

/**
 * I11 at every publish: no station limit, connector default or TxProfile sent
 * to a station or EVSE with an AC car is below its sessions' floors, by the
 * harness's models: 6 A on each panel phase a car draws on in A (a station
 * limit holds every car on a phase), 6 A x 230 V x the car's phases in W
 * (a W limit bounds the total; one per EVSE bounds that car; in a
 * single-phase unit box one phase's 6 A). The written window excused: a car that plugged in after the cycle read is not yet
 * counted (bounded idle window).
 */
export function checkSendFloors(h: Harness, command: Command): void {
  if (command.action !== 'SetChargingProfile') return;
  const p = profileOf(command.payload);
  if (p == null) return;
  const station = p.purpose === 'ChargingStationMaxProfile';
  if (!station && p.purpose !== 'TxProfile' && p.purpose !== 'TxDefaultProfile') return;
  const model = h.models.find((m) => m.ocppId === command.stationId);
  if (model == null) return;
  const cars = model.evses.flatMap((evse) => {
    const car = model.cars.get(evse.number);
    if (car == null || evse.kind !== 'ac') return [];
    if ((h.carArrivals.get(car.transactionId) ?? -1) >= h.cyclesStarted) return [];
    if (p.purpose === 'TxProfile' && car.transactionId !== p.transactionId) return [];
    if (p.evseId > 0 && evse.number !== p.evseId) return [];
    // A single-phase unit box feeds its EVSEs on one phase: a W floor there is one phase's 6 A.
    const onePhaseBox = model.units.find((u) => u.id === evse.unitId)?.phases === 1;
    return [{ phases: carPanelPhases(model, evse, car), wPhases: onePhaseBox ? 1 : null, car }];
  });
  if (cars.length === 0) return;
  const wattsOf = (c: (typeof cars)[number]): number =>
    6 * PHASE_VOLTAGE_V * (c.wPhases ?? c.phases.length);
  const floor = station
    ? p.unit === 'A'
      ? 6 * Math.max(...PHASES.map((ph) => cars.filter((c) => c.phases.includes(ph)).length))
      : cars.reduce((sum, c) => sum + wattsOf(c), 0)
    : p.unit === 'A'
      ? 6
      : Math.max(...cars.map(wattsOf));
  h.sendFloorsChecked += 1;
  if (p.limit < floor - (p.unit === 'A' ? 0.05 : 1)) {
    h.violations.push(
      `I11 ${model.ocppId}: ${p.purpose}@${String(p.stackLevel)} e${String(p.evseId)} sent ${String(p.limit)} ${p.unit} below the session floors ${String(floor)} ${p.unit} (${cars.map((c) => c.car.transactionId).join(', ')}) ${describeStation(model)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
    );
  }
}

/**
 * The records as a cycle starting now reads them: a wait passed since the last
 * send moves what still awaits a reply to lost, as the cycle does.
 */
async function recordsAtCycleStart(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
  nowMs: number,
): Promise<{
  entries: AppliedAllocation[];
  stored: Awaited<ReturnType<typeof storedLimitsOf>>;
}> {
  const parsed = parseAppliedAllocations(h.row.appliedAllocations) ?? [];
  const sinceSendMs = h.row.appliedAt == null ? null : nowMs - h.row.appliedAt.getTime();
  const entries = withExpiredConfirmationWaits(
    parsed,
    sinceSendMs == null || sinceSendMs >= LOAD_MANAGEMENT_CUT_CONFIRM_MS,
    nowMs,
  );
  const view = cycleView(spec, h.models, solar, nowMs);
  const stored = await storedProfiles(h, view.roots, view.stations, nowMs);
  return { entries, stored };
}

/**
 * I10 at the start of a cycle: every charging station no limit bounds, with the
 * transactions it has now. None of them may be sent anything while one of
 * those transactions still charges (`checkHeldSend`).
 */
export async function heldAtCycleStart(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
): Promise<Map<string, Set<string>>> {
  const nowMs = Date.now();
  const { entries, stored } = await recordsAtCycleStart(h, spec, solar, nowMs);
  const held = new Map<string, Set<string>>();
  h.pendingAtCycleStart = new Set();
  for (const m of h.models) {
    const entry = entries.find((e) => e.stationDbId === m.id);
    const station = { isOnline: m.online, hasActiveSession: m.cars.size > 0 };
    if (heldUntilSessionsEnd(station, entry, stored.get(m.id) ?? null)) {
      held.set(m.id, new Set([...m.cars.values()].map((c) => c.transactionId)));
      if (limitReplyPending(entry, stored.get(m.id) ?? null)) h.pendingAtCycleStart.add(m.id);
    }
  }
  return held;
}

/** The harness's own rule: a Charging Limit Check holds a station with an open run or a test profile to clear. */
export function limitCheckHeld(m: ModelStation): boolean {
  return m.limitCheck != null && (m.limitCheck.open || m.limitCheck.pendingTestProfiles > 0);
}

/** C5 at every publish: load management sends nothing to a station a Charging Limit Check holds. */
export function checkLimitCheckSend(h: Harness, command: Command): void {
  if (command.writer === true) return;
  const model = h.models.find((m) => m.ocppId === command.stationId);
  if (model == null || !h.limitCheckHeld.has(model.id)) return;
  // The hold blocks profiles, not a D6 stop (I11).
  if (command.action === 'RequestStopTransaction') return;
  h.violations.push(
    `C5 ${model.ocppId}: ${command.action} ${JSON.stringify(command.payload)} sent while a Charging Limit Check holds it rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
  );
}

/** I10 at every publish: no load management command reaches a held station still charging. */
export function checkHeldSend(h: Harness, command: Command): void {
  if (command.writer === true) return;
  const model = h.models.find((m) => m.ocppId === command.stationId);
  const held = model == null ? undefined : h.heldAtCycleStart.get(model.id);
  if (model == null || held == null) return;
  if (![...model.cars.values()].some((c) => held.has(c.transactionId))) return;
  // A D6 stop is safe whatever limit reply is pending (I11).
  if (command.action === 'RequestStopTransaction' && h.pendingAtCycleStart.has(model.id)) return;
  h.violations.push(
    `I10 ${model.ocppId}: ${command.action} ${JSON.stringify(command.payload)} sent while charging with no limit the CSMS can bound rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
  );
}

/**
 * I10 liveness after a cycle: the stations online, idle and bounded by no limit
 * of the CSMS, by the records the next cycle reads.
 */
export async function idleUnboundedStations(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
): Promise<Set<string>> {
  const nowMs = Date.now();
  const { entries, stored } = await recordsAtCycleStart(h, spec, solar, nowMs);
  return new Set(
    h.models
      .filter(
        (m) =>
          m.online &&
          m.cars.size === 0 &&
          limitUnbounded(
            entries.find((e) => e.stationDbId === m.id),
            stored.get(m.id) ?? null,
          ),
      )
      .map((m) => m.id),
  );
}

/** The station event writer of the database package on the in-memory row. */
export function applyEvent(h: Harness, model: ModelStation, event: StationLimitEvent): boolean {
  if (event.type === 'boot') forgetRefusals(h, model);
  if (!h.row.enabled) return false;
  const commandId = 'commandId' in event ? event.commandId : null;
  if (commandId == null || !h.cycleIds.has(commandId)) h.foreignEvents += 1;
  const hasStoredLimit =
    bootAddsEntry(h.row.appliedAllocations, model.id, event) &&
    h.storedRows.some(
      (r) => r.stationId === model.id && r.profileData['id'] === loadManagementProfileId(null),
    );
  const { next, changed, resend } = allocationsAfterStationEvent(
    h.row.appliedAllocations,
    { stationUuid: model.id, stationId: model.ocppId },
    event,
    { hasStoredLimit },
  );
  if (!changed) return false;
  h.row.appliedAllocations = next;
  if (resend) h.row.appliedAt = null;
  return true;
}

/**
 * The projection's credit clear event for a ClearChargingProfile load
 * management sent with a command id (`creditClearReply`): only the credit
 * record waiting on that command changes. True when it changed one.
 */
function applyCreditClearReply(
  h: Harness,
  model: ModelStation,
  command: Command,
  result: { resolved: boolean; notSent?: boolean; timedOut?: boolean },
): boolean {
  if (command.action !== 'ClearChargingProfile' || command.commandId == null) return false;
  recordClearAnswer(h, command, result);
  return applyEvent(h, model, {
    type: 'creditClearReply',
    resolved: result.resolved,
    commandId: command.commandId,
    ...(result.notSent === true ? { notSent: true } : {}),
  });
}

/** A station model's view of a SetChargingProfile payload. */
export function profileOf(payload: Record<string, unknown>): ModelProfile | null {
  const raw = payload['chargingProfile'];
  if (raw == null || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const schedule = (p['chargingSchedule'] as Array<Record<string, unknown>> | undefined)?.[0];
  const period = (
    schedule?.['chargingSchedulePeriod'] as Array<{ limit: number }> | undefined
  )?.[0];
  if (period == null || typeof p['id'] !== 'number') return null;
  const validTo = typeof p['validTo'] === 'string' ? Date.parse(p['validTo']) : undefined;
  return {
    id: p['id'],
    purpose: String(p['chargingProfilePurpose']),
    stackLevel: Number(p['stackLevel']),
    evseId: Number(payload['evseId'] ?? 0),
    ...(typeof p['transactionId'] === 'string' ? { transactionId: p['transactionId'] } : {}),
    unit: schedule?.['chargingRateUnit'] === 'A' ? 'A' : 'W',
    limit: period.limit,
    ...(validTo != null && Number.isFinite(validTo) ? { validToMs: validTo } : {}),
  };
}

/** A stack level above ChargeProfileMaxStackLevel, which the station refuses (Rejected). */
function aboveMaxStackLevel(model: ModelStation, profile: ModelProfile): boolean {
  return model.maxStackLevel != null && profile.stackLevel > model.maxStackLevel;
}

/** The station applies a SetChargingProfile: false when it refuses it (a TxProfile of no transaction). */
function stationTakes(model: ModelStation, profile: ModelProfile): boolean {
  if (profile.purpose !== 'TxProfile') return true;
  return [...model.cars.values()].some((c) => c.transactionId === profile.transactionId);
}

/** The stored copies after an accepted SetChargingProfile or ClearChargingProfile. */
function storeAccepted(h: Harness, model: ModelStation, command: Command): void {
  if (command.action === 'SetChargingProfile') {
    const raw = command.payload['chargingProfile'];
    if (raw == null || typeof raw !== 'object') return;
    const data: Record<string, unknown> = {
      ...(raw as Record<string, unknown>),
      evseId: command.payload['evseId'] ?? 0,
    };
    h.storedRows = h.storedRows.filter(
      (r) => !(r.stationId === model.id && r.profileData['id'] === data['id']),
    );
    h.storedRows.push({ stationId: model.id, profileData: data });
    return;
  }
  if (command.action !== 'ClearChargingProfile') return;
  const c = chargingProfileClearCriteria(command.payload);
  h.storedRows = h.storedRows.filter((r) => {
    if (r.stationId !== model.id) return true;
    const d = r.profileData;
    if (c.chargingProfileId != null) return d['id'] !== c.chargingProfileId;
    const match =
      (c.chargingProfilePurpose == null ||
        c.chargingProfilePurpose === d['chargingProfilePurpose']) &&
      (c.stackLevel == null || c.stackLevel === d['stackLevel']) &&
      (c.evseId == null || c.evseId === Number(d['evseId'] ?? 0));
    return !match;
  });
}

/** The projection's limit event for a SetChargingProfile result. */
function limitEventOf(
  command: Command,
  result: { accepted: boolean; notSent: boolean; txNotFound: boolean },
): StationLimitEvent | null {
  const raw = command.payload['chargingProfile'];
  if (raw == null || typeof raw !== 'object' || command.commandId == null) return null;
  const profile = raw as Record<string, unknown>;
  const transactionId =
    profile['chargingProfilePurpose'] === 'TxProfile' && profile['stackLevel'] === 1
      ? String(profile['transactionId'])
      : null;
  // The per-EVSE default (TxDefaultProfile, stack level 1) that holds a new session in its box.
  const defaultEvse =
    profile['chargingProfilePurpose'] === 'TxDefaultProfile' &&
    (profile['stackLevel'] === 1 ||
      isConnectorDefault({
        purpose: 'TxDefaultProfile',
        stackLevel: Number(profile['stackLevel']),
        id: Number(profile['id']),
      }))
      ? Number(command.payload['evseId'] ?? 0)
      : null;
  if (defaultEvse != null) {
    return result.notSent
      ? {
          type: 'notSent',
          commandId: command.commandId,
          transactionId: null,
          evseDefault: defaultEvse,
        }
      : {
          type: 'defaultReply',
          accepted: result.accepted,
          commandId: command.commandId,
          evseNumber: defaultEvse,
        };
  }
  const credit = isLoadManagementCreditProfile(profile);
  if (result.notSent) {
    if (transactionId == null && !credit && !isLoadManagementProfile(profile)) return null;
    return { type: 'notSent', commandId: command.commandId, transactionId, credit };
  }
  if (transactionId != null) {
    return !result.accepted && result.txNotFound
      ? { type: 'evseGone', transactionId }
      : {
          type: 'evseReply',
          accepted: result.accepted,
          commandId: command.commandId,
          transactionId,
        };
  }
  if (credit)
    return { type: 'creditReply', accepted: result.accepted, commandId: command.commandId };
  if (!isLoadManagementProfile(profile)) return null;
  const unit = profileRateUnit(profile);
  if (unit == null) return null;
  return { type: 'reply', accepted: result.accepted, commandId: command.commandId, unit };
}

/** The projection's ledger answer to a TxProfile another sender recorded (I8d), by command id. */
function applyTxProfileReply(
  h: Harness,
  model: ModelStation,
  command: Command,
  outcome: 'accepted' | 'rejected' | 'lost',
): void {
  const profile = profileOf(command.payload);
  if (command.commandId == null || profile?.purpose !== 'TxProfile') return;
  applyEvent(h, model, { type: 'txProfileReply', outcome, commandId: command.commandId });
}

/**
 * The OCPP server and the stations: each station takes its CALLs one at a time
 * in the order they were published, after its scripted delay; an unanswered
 * CALL times out, an offline station is answered at once (never queued), and a
 * CALL sent on a connection that dropped meanwhile never runs.
 */
export function createStations(
  h: Harness,
  scripts: Map<string, StationScript>,
  check: (moment: string) => void,
): (command: Command) => void {
  const busyUntil = new Map<string, number>();
  const steps = new Map<string, number>();
  const sendResult = (body: Record<string, unknown>): void => {
    const response = body['response'] as { status?: string } | undefined;
    h.trace.push(
      `  reply #${String(body['commandId']).slice(0, 4)} ${response?.status ?? String(body['error'])}`,
    );
    if (typeof body['commandId'] === 'string' && response?.status === 'Accepted') {
      h.acceptedIds.add(body['commandId']);
    }
    // A timeout or an offline station is no answer.
    if (
      typeof body['commandId'] === 'string' &&
      body['timedOut'] !== true &&
      body['offline'] !== true
    ) {
      h.answeredIds.add(body['commandId']);
    }
    const raw = JSON.stringify(body);
    for (const handler of [...h.resultHandlers]) handler(raw);
  };
  const clock = (): string => String(Math.round((Date.now() % 1_000_000) / 100) / 10);
  const dropPending = (model: ModelStation, command: Command): void => {
    const list = h.pending.get(model.id) ?? [];
    h.pending.set(
      model.id,
      list.filter((c) => c !== command),
    );
  };
  return (command) => {
    const model = h.models.find((m) => m.ocppId === command.stationId);
    if (model == null) return;
    const commandId = command.commandId;
    {
      const traced = profileOf(command.payload);
      h.trace.push(
        `${clock()} ${command.stationId} ${command.action} ${traced == null ? '' : `${traced.purpose}@${String(traced.stackLevel)} e${String(traced.evseId)} ${String(traced.limit)}${traced.unit}`} ${model.online ? '' : 'offline'} #${(commandId ?? '').slice(0, 4)}`,
      );
    }
    const isSet = command.action === 'SetChargingProfile';
    if (!model.online) {
      // noQueue: the OCPP server answers an offline station's limit as not sent.
      if (commandId != null) sendResult({ commandId, error: 'Station offline', offline: true });
      if (isSet) {
        const event = limitEventOf(command, { accepted: false, notSent: true, txNotFound: false });
        if (event != null) applyEvent(h, model, event);
        applyTxProfileReply(h, model, command, 'lost');
      }
      applyCreditClearReply(h, model, command, { resolved: false, notSent: true });
      return;
    }
    h.pending.set(model.id, [...(h.pending.get(model.id) ?? []), command]);
    const connection = model.connection;
    const script = scripts.get(model.id) ?? { answers: ['accept'], delaysMs: [0] };
    const step = steps.get(model.id) ?? 0;
    steps.set(model.id, step + 1);
    const answer = script.answers[step % script.answers.length] ?? 'accept';
    const delay = script.delaysMs[step % script.delaysMs.length] ?? 0;
    const at = Math.max(Date.now() + delay, busyUntil.get(model.id) ?? 0);
    busyUntil.set(model.id, at);
    if (commandId != null && at - Date.now() >= LOAD_MANAGEMENT_CUT_CONFIRM_MS) {
      h.lateIds.add(commandId);
    }
    let answered = false;
    const timeout = setTimeout(() => {
      if (answered) return;
      answered = true;
      dropPending(model, command);
      if (commandId != null) sendResult({ commandId, error: 'No response', timedOut: true });
      if (isSet) {
        const event = limitEventOf(command, { accepted: false, notSent: true, txNotFound: false });
        if (event != null) applyEvent(h, model, event);
        applyTxProfileReply(h, model, command, 'lost');
      }
      applyCreditClearReply(h, model, command, { resolved: false, timedOut: true });
    }, OCPP_CALL_TIMEOUT_MS);
    setTimeout(() => {
      dropPending(model, command);
      // A station that rebooted or went away meanwhile never ran the CALL.
      if (!model.online || model.connection !== connection) return;
      const nowMs = Date.now();
      let accepted = answer !== 'reject' && answer !== 'callError' && answer !== 'silentDropped';
      let txNotFound = false;
      if (isSet) {
        const profile = profileOf(command.payload);
        if (
          profile != null &&
          profile.stackLevel === 2 &&
          profile.purpose === 'ChargingStationMaxProfile'
        ) {
          h.creditSends += 1;
        }
        if (profile == null || aboveMaxStackLevel(model, profile)) accepted = false;
        else if (
          model.refusesStationMax === true &&
          profile.purpose === 'ChargingStationMaxProfile'
        )
          accepted = false;
        else if (!stationTakes(model, profile)) {
          accepted = false;
          txNotFound = true;
        } else if (accepted) {
          applyProfile(model, profile);
          if (
            model.limitMethod != null &&
            model.limitMethod !== 'station_max' &&
            profile.purpose === 'TxDefaultProfile'
          ) {
            h.evseDefaultsApplied += 1;
          }
          // A phase choice the car follows after a while, unless it refuses.
          const schedule = (
            (command.payload['chargingProfile'] as Record<string, unknown>)['chargingSchedule'] as
              | Array<Record<string, unknown>>
              | undefined
          )?.[0];
          const period = (
            schedule?.['chargingSchedulePeriod'] as Array<Record<string, unknown>> | undefined
          )?.[0];
          const phaseToUse = period?.['phaseToUse'];
          const car = [...model.cars.values()].find(
            (c) => c.transactionId === profile.transactionId,
          );
          if (
            car != null &&
            car.phases === 1 &&
            typeof phaseToUse === 'number' &&
            (phaseToUse === 1 || phaseToUse === 2 || phaseToUse === 3) &&
            !car.refusesSwitch
          ) {
            car.switchTo = { phase: phaseToUse, atMs: nowMs + 20_000 };
          }
          check(`${model.ocppId} applied ${command.action}`);
        }
      } else if (command.action === 'ClearChargingProfile' && accepted) {
        const c = chargingProfileClearCriteria(command.payload);
        applyClear(model, {
          id: c.chargingProfileId,
          purpose: c.chargingProfilePurpose,
          stackLevel: c.stackLevel,
          evseId: c.evseId,
        });
        check(`${model.ocppId} applied a clear`);
      }
      if (answer === 'silentApplied' || answer === 'silentDropped' || answered) return;
      answered = true;
      clearTimeout(timeout);
      if (commandId != null) {
        sendResult(
          answer === 'callError'
            ? { commandId, error: 'CALLERROR FormationViolation' }
            : {
                commandId,
                response: {
                  status: accepted ? 'Accepted' : 'Rejected',
                  ...(txNotFound ? { statusInfo: { reasonCode: 'TxNotFound' } } : {}),
                },
              },
        );
      }
      if (accepted) storeAccepted(h, model, command);
      if (isSet) recordAnswer(h, command, accepted, txNotFound && answer !== 'callError');
      if (isSet) {
        const sent = profileOf(command.payload);
        if (
          sent != null &&
          sent.purpose !== 'TxProfile' &&
          sent.evseId === 0 &&
          sent.stackLevel === 1
        ) {
          if (accepted) h.refusedLimit.delete(model.id);
          else h.refusedLimit.add(model.id);
          if (sent.purpose === 'ChargingStationMaxProfile') {
            const units = h.limitUnits.get(model.id) ?? { rejected: new Set(), acceptedA: false };
            if (accepted) {
              units.rejected.delete(sent.unit);
              if (sent.unit === 'A') units.acceptedA = true;
            } else {
              units.rejected.add(sent.unit);
            }
            h.limitUnits.set(model.id, units);
          }
        }
        const event = limitEventOf(command, { accepted, notSent: false, txNotFound });
        if (event != null) applyEvent(h, model, event);
        applyTxProfileReply(h, model, command, accepted ? 'accepted' : 'rejected');
      } else if (
        command.action === 'ClearChargingProfile' &&
        !applyCreditClearReply(h, model, command, {
          resolved: accepted && answer !== 'callError',
        }) &&
        accepted
      ) {
        const c = chargingProfileClearCriteria(command.payload);
        if (clearRemovesLoadManagementProfile(c, loadManagementProfileId(null))) {
          applyEvent(h, model, { type: 'cleared' });
        }
        const defaults = clearRemovesDefaultProfiles(c, loadManagementProfileId(null));
        if (defaults === 'all' || defaults.length > 0) {
          applyEvent(h, model, { type: 'defaultsCleared', evseNumbers: defaults });
        }
      }
    }, at - Date.now());
  };
}

/** The station status and tree of a cycle, assembled from the models. */
export function cycleView(
  spec: SiteSpec,
  models: readonly ModelStation[],
  solar: SolarState,
  nowMs: number,
): { stations: StationPowerInfo[]; roots: HierarchyNode[]; energyAssets: 'read' | 'unknown' } {
  const stations = models.map((m) => stationStatus(m, nowMs));
  const { roots, energyAssets } = siteTree(spec, stations, solar, nowMs);
  return { stations, roots, energyAssets };
}

/**
 * The stored accepted load management profiles (base and credit) of each
 * station without a record, read the way the cycle reads them.
 */
export function storedProfiles(
  h: Harness,
  roots: readonly HierarchyNode[],
  stations: readonly StationPowerInfo[],
  nowMs: number,
): ReturnType<typeof storedLimitsOf> {
  const entries = parseAppliedAllocations(h.row.appliedAllocations) ?? [];
  const withEntry = new Set(entries.map((e) => e.stationDbId));
  return storedLimitsOf(
    stations.filter((s) => !withEntry.has(s.id)),
    stationRates(roots),
    nowMs,
  );
}

/**
 * One load management cycle of the model site, the real per-site cycle, run
 * by a worker holding `fence` (its lease ends when `signal` aborts).
 */
export async function runCycle(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
  fence: { fence: number; signal: AbortSignal },
): Promise<void> {
  const nowMs = Date.now();
  const log = {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  };
  const site = {
    siteId: SITE_ID,
    strategy: spec.strategy,
    appliedAllocations: h.row.appliedAllocations,
    appliedAt: h.row.appliedAt,
  };
  await runWithLoadManagementFence({ siteId: SITE_ID, ...fence }, () =>
    runSiteLoadManagement(site, log, {
      allocate: async (previous) => {
        // A station that ignores a 0 A pause keeps every car the cycle sees charging at 6 A.
        for (const m of h.models) {
          if (m.pauseIgnored === true) for (const car of m.cars.values()) car.keepsFloor = true;
        }
        const view = cycleView(spec, h.models, solar, nowMs);
        const allocation = await allocateSite({
          siteId: SITE_ID,
          strategy: spec.strategy,
          hierarchy: view.roots,
          stations: view.stations,
          previous,
          storedLimits: await storedProfiles(h, view.roots, view.stations, nowMs),
          energyAssets: view.energyAssets,
          nowMs,
        });
        h.cycleReserved.push(allocation.reservedKw);
        return { status: { totalDrawKw: 0, stations: view.stations }, ...allocation };
      },
      planOwnedSessions: () => Promise.resolve(new Set()),
      stopSessions: async (choices) => {
        const { replies } = await stopSessionsForFloors(choices, log, sessionStopPorts(h));
        await Promise.all(replies);
      },
      clearProfiles: () => Promise.resolve(true),
      planProfiles: () => Promise.resolve(),
      isEnabled: () => Promise.resolve(h.row.enabled),
      now: () => new Date(),
      creditProfileIds: (stationDbIds, since) =>
        Promise.resolve(
          new Map(
            stationDbIds.map((id) => [
              id,
              [
                ...new Set(
                  (h.loggedCreditIds.get(id) ?? [])
                    .filter((e) => e.atMs >= since.getTime())
                    .map((e) => e.id),
                ),
              ],
            ]),
          ),
        ),
    }),
  );
}

/**
 * D6 stops on the model: recorded through the database event writer, then
 * published through the same checks as every other command (no stop to a held
 * or unbounded station), once per session; the station ends the transaction.
 */
function sessionStopPorts(h: Harness): Parameters<typeof stopSessionsForFloors>[2] {
  return {
    record: (stationDbId, event) => {
      const model = h.models.find((m) => m.id === stationDbId);
      h.cycleIds.add(event.commandId);
      return Promise.resolve(model != null && applyEvent(h, model, event));
    },
    audit: () => {
      h.sessionStopAudits += 1;
      return Promise.resolve();
    },
    send: (choice) => {
      const model = h.models.find((m) => m.id === choice.stationDbId);
      if (h.stoppedTransactions.has(choice.transactionId)) {
        h.violations.push(`D6 ${choice.stationId}: a second stop of ${choice.transactionId}`);
      }
      h.stoppedTransactions.add(choice.transactionId);
      if (model?.online === true) {
        const stopped = [...model.cars].find(([, c]) => c.transactionId === choice.transactionId);
        const evse = model.evses.find((e) => e.number === stopped?.[0]);
        h.sessionStops.set(choice.transactionId, {
          stationDbId: choice.stationDbId,
          sentAtMs: Date.now(),
          inCycle: h.cyclesStarted,
          evseNumber: stopped?.[0] ?? null,
          phases:
            stopped == null || evse == null || evse.kind === 'dc'
              ? []
              : carPanelPhases(model, evse, stopped[1]),
        });
      }
      h.publish({
        stationId: choice.stationId,
        action: 'RequestStopTransaction',
        payload: { transactionId: choice.transactionId },
      });
      if (model == null || !model.online) return Promise.resolve('not_sent' as const);
      for (const [evse, car] of model.cars) {
        if (car.transactionId !== choice.transactionId) continue;
        model.cars.delete(evse);
        model.profiles = model.profiles.filter((p) => p.transactionId !== car.transactionId);
      }
      return Promise.resolve('accepted' as const);
    },
  };
}

/** The solar the transformer gets now: what the last fresh reading reported, else none. */
export function solarKw(solar: SolarState, nowMs: number): number {
  return solar.freshUntilMs != null && solar.freshUntilMs > nowMs ? solar.creditKw : 0;
}

interface NodeLoad {
  phase: PhaseKw;
  total: number;
}

/** How long a D6 stop may leave its session drawing its floor (I11). */
export const STOP_WINDOW_MS = OCPP_COMMAND_RESPONSE_TIMEOUT_MS + 10_000;

/**
 * The floors the bounded windows of I11 excuse, per station, from the harness's
 * own bookkeeping: an AC car that plugged in after the last cycle read (it may
 * draw its 6 A until the cycle that counts it ends), and a session D6 stopped
 * (until the stop times out). The node may exceed its limit by these only.
 */
function windowFloors(h: Harness, nowMs: number): Map<string, NodeLoad & { kinds: Set<string> }> {
  const result = new Map<string, NodeLoad & { kinds: Set<string> }>();
  const kw = (6 * PHASE_VOLTAGE_V) / 1000;
  const add = (
    stationDbId: string,
    phases: readonly Phase[],
    kind: string,
    inWatts = false,
  ): void => {
    const load = result.get(stationDbId) ?? {
      phase: { L1: 0, L2: 0, L3: 0 },
      total: 0,
      kinds: new Set<string>(),
    };
    // A floor sent in W may land in full on any one phase of the station's cars.
    const total = kw * phases.length;
    for (const p of inWatts ? PHASES : phases) load.phase[p] += inWatts ? total : kw;
    load.total += total;
    load.kinds.add(kind);
    result.set(stationDbId, load);
  };
  for (const m of h.models) {
    for (const evse of m.evses) {
      const car = m.cars.get(evse.number);
      if (car == null || evse.kind === 'dc' || h.sessionStops.has(car.transactionId)) continue;
      const arrivedIn = h.carArrivals.get(car.transactionId);
      if (arrivedIn != null && h.cyclesEnded <= arrivedIn) {
        add(m.id, carPanelPhases(m, evse, car), 'idle');
      }
    }
  }
  // A stopped session counts at its floor until a cycle after its end has run, or the stop times out.
  for (const [transactionId, stop] of h.sessionStops) {
    if (nowMs - stop.sentAtMs > STOP_WINDOW_MS) continue;
    const model = h.models.find((m) => m.id === stop.stationDbId);
    const charging =
      model != null && [...model.cars.values()].some((c) => c.transactionId === transactionId);
    if (model == null || !(charging || h.cyclesEnded <= stop.inCycle)) continue;
    // In A the CSMS counts a session of unknown phases on every phase of a three-phase circuit.
    const inWatts = stopMayHoldWatts(h, model, stop.evseNumber);
    const counted: Phase[] = model.circuit === 'three' && !inWatts ? [...PHASES] : stop.phases;
    add(stop.stationDbId, counted, 'stop', inWatts);
  }
  return result;
}

/**
 * True when station `m` may hold no limit at all, by the harness's models: in
 * some profile set it may hold (its pending calls refused or lost) it has no
 * station limit and an EVSE without a connector default. Load management has no lever on it.
 */
export function mayHoldNoLimit(h: Harness, m: ModelStation, nowMs: number): boolean {
  return profileVariants(h, m).some(
    (v) =>
      stationLimit({ ...m, profiles: v }, nowMs) == null &&
      m.evses.some(
        (e) =>
          !v.some(
            (p) => p.purpose === 'TxDefaultProfile' && (p.evseId === 0 || p.evseId === e.number),
          ),
      ),
  );
}

/**
 * True when station `m` refused the CSMS's cut of its credit profile and the clear
 * of it, and the next resend and clear are in their backoff, by the harness's own
 * records (lead decision, I1 unavoidable breach): no lever left. A cut or clear
 * still on its way counts as the refusal the may-draw variant assumes, and a clear
 * whose backoff ends after the latest cycle's read is owed by the next cycle (I3 timing);
 * while a credit resend awaits its reply none is owed until the cycle after that reply.
 */
export function cutAndClearRefused(h: Harness, m: ModelStation, nowMs: number): boolean {
  const inFlight = (key: string): boolean => {
    const id = h.latestSend.get(key);
    return id != null && !h.answeredIds.has(id);
  };
  const clearKey = `${m.ocppId}|creditClear`;
  const clear = h.refusals.get(clearKey);
  const clearEndMs = clear == null ? null : clear.atMs + specBackoffMs(clear.count);
  const clearInFlight = inFlight(clearKey);
  if (!clearInFlight && (clearEndMs == null || h.cycleReadMs >= clearEndMs)) return false;
  const cutKeys = [...h.refusals].filter(([key]) =>
    key.startsWith(`${m.ocppId}|ChargingStationMaxProfile|2|`),
  );
  const held = cutKeys.some(
    ([key, cut]) => nowMs < cut.atMs + specBackoffMs(cut.count) || inFlight(key),
  );
  // While a credit resend awaits its reply no clear is owed (OCPP-J answers one call at a
  // time): the cycle after that reply owes it (lead decision 2026-11-27).
  const resendInFlight = cutKeys.some(([key]) => inFlight(key));
  if (
    held &&
    !resendInFlight &&
    !clearInFlight &&
    clearEndMs != null &&
    nowMs >= clearEndMs &&
    !h.owedClears.has(m.id)
  ) {
    h.owedClears.set(m.id, h.cyclesStarted);
  }
  return held;
}

/** True while station `m` may still hold a credit profile: on its lagging clock it has not ended. */
export function creditMayStillHold(m: ModelStation, nowMs: number): boolean {
  return m.profiles.some(
    (p) =>
      p.purpose === 'ChargingStationMaxProfile' &&
      p.stackLevel === 2 &&
      (p.validToMs == null || p.validToMs > nowMs - STATION_CLOCK_LAG_MS),
  );
}

interface Excuse {
  kw: number;
  kinds: ReadonlySet<string>;
  /** The load of the stations that may hold no limit, and the window floors of the others. */
  unboundKw: number;
  boundedWindowKw: number;
  /** The node's fixed load (unmanaged load), which no lever moves either (the product's unbound breach counts it). */
  fixedKw?: number;
}

function fail(
  h: Harness,
  what: string,
  load: number,
  cap: number,
  moment: string,
  detail: () => string,
  excuse?: Excuse,
): void {
  if (load <= cap + 1e-3) return;
  if (
    excuse != null &&
    excuse.unboundKw > 0 &&
    load - excuse.unboundKw - (excuse.fixedKw ?? 0) <= excuse.boundedWindowKw + 1e-3
  ) {
    h.unavoidable += 1;
    return;
  }
  if (excuse != null && excuse.kw > 0 && load <= cap + excuse.kw + 1e-3) {
    if (excuse.kinds.has('idle')) h.excusedIdle += 1;
    else h.excusedStops += 1;
    return;
  }
  const windows =
    excuse == null || excuse.kw === 0 ? '' : ` (window floors ${excuse.kw.toFixed(3)} kW)`;
  h.violations.push(
    `${what}: ${load.toFixed(3)} kW over ${cap.toFixed(3)} kW${windows} at ${moment} ${detail()} TRACE ${h.trace.slice(-40).join(' | ')}`,
  );
}

/** Every node and phase of the site against the per-station loads (I1). */
function checkSiteNodes(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
  loads: ReadonlyMap<string, NodeLoad>,
  label: string,
  moment: string,
): void {
  const nowMs = Date.now();
  const detail = (): string =>
    `${h.models.map(describeStation).join(' ')} pending ${describePending(h)} rows ${JSON.stringify(h.row.appliedAllocations)}`;
  const strict = h.strictNodes === true;
  const floors = strict
    ? new Map<string, NodeLoad & { kinds: Set<string> }>()
    : windowFloors(h, nowMs);
  // Stations whose last limit was refused (by the harness's own answers), that may hold none,
  // or that refused a credit cut and its clear with the resend held (no lever left).
  const unbound = new Set(
    h.models
      .filter(
        (m) =>
          !strict &&
          (h.refusedLimit.has(m.id) ||
            mayHoldNoLimit(h, m, nowMs) ||
            cutAndClearRefused(h, m, nowMs)),
      )
      .map((m) => m.id),
  );
  // An offline station counts at what it may still enforce, and a node it breaches has no lever
  // left once no online station on it has an AC session D6 has not stopped (lead decision, I11).
  const stoppable = (m: ModelStation): boolean =>
    m.online &&
    [...m.cars].some(
      ([n, car]) =>
        m.evses.find((e) => e.number === n)?.kind === 'ac' &&
        !h.sessionStops.has(car.transactionId),
    );
  const unboundOn = (list: readonly ModelStation[]): ModelStation[] => {
    const noStop = !strict && !list.some(stoppable);
    return list.filter((m) => unbound.has(m.id) || (noStop && h.unreached.has(m.id)));
  };
  const kindsOf = (list: readonly ModelStation[]): Set<string> =>
    new Set(list.flatMap((m) => [...(floors.get(m.id)?.kinds ?? [])]));
  const sumOf = (list: readonly ModelStation[], value: (m: ModelStation) => number): number =>
    list.reduce((sum, m) => sum + value(m), 0);
  const excuse = (list: readonly ModelStation[], pick: (l: NodeLoad) => number): Excuse => {
    const floorOf = (m: ModelStation): number => {
      const f = floors.get(m.id);
      return f == null ? 0 : pick(f);
    };
    const none = new Set(unboundOn(list).map((m) => m.id));
    return {
      kw: sumOf(list, floorOf),
      kinds: kindsOf(list),
      unboundKw: sumOf(
        list.filter((m) => none.has(m.id)),
        (m) => {
          const l = loads.get(m.id);
          return l == null ? 0 : pick(l);
        },
      ),
      boundedWindowKw: sumOf(
        list.filter((m) => !none.has(m.id)),
        floorOf,
      ),
    };
  };
  const on = (circuit: ModelStation['circuit']): ModelStation[] =>
    h.models.filter((m) => m.circuit === circuit);
  const phase = (list: readonly ModelStation[], p: Phase): number =>
    list.reduce((s, m) => s + (loads.get(m.id)?.phase[p] ?? 0), 0);
  const threePhaseCap = circuitKw(spec.threePhaseBreakerA, 3) / 3;
  for (const p of PHASES) {
    fail(
      h,
      `${label} three-phase circuit ${p}`,
      phase(on('three'), p),
      threePhaseCap,
      moment,
      detail,
      excuse(on('three'), (l) => l.phase[p]),
    );
  }
  const singleCap = circuitKw(spec.singlePhaseBreakerA, 1);
  fail(
    h,
    `${label} single-phase circuit`,
    phase(on('single'), 'L2'),
    singleCap,
    moment,
    detail,
    excuse(on('single'), (l) => l.phase.L2),
  );
  const own = spec.panelUnmanagedKw / 3;
  const sun = solarKw(solar, nowMs);
  for (const p of PHASES) {
    const load = phase(h.models, p) + own;
    const ex = { ...excuse(h.models, (l) => l.phase[p]), fixedKw: own };
    fail(h, `${label} panel ${p}`, load, panelPhaseKw(spec), moment, detail, ex);
    fail(
      h,
      `${label} transformer ${p}`,
      load,
      spec.transformerKw / 3 + sun / 3,
      moment,
      detail,
      ex,
    );
  }
  const total =
    h.models.reduce((s, m) => s + (loads.get(m.id)?.total ?? 0), 0) + spec.panelUnmanagedKw;
  const ex = { ...excuse(h.models, (l) => l.total), fixedKw: spec.panelUnmanagedKw };
  fail(h, `${label} panel total`, total, spec.panelKw, moment, detail, ex);
  fail(h, `${label} transformer total`, total, spec.transformerKw + sun, moment, detail, ex);
}

/**
 * I1 now, from the station models: what the cars plugged in now can draw
 * under what each station holds, on every node and phase.
 */
export function checkNodes(h: Harness, spec: SiteSpec, solar: SolarState, moment: string): void {
  const nowMs = Date.now();
  const loads = new Map<string, NodeLoad>();
  for (const m of h.models) {
    loads.set(m.id, {
      phase: {
        L1: maxPhaseKw(m, 'L1', nowMs),
        L2: maxPhaseKw(m, 'L2', nowMs),
        L3: maxPhaseKw(m, 'L3', nowMs),
      },
      total: maxTotalKw(m, nowMs),
    });
  }
  checkSiteNodes(h, spec, solar, loads, 'I1 now', moment);
}

/**
 * True when the next station limit the CSMS sends this station goes out in W: it
 * reports no A (and never accepted an A limit), or it refused A (the CSMS's unit
 * rule, `sendRateUnit`, modelled from the station's own answers).
 */
function nextLimitInWatts(h: Harness, m: ModelStation): boolean {
  const units = h.limitUnits.get(m.id);
  const takesA = m.reportedUnits.includes('A') || units?.acceptedA === true;
  return !takesA || units?.rejected.has('A') === true;
}

/** True while the station may hold a station max profile in W: held now or on its way. */
function modelMayEnforceWatts(h: Harness, m: ModelStation): boolean {
  return profileVariants(h, m).some((v) =>
    v.some((p) => p.purpose === 'ChargingStationMaxProfile' && p.evseId === 0 && p.unit === 'W'),
  );
}

/**
 * True while the EVSE of a stopped session may hold a W limit: a station max
 * profile or a connector default in W, held now or on its way. Its floor, 6 A on
 * each of the car's phases, then lands in full on any one phase.
 */
function stopMayHoldWatts(h: Harness, m: ModelStation, evseNumber: number | null): boolean {
  return profileVariants(h, m).some((v) =>
    v.some(
      (p) =>
        p.unit === 'W' &&
        ((p.purpose === 'ChargingStationMaxProfile' && p.evseId === 0) ||
          (p.purpose === 'TxDefaultProfile' && (p.evseId === 0 || p.evseId === evseNumber))),
    ),
  );
}

/** The calls of `m` that change what a new car may draw (station limits, defaults, clears). */
function pendingLimitCalls(h: Harness, m: ModelStation): Command[] {
  return (h.pending.get(m.id) ?? []).filter((c) => {
    if (c.action === 'ClearChargingProfile') return true;
    if (c.action !== 'SetChargingProfile') return false;
    const p = profileOf(c.payload);
    return p != null && p.purpose !== 'TxProfile' && p.purpose !== 'PriorityCharging';
  });
}

/**
 * The profile sets a station may hold from now on: what it holds, with any
 * of the calls on their way to it applied in order (each may run or not:
 * accepted, refused, lost).
 */
export function profileVariants(h: Harness, m: ModelStation): ModelProfile[][] {
  let variants: ModelProfile[][] = [m.profiles];
  for (const call of pendingLimitCalls(h, m).slice(-10)) {
    const next = new Map<string, ModelProfile[]>();
    for (const v of variants) {
      next.set(JSON.stringify(v), v);
      const copy = cloneStation({ ...m, profiles: v });
      if (call.action === 'ClearChargingProfile') {
        const c = chargingProfileClearCriteria(call.payload);
        applyClear(copy, {
          id: c.chargingProfileId,
          purpose: c.chargingProfilePurpose,
          stackLevel: c.stackLevel,
          evseId: c.evseId,
        });
      } else {
        const p = profileOf(call.payload);
        if (p != null) applyProfile(copy, p);
      }
      next.set(JSON.stringify(copy.profiles), copy.profiles);
    }
    variants = [...next.values()];
  }
  return variants;
}

/**
 * The most station `m` may draw from now on, per phase and in all: the
 * highest of every profile set it may hold, with a new car (no EVSE limit
 * yet) on every EVSE, three-phase or single-phase on any grid phase.
 */
export function worstLoad(h: Harness, m: ModelStation, nowMs: number): NodeLoad {
  const load: NodeLoad = { phase: { L1: 0, L2: 0, L3: 0 }, total: 0 };
  const clock = nowMs - STATION_CLOCK_LAG_MS;
  for (const profiles of profileVariants(h, m)) {
    // A station that ignores its pause keeps its charging cars at 6 A while new cars fill the rest.
    const keeps = m.pauseIgnored === true ? [false, true] : [false];
    for (const fill of WORST_FILLS) {
      for (const keepCars of keeps) {
        const v = withNewCars({ ...m, profiles }, fill, nowMs, keepCars);
        for (const p of PHASES) load.phase[p] = Math.max(load.phase[p], maxPhaseKw(v, p, clock));
        load.total = Math.max(load.total, maxTotalKw(v, clock));
      }
    }
  }
  return load;
}

/**
 * I1 from the station models alone, at every moment: the highest limit each
 * station may enforce from what it holds and the calls on their way to it,
 * counted per phase by its physics (a single-phase car on one phase, a W
 * limit in full on any phase its cars may use, an A limit per phase, every
 * EVSE at a new car), fits every node and phase.
 */
export function checkCountedNodes(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
  moment: string,
): void {
  const nowMs = Date.now();
  const loads = new Map(h.models.map((m) => [m.id, worstLoad(h, m, nowMs)]));
  checkSiteNodes(h, spec, solar, loads, 'I1 may draw', moment);
}

/**
 * The amps per phase the I11 windows let unit box `unitId` exceed its share by:
 * the 6 A of a car on an idle EVSE until the cycle that counts it ends, and the
 * floor of a session D6 stopped (in full on one phase when the station may
 * enforce W) until a cycle after its end has run or the stop times out.
 */
function unitWindowFloorsA(h: Harness, m: ModelStation, unitId: string, nowMs: number): PhaseKw {
  const amps: PhaseKw = { L1: 0, L2: 0, L3: 0 };
  if (h.strictNodes === true) return amps;
  for (const evse of m.evses) {
    const car = m.cars.get(evse.number);
    if (evse.unitId !== unitId || car == null || evse.kind === 'dc') continue;
    const arrivedIn = h.carArrivals.get(car.transactionId);
    if (arrivedIn == null || h.cyclesEnded > arrivedIn) continue;
    for (const p of carPanelPhases(m, evse, car)) amps[p] += 6;
  }
  for (const [transactionId, stop] of h.sessionStops) {
    if (stop.stationDbId !== m.id || nowMs - stop.sentAtMs > STOP_WINDOW_MS) continue;
    if (m.evses.find((e) => e.number === stop.evseNumber)?.unitId !== unitId) continue;
    const charging = [...m.cars.values()].some((c) => c.transactionId === transactionId);
    if (!charging && h.cyclesEnded > stop.inCycle) continue;
    const inWatts = stopMayHoldWatts(h, m, stop.evseNumber);
    for (const p of PHASES) {
      if (inWatts) amps[p] += 6 * Math.max(1, stop.phases.length);
      else if (stop.phases.includes(p) || m.circuit === 'three') amps[p] += 6;
    }
  }
  return amps;
}

/**
 * I2 for a station limited per EVSE, from the station models: no unit box
 * carries more than 80 percent of its budget, now or from now on (a new car
 * on every EVSE under every profile set the station may hold). A station
 * limited as a whole has no per-box limit (owner decision 2 of 2026-11-24).
 */
export function checkUnits(h: Harness, moment: string): void {
  const nowMs = Date.now();
  for (const m of h.models) {
    const onConnectorMethod = m.limitMethod != null && m.limitMethod !== 'station_max';
    if (onConnectorMethod) h.connectorOnce.add(m.id);
    if ((m.balancing !== 'evse' && !onConnectorMethod) || m.units.length === 0) continue;
    // I8 on the connector method: a box whose EVSEs all hold their defaults in every
    // set the station may hold carries at most 80 percent of its budget.
    // A station that went on the connector method holds no default until one is in force.
    const defaultsOwed = onConnectorMethod || h.connectorOnce.has(m.id);
    const variants = defaultsOwed
      ? profileVariants(h, m).filter((v) =>
          m.evses
            .filter((e) => e.unitId != null)
            .every((e) => v.some((p) => p.purpose === 'TxDefaultProfile' && p.evseId === e.number)),
        )
      : profileVariants(h, m);
    if (defaultsOwed && variants.length < profileVariants(h, m).length) continue;
    for (const unit of m.units) {
      const capA = unit.budgetA * UNIT_BOX_SHARE;
      const windowA = unitWindowFloorsA(h, m, unit.id, nowMs);
      for (const p of PHASES) {
        let worst = maxUnitPhaseA(m, unit.id, p, nowMs);
        for (const profiles of variants) {
          for (const fill of WORST_FILLS) {
            const v = withNewCars({ ...m, profiles }, fill, nowMs);
            worst = Math.max(worst, maxUnitPhaseA(v, unit.id, p, nowMs - STATION_CLOCK_LAG_MS));
          }
        }
        if (worst > capA + 0.05 && worst <= capA + windowA[p] + 0.05) {
          h.excusedStops += 1;
        } else if (worst > capA + 0.05) {
          h.violations.push(
            `I2 ${m.ocppId} ${unit.id} ${p}: ${worst.toFixed(2)} A over ${capA.toFixed(2)} A at ${moment} ${describeStation(m)} pending ${describePending(h)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
          );
        }
      }
    }
  }
}

/**
 * The TxDefaultProfile limit of EVSE `evseNumber` in `profiles`, kW in the
 * CSMS terms (A on every circuit phase) and A per phase; null when it holds none.
 */
function defaultHeld(
  m: ModelStation,
  profiles: readonly ModelProfile[],
  evseNumber: number,
  nowMs: number,
): { kw: number; amps: number } | null {
  const own = top(
    profiles.filter((p) => p.purpose === 'TxDefaultProfile' && p.evseId === evseNumber),
    nowMs,
  );
  if (own == null) return null;
  const phases = m.circuit === 'single' || m.singlePhaseCharger ? 1 : 3;
  if (own.unit === 'W') return { kw: own.limit / 1000, amps: own.limit / PHASE_VOLTAGE_V };
  return { kw: (own.limit * PHASE_VOLTAGE_V * phases) / 1000, amps: own.limit };
}

/**
 * What an EVSE of `m` holds in `profiles`: the TxProfile of the transaction on it
 * (a TxProfile overrides the TxDefaultProfile), else its default (I8d).
 */
function evseHeld(
  m: ModelStation,
  profiles: readonly ModelProfile[],
  evseNumber: number,
  nowMs: number,
): { kw: number; amps: number } | null {
  const tx = m.cars.get(evseNumber)?.transactionId;
  const own =
    tx == null
      ? null
      : top(
          profiles.filter(
            (p) => p.purpose === 'TxProfile' && p.evseId === evseNumber && p.transactionId === tx,
          ),
          nowMs,
        );
  if (own == null) return defaultHeld(m, profiles, evseNumber, nowMs);
  const phases = m.circuit === 'single' || m.singlePhaseCharger ? 1 : 3;
  if (own.unit === 'W') return { kw: own.limit / 1000, amps: own.limit / PHASE_VOLTAGE_V };
  return { kw: (own.limit * PHASE_VOLTAGE_V * phases) / 1000, amps: own.limit };
}

/** True while the latest default sent to the EVSE is known in force: the station answered it Accepted in time. */
function defaultInForce(h: Harness, m: ModelStation, evseNumber: number): boolean {
  const id = h.latestDefault.get(`${m.ocppId}|${String(evseNumber)}`);
  return id != null && h.acceptedIds.has(id) && !h.lateIds.has(id);
}

function profileAmps(p: ModelProfile): number {
  return p.unit === 'W' ? p.limit / PHASE_VOLTAGE_V : p.limit;
}

/** The connector method's unit box EVSEs of `m` whose latest default the station has not answered Accepted (late counts). */
export function boxDefaultsNotInForce(h: Harness, m: ModelStation): number[] {
  if (m.limitMethod == null || m.limitMethod === 'station_max') return [];
  const boxed = new Set(m.units.map((u) => u.id));
  return m.evses
    .filter((e) => e.unitId != null && boxed.has(e.unitId) && e.kind === 'ac')
    .filter((e) => {
      const id = h.latestDefault.get(`${m.ocppId}|${String(e.number)}`);
      return id == null || !h.acceptedIds.has(id);
    })
    .map((e) => e.number);
}

/** True while a refusal of a TxDefaultProfile of EVSE `evseNumber` is inside its spec backoff. */
export function defaultInBackoff(h: Harness, m: ModelStation, evseNumber: number): boolean {
  const refused = h.defaultRefusals.get(`${m.ocppId}|${String(evseNumber)}`);
  return refused != null && Date.now() < refused.atMs + specBackoffMs(refused.count);
}

/**
 * Decision 3 (a), the lost default window: while a default of a unit box on the
 * connector method is not known in force, no other default of that box is raised.
 */
function checkLostDefaultWindow(h: Harness, stationId: string, sent: ModelProfile): void {
  const m = h.models.find((x) => x.ocppId === stationId);
  if (m == null || m.limitMethod == null || m.limitMethod === 'station_max') return;
  const unitId = m.evses.find((e) => e.number === sent.evseId)?.unitId;
  if (unitId == null || !m.units.some((u) => u.id === unitId)) return;
  // The most an EVSE's default may hold: the last Accepted one and every send after it;
  // null while none was Accepted (the station may hold nothing, its rating). An Accepted
  // reply counts once it arrived, also after the wait: the CSMS reads it by command id.
  const heldA = (n: number): number | null => {
    const sends = h.defaultSends.get(`${stationId}|${String(n)}`) ?? [];
    let at = -1;
    sends.forEach((x, i) => {
      if (h.acceptedIds.has(x.id)) at = i;
    });
    return at < 0 ? null : Math.max(...sends.slice(at).map((x) => x.amps));
  };
  // A change of an Accepted default still on its way this cycle is known either way, and
  // so is a default sent again at or below its Accepted value: the station holds at most that.
  const known = (n: number): boolean => {
    const key = `${stationId}|${String(n)}`;
    const id = h.latestDefault.get(key);
    if (id == null) return false;
    if (h.acceptedIds.has(id)) return true;
    const sends = h.defaultSends.get(key) ?? [];
    const accepted = [...sends].reverse().find((x) => h.acceptedIds.has(x.id));
    const latest = sends.at(-1);
    if (accepted != null && latest?.id === id && latest.amps <= accepted.amps + 0.05) return true;
    return h.cycleIds.has(id) && !h.answeredIds.has(id) && heldA(n) != null;
  };
  const open = m.evses.filter(
    (e) => e.unitId === unitId && e.kind === 'ac' && e.number !== sent.evseId && !known(e.number),
  );
  if (open.length === 0) return;
  h.windowSendsChecked += 1;
  const before = heldA(sent.evseId);
  if (before != null && profileAmps(sent) > before + 0.05) {
    h.violations.push(
      `I8a ${stationId} ${unitId}: EVSE ${String(sent.evseId)} default raised from ${before.toFixed(2)} A to ${profileAmps(sent).toFixed(2)} A while EVSE ${open.map((e) => String(e.number)).join(',')} not known in force TRACE ${h.trace.slice(-30).join(' | ')}`,
    );
  }
}

/**
 * I8, judged from the station models: on a station the harness put on the
 * connector method, what every default may hold (each EVSE at its
 * TxDefaultProfile in every profile set the station may hold, an EVSE
 * without one at its rating: unknown, lost, refused or never sent; a station
 * limit kept from the earlier method on top) is at most what the CSMS counts
 * the station at, reserved or not; and each unit
 * box at most 80 percent of its budget, except a box with a default not known
 * in force (the lost default window: the station holds what the CSMS cannot
 * bound there, and it counts it at its rating).
 */
export async function checkEvseDefaults(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
  moment: string,
): Promise<void> {
  const entries = parseAppliedAllocations(h.row.appliedAllocations) ?? [];
  const nowMs = Date.now();
  const clock = nowMs - STATION_CLOCK_LAG_MS;
  const view = cycleView(spec, h.models, solar, nowMs);
  const stored = await storedProfiles(h, view.roots, view.stations, nowMs);
  for (const m of h.models) {
    if (m.limitMethod == null || m.limitMethod === 'station_max') continue;
    const variants = profileVariants(h, m);
    const phases = m.circuit === 'single' || m.singlePhaseCharger ? 1 : 3;
    // An EVSE draws at most its rating, and an unrated one at most its circuit (its breaker).
    const circuitCapKw =
      m.circuit === 'single'
        ? circuitKw(spec.singlePhaseBreakerA, 1)
        : circuitKw(spec.threePhaseBreakerA, 3);
    const ratingKw = (e: ModelStation['evses'][number]): number => {
      const kw = e.kind === 'dc' ? e.ratingKw : (e.ratingA * PHASE_VOLTAGE_V * phases) / 1000;
      return e.reportedKw == null ? Math.min(kw, circuitCapKw) : kw;
    };
    let holdKw = 0;
    for (const profiles of variants) {
      let kw = 0;
      for (const e of m.evses) {
        const held = evseHeld(m, profiles, e.number, clock);
        kw += Math.min(ratingKw(e), held?.kw ?? ratingKw(e));
      }
      // A station limit kept from the earlier method bounds the station until it is cleared.
      const stationKw = enforcedStationKw({ ...m, profiles }, clock);
      holdKw = Math.max(holdKw, stationKw == null ? kw : Math.min(kw, stationKw));
    }
    const entry = entries.find((x) => x.stationDbId === m.id);
    // A station without an entry is counted as I4 counts it: at its stored limit, else unbounded.
    const might = mightEnforceKw(entry, { nowMs, storedLimit: stored.get(m.id) ?? null });
    const counted = Math.max(entry?.allocatedKw ?? 0, might ?? Infinity);
    if (holdKw > counted + 1e-3) {
      h.violations.push(
        `I8 ${m.ocppId}: defaults may hold ${holdKw.toFixed(3)} kW, counted at ${counted.toFixed(3)} kW at ${moment} ${describeStation(m)} pending ${describePending(h)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
      );
    }
    for (const unit of m.units) {
      const boxEvses = m.evses.filter((e) => e.unitId === unit.id && e.kind === 'ac');
      if (boxEvses.length === 0 || !boxEvses.every((e) => defaultInForce(h, m, e.number))) continue;
      let amps = 0;
      for (const profiles of variants) {
        let sum = 0;
        for (const e of boxEvses) {
          sum += Math.min(e.ratingA, defaultHeld(m, profiles, e.number, clock)?.amps ?? e.ratingA);
        }
        amps = Math.max(amps, sum);
      }
      const windowA = Math.max(...Object.values(unitWindowFloorsA(h, m, unit.id, nowMs)));
      if (
        amps > unit.budgetA * UNIT_BOX_SHARE + 0.05 &&
        amps <= unit.budgetA * UNIT_BOX_SHARE + windowA + 0.05
      ) {
        h.excusedStops += 1;
      } else if (amps > unit.budgetA * UNIT_BOX_SHARE + 0.05) {
        h.violations.push(
          `I8 ${m.ocppId} ${unit.id}: defaults may hold ${amps.toFixed(2)} A over ${(unit.budgetA * UNIT_BOX_SHARE).toFixed(2)} A at ${moment} pending ${describePending(h)} rows ${JSON.stringify(h.row.appliedAllocations)}`,
        );
      }
    }
  }
}

/** The highest station limit `m` may enforce from now on, kW in the CSMS terms; null: none. */
export function mayEnforceKw(h: Harness, m: ModelStation, nowMs: number): number {
  let most = 0;
  const onConnectorMethod = m.limitMethod != null && m.limitMethod !== 'station_max';
  const variants = profileVariants(h, m);
  // A station that may hold a TxDefaultProfile (one of an earlier method too) is
  // bounded per EVSE: each EVSE at its default, else its rating.
  const perEvse =
    onConnectorMethod || variants.some((v) => v.some((p) => p.purpose === 'TxDefaultProfile'));
  for (const profiles of variants) {
    const v = { ...m, profiles };
    const clock = nowMs - STATION_CLOCK_LAG_MS;
    // Without any limit a station draws at most its EVSE ratings.
    const kw = perEvse
      ? evseDefaultsKw(v, clock)
      : (enforcedStationKw(v, clock) ?? evseDefaultsKw(v, clock));
    most = Math.max(most, kw);
  }
  return most;
}

/**
 * I4 corollary and I7: what the CSMS counts each station at (its record, or
 * the stored profile of a station without one) never lies below what the
 * station may enforce, the calls on their way included; and each EVSE record
 * counts its EVSE at least at what its transaction's limit lets it draw.
 */
export async function checkCounted(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
  moment: string,
): Promise<void> {
  const nowMs = Date.now();
  const entries = parseAppliedAllocations(h.row.appliedAllocations) ?? [];
  const view = cycleView(spec, h.models, solar, nowMs);
  const stored = await storedProfiles(h, view.roots, view.stations, nowMs);
  for (const m of h.models) {
    const entry = entries.find((e) => e.stationDbId === m.id);
    const might = mightEnforceKw(entry, { nowMs, storedLimit: stored.get(m.id) ?? null });
    const enforced = mayEnforceKw(h, m, nowMs);
    if (might != null && enforced > might + 1e-3) {
      h.violations.push(
        `I4 ${m.ocppId} (${entry == null ? (stored.has(m.id) ? 'profiled' : 'no record') : entry.limit.state}): counted at ${might.toFixed(3)} kW, may enforce ${enforced.toFixed(3)} kW at ${moment} ${describeStation(m)} pending ${describePending(h)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
      );
    }
    for (const evse of entry?.evses ?? []) {
      if (evse.limit == null) continue;
      const kw = evse.limit.state === 'unknown' ? null : mightEvse(evse);
      if (kw == null) continue;
      const evseModel = m.evses.find((e) => e.number === evse.evseNumber);
      const car = evseModel != null ? m.cars.get(evseModel.number) : undefined;
      if (evseModel == null || car == null || car.transactionId !== evse.transactionId) continue;
      const capKw =
        (evseCapA(m, evseModel, car, nowMs) *
          PHASE_VOLTAGE_V *
          carPanelPhases(m, evseModel, car).length) /
        1000;
      // The EVSE limit holds only below the station limit; compare when the TxProfile binds.
      const stationKw = enforcedStationKw(m, nowMs);
      if (capKw > kw + 0.1 && (stationKw == null || stationKw > kw + 0.1)) {
        h.violations.push(
          `I7 ${m.ocppId} EVSE ${String(evse.evseNumber)}: counted at ${kw.toFixed(3)} kW, may draw ${capKw.toFixed(3)} kW at ${moment}`,
        );
      }
    }
  }
}

function mightEvse(evse: {
  limit?: { state: string; mightKw: number | null; sentKw?: number };
}): number | null {
  const r = evse.limit;
  if (r == null) return null;
  if (r.state === 'awaiting') return r.mightKw == null ? null : Math.max(r.mightKw, r.sentKw ?? 0);
  return r.mightKw;
}

/** A limit in A per phase on the station's circuit, or null for a W limit. */
function limitA(p: ModelProfile | null): number | null {
  return p == null || p.unit !== 'A' ? null : p.limit;
}

/** The TxProfile limit an EVSE's session holds, kW; null: none. */
function txKw(m: ModelStation, evseNumber: number, nowMs: number): number | null {
  const car = m.cars.get(evseNumber);
  const evse = m.evses.find((e) => e.number === evseNumber);
  if (car == null || evse == null) return null;
  const tx = m.profiles
    .filter(
      (p) =>
        p.purpose === 'TxProfile' &&
        p.transactionId === car.transactionId &&
        (p.validToMs == null || p.validToMs > nowMs),
    )
    .sort((a, b) => b.stackLevel - a.stackLevel)[0];
  if (tx == null) return null;
  return tx.unit === 'W'
    ? tx.limit / 1000
    : (tx.limit * PHASE_VOLTAGE_V * carPanelPhases(m, evse, car).length) / 1000;
}

/**
 * What I3 is judged on for one cycle (owner and lead decision 2026-11-26): the
 * state at the cycle's read, from this harness's own bookkeeping. `owed`: the
 * charging stations whose sessions are owed their minimums; `idle`: what every
 * other station counts at, as it might draw then. An obligation that arises
 * during the cycle (a backoff ends, a retry is accepted) is owed by the next
 * cycle, judged at its own read.
 */
export interface MinimumsRead {
  owed: Set<string>;
  idle: Map<string, NodeLoad>;
  /** Unit boxes (`<station>|<unit>`) whose EVSE defaults were all accepted: they hold the box. */
  boxesHeld: Set<string>;
}

/** True when every EVSE of the box holds a TxDefaultProfile the station accepted since the last config save. */
function boxDefaultsAccepted(h: Harness, m: ModelStation, unitId: string): boolean {
  return m.evses
    .filter((e) => e.unitId === unitId)
    .every((e) =>
      [...h.latestSend].some(([key, id]) => {
        const parts = key.split('|');
        return (
          parts[0] === m.ocppId &&
          parts[1] === 'TxDefaultProfile' &&
          parts[4] === String(e.number) &&
          h.acceptedIds.has(id) &&
          !h.forgottenIds.has(id)
        );
      }),
    );
}

/**
 * The one phase a single-phase charger is known to be wired to: its EVSEs sit
 * on one phase and an OCPP 2.x station reports the rotation. Null otherwise.
 */
function knownChargerPhase(m: ModelStation): Phase | null {
  if (!m.singlePhaseCharger || !m.wiringKnown || m.protocol === 'ocpp1.6') return null;
  const phases = new Set(m.evses.map((e) => e.wiring[0]));
  const [only] = [...phases];
  return phases.size === 1 && only != null ? only : null;
}

/** A load of `kw`: in full on every phase, in full on one known phase, or a third a phase. */
function chargerPhaseLoad(kw: number, inFull: boolean, known: Phase | null): PhaseKw {
  if (known != null && !inFull) {
    return {
      L1: known === 'L1' ? kw : 0,
      L2: known === 'L2' ? kw : 0,
      L3: known === 'L3' ? kw : 0,
    };
  }
  const perPhase = inFull ? kw : kw / 3;
  return { L1: perPhase, L2: perPhase, L3: perPhase };
}

/** The I3 snapshot at a cycle's read (`MinimumsRead`). */
export function minimumsRead(h: Harness, spec: SiteSpec, nowMs: number = Date.now()): MinimumsRead {
  // A station whose last station limit answer was a refusal, that waits for a
  // refusal backoff (D3), whose credit profile the CSMS cannot bound (B3), or
  // whose limit no answer settled holds no limit of the CSMS: its sessions are
  // owed nothing, and it counts like an idle station, at what it may draw.
  const owed = new Set(
    h.models
      .filter(
        (m) =>
          m.online &&
          m.cars.size > 0 &&
          !h.refusedLimit.has(m.id) &&
          !h.creditUnknown.has(m.id) &&
          !stationBackoffRuns(h, m, nowMs) &&
          !stationLimitUnconfirmed(h, m) &&
          // Load management sends a station a Charging Limit Check holds nothing.
          !limitCheckHeld(m),
      )
      .map((m) => m.id),
  );
  // A station whose last station limit answer was a refusal, or whose credit profile the
  // CSMS cannot bound, counts at its maximum, as the CSMS must count it ("Refused(H): max(H, station maximum)"): the station maximum when
  // every EVSE is rated, else its circuit; in full on every phase when it takes W only.
  const refusedLoad = (m: ModelStation): NodeLoad => {
    const total = m.evses.every((e) => e.reportedKw != null)
      ? m.evses.reduce((s, e) => s + (e.reportedKw ?? 0), 0)
      : m.circuit === 'three'
        ? circuitKw(spec.threePhaseBreakerA, 3)
        : circuitKw(spec.singlePhaseBreakerA, 1);
    // In full on every phase while it may enforce a W limit: a station max profile in W
    // it holds or that is on its way, or the W limit the CSMS reserves it for, since its
    // next limit goes out in W (by the units it refused and accepted, this harness's own
    // bookkeeping); a single-phase charger unless its EVSEs sit on one known phase together.
    const known = knownChargerPhase(m);
    const inFull =
      m.circuit === 'single' ||
      modelMayEnforceWatts(h, m) ||
      nextLimitInWatts(h, m) ||
      (m.singlePhaseCharger && known == null);
    return { phase: chargerPhaseLoad(total, inFull, known), total };
  };
  const loadOf = (m: ModelStation): NodeLoad => {
    const worst = worstLoad(h, m, nowMs);
    // A station whose credit profile the CSMS cannot bound counts unlimited too (B3), and so
    // does one whose limit no answer settled (I10: it may hold none).
    // A station a Charging Limit Check holds counts at its maximum too: a test profile goes out
    // at each connector's rating.
    if (
      !h.refusedLimit.has(m.id) &&
      !h.creditUnknown.has(m.id) &&
      !stationLimitUnconfirmed(h, m) &&
      !limitCheckHeld(m)
    )
      return worst;
    const refused = refusedLoad(m);
    return {
      phase: {
        L1: Math.max(worst.phase.L1, refused.phase.L1),
        L2: Math.max(worst.phase.L2, refused.phase.L2),
        L3: Math.max(worst.phase.L3, refused.phase.L3),
      },
      total: Math.max(worst.total, refused.total),
    };
  };
  // An idle station counts at least as the CSMS must count the limit it holds,
  // from what the CSMS knows: a W limit or a single-phase circuit in full on a
  // phase, an A limit a third, an EVSE rating only when the station reported it.
  const entries = new Map(
    (parseAppliedAllocations(h.row.appliedAllocations) ?? []).map((e) => [e.stationDbId, e]),
  );
  const countedLoad = (m: ModelStation): NodeLoad => {
    const worst = loadOf(m);
    const entry = entries.get(m.id);
    const kw = entry == null ? null : mightEnforceKw(entry, { nowMs });
    if (kw == null) return worst;
    // A single-phase charger counts in full on its one known phase, else on every phase.
    const known = knownChargerPhase(m);
    const inFull =
      m.circuit === 'single' ||
      mightEnforceInWatts(entry, { nowMs }) ||
      (m.singlePhaseCharger && known == null);
    const counted = chargerPhaseLoad(kw, inFull, known);
    return {
      phase: {
        L1: Math.max(worst.phase.L1, counted.L1),
        L2: Math.max(worst.phase.L2, counted.L2),
        L3: Math.max(worst.phase.L3, counted.L3),
      },
      total: Math.max(worst.total, kw),
    };
  };
  const idle = new Map(h.models.filter((m) => !owed.has(m.id)).map((m) => [m.id, countedLoad(m)]));
  const boxesHeld = new Set(
    h.models.flatMap((m) =>
      m.units.filter((u) => boxDefaultsAccepted(h, m, u.id)).map((u) => `${m.id}|${u.id}`),
    ),
  );
  return { owed, idle, boxesHeld };
}

/**
 * I3, after a cycle in which every station answered, judged at the cycle's read
 * (`read`, `MinimumsRead`): every charging session owed then gets at least its
 * minimum (its station's `load_min_power_kw`, 6 A for an AC session) when every
 * node on its path has room for the minimums of all sessions on it; otherwise
 * only the lowest priority sessions are paused, never a higher one before a
 * lower one. Room is counted conservatively (each minimum in full on every
 * phase it may use, a station without a session at the most it may draw then),
 * so a node with room has room however the cars sit.
 */
export function checkMinimums(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
  moment: string,
  read: MinimumsRead = minimumsRead(h, spec),
): void {
  const nowMs = Date.now();
  const charging = h.models.filter((m) => m.online && m.cars.size > 0 && read.owed.has(m.id));
  if (charging.length === 0) return;
  // Minimum of a charging station, kW, and the 6 A floor of its AC sessions.
  const minimum = new Map<string, number>();
  for (const m of charging) {
    // The minimum is capped only by a maximum the station reported (every EVSE rated):
    // a minimum above what a circuit carries pauses the station.
    const maxKw = m.evses.every((e) => e.reportedKw != null)
      ? m.evses.reduce((s, e) => s + (e.reportedKw ?? 0), 0)
      : Number.POSITIVE_INFINITY;
    // The station shares its limit at one current between its sessions, DC
    // too, so the AC sessions reach 6 A only when every session does.
    let floorKw = 0;
    let acFloorKw = 0;
    for (const [n, car] of m.cars) {
      const evse = m.evses.find((e) => e.number === n);
      if (evse == null) continue;
      const kw = (AC_MIN_A * PHASE_VOLTAGE_V * carPanelPhases(m, evse, car).length) / 1000;
      floorKw += kw;
      if (evse.kind === 'ac') acFloorKw += kw;
    }
    if (acFloorKw === 0 || m.balancing === 'evse') floorKw = acFloorKw;
    minimum.set(m.id, Math.max(Math.min(m.minPowerKw, maxKw), floorKw));
  }
  const idle = read.idle;

  // The nodes and their stations: [name, stations on it, capacity, whether per phase].
  // Solar counts only while a credit profile can still go out on it: one
  // clock margin before the reading ends, more than one cycle ahead.
  const sun =
    solar.freshUntilMs != null &&
    solar.freshUntilMs - CREDIT_CLOCK_MARGIN_MS - nowMs > LOAD_MANAGEMENT_CYCLE_MS
      ? solarKw(solar, nowMs)
      : 0;
  const nodes: Array<{
    name: string;
    ids: Set<string>;
    capKw: number;
    perPhase: boolean;
    fixedKw: number;
    /** The floor a box node owes its own sessions; the station minimum otherwise. */
    needKw?: number;
  }> = [];
  const ids = (list: readonly ModelStation[]): Set<string> => new Set(list.map((m) => m.id));
  const three = h.models.filter((m) => m.circuit === 'three');
  const single = h.models.filter((m) => m.circuit === 'single');
  const idleOn = (list: readonly ModelStation[], perPhase: boolean): number =>
    list.reduce((s, m) => {
      const load = idle.get(m.id);
      if (load == null) return s;
      return s + (perPhase ? Math.max(load.phase.L1, load.phase.L2, load.phase.L3) : load.total);
    }, 0);
  nodes.push({
    name: 'three-phase circuit',
    ids: ids(three),
    capKw: circuitKw(spec.threePhaseBreakerA, 3) / 3,
    perPhase: true,
    fixedKw: idleOn(three, true),
  });
  nodes.push({
    name: 'single-phase circuit',
    ids: ids(single),
    capKw: circuitKw(spec.singlePhaseBreakerA, 1),
    perPhase: true,
    fixedKw: idleOn(single, true),
  });
  nodes.push({
    name: 'panel phase',
    ids: ids(h.models),
    capKw: panelPhaseKw(spec),
    perPhase: true,
    fixedKw: idleOn(h.models, true) + spec.panelUnmanagedKw / 3,
  });
  nodes.push({
    name: 'panel',
    ids: ids(h.models),
    capKw: spec.panelKw,
    perPhase: false,
    fixedKw: idleOn(h.models, false) + spec.panelUnmanagedKw,
  });
  nodes.push({
    name: 'transformer phase',
    ids: ids(h.models),
    capKw: spec.transformerKw / 3 + sun / 3,
    perPhase: true,
    fixedKw: idleOn(h.models, true) + spec.panelUnmanagedKw / 3,
  });
  nodes.push({
    name: 'transformer',
    ids: ids(h.models),
    capKw: spec.transformerKw + sun,
    perPhase: false,
    fixedKw: idleOn(h.models, false) + spec.panelUnmanagedKw,
  });
  // A box whose EVSE ratings exceed its budget holds the station limit (single-phase worst
  // case), in either balancing mode: the box bound covers stations limited as a whole too.
  for (const m of charging) {
    for (const unit of m.units) {
      const ratedA = m.evses.filter((e) => e.unitId === unit.id).reduce((s, e) => s + e.ratingA, 0);
      if (ratedA <= unit.budgetA * UNIT_BOX_SHARE + EPS) continue;
      // The box owes 6 A to its own cars: one of them for a station limited per EVSE.
      const boxCars = [...m.cars].filter(
        ([n]) => m.evses.find((e) => e.number === n)?.unitId === unit.id,
      );
      const carFloors = boxCars.map(([n, car]) => {
        const evse = m.evses.find((e) => e.number === n);
        return evse == null
          ? 0
          : (AC_MIN_A * PHASE_VOLTAGE_V * carPanelPhases(m, evse, car).length) / 1000;
      });
      nodes.push({
        // A station limited as a whole has its whole limit capped at the box, so the box
        // owes its whole minimum. One limited per EVSE owes the box's own largest car
        // floor, and its own minimum when every car is in the box.
        // Until its defaults hold the box, the station limit holds it, in either mode.
        needKw:
          m.balancing === 'evse' && read.boxesHeld.has(`${m.id}|${unit.id}`)
            ? Math.max(boxCars.length === m.cars.size ? m.minPowerKw : 0, 0, ...carFloors)
            : (minimum.get(m.id) ?? 0),
        name: `box ${unit.id}`,
        ids: new Set([m.id]),
        capKw: (unit.budgetA * UNIT_BOX_SHARE * PHASE_VOLTAGE_V) / 1000,
        perPhase: true,
        fixedKw: 0,
      });
    }
  }
  // A total node counts a minimum as the station limit that delivers it: an A
  // limit spread over three phases reaches a car only on its own phases (a
  // station alone on its circuit has its limit split onto them).
  const alone = (m: ModelStation): boolean =>
    h.models.filter((x) => x.circuit === m.circuit).length === 1;
  const limitTermsKw = (m: ModelStation): number => {
    const min = minimum.get(m.id) ?? 0;
    if (m.circuit !== 'three' || !m.reportedUnits.includes('A') || alone(m)) return min;
    const used = new Set<Phase>();
    for (const [n, car] of m.cars) {
      const evse = m.evses.find((e) => e.number === n);
      if (evse != null) for (const p of carPanelPhases(m, evse, car)) used.add(p);
    }
    return used.size > 0 ? (min * 3) / used.size : min;
  };
  const needOn = (node: (typeof nodes)[number]): number =>
    node.needKw ??
    charging
      .filter((m) => node.ids.has(m.id))
      .reduce((s, m) => s + (node.perPhase ? (minimum.get(m.id) ?? 0) : limitTermsKw(m)), 0);
  const fullNodes = nodes.filter((node) => needOn(node) + node.fixedKw > node.capKw + 1e-3);
  // Solar counts only for a station that takes a credit profile; the others
  // get their limit without readings.
  const sunOf = (node: (typeof nodes)[number]): number =>
    node.name === 'transformer' ? sun : node.name === 'transformer phase' ? sun / 3 : 0;
  const fullWithoutSun = nodes.filter(
    (node) => needOn(node) + node.fixedKw > node.capKw - sunOf(node) + 1e-3,
  );
  // The reservations of the stations a Charging Limit Check holds, from this harness's
  // own models: a node they fill, or leave no headroom on, has no room for the minimums.
  const heldKwOn = (node: (typeof nodes)[number]): number =>
    idleOn(
      h.models.filter((m) => node.ids.has(m.id) && limitCheckHeld(m)),
      node.perPhase,
    );
  const heldFull = (node: (typeof nodes)[number], capKw: number): boolean => {
    const heldKw = heldKwOn(node);
    return heldKw > 1e-3 && (needOn(node) + node.fixedKw > capKw + 1e-3 || capKw - heldKw <= 1e-3);
  };
  const heldFullNodes = nodes.filter((node) => heldFull(node, node.capKw));
  const heldFullWithoutSun = nodes.filter((node) => heldFull(node, node.capKw - sunOf(node)));
  // What each charging station and session gets now, from what it holds.
  const paused = new Set<string>();
  for (const m of charging) {
    const limit = stationLimit(m, nowMs);
    const stationKw = enforcedStationKw(m, nowMs);
    const a = limitA(limit);
    const hasAc = [...m.cars.keys()].some(
      (n) => m.evses.find((e) => e.number === n)?.kind === 'ac',
    );
    if (a != null && a > 0.05 && a < AC_MIN_A - 0.05 && hasAc) {
      h.violations.push(
        `I3 ${m.ocppId}: station limit ${a.toFixed(2)} A below the 6 A minimum at ${moment} ${describeStation(m)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
      );
    }
    let gets = stationKw ?? Number.POSITIVE_INFINITY;
    let sessionPaused = false;
    if (m.balancing === 'evse') {
      let sum = 0;
      let bound = true;
      for (const [n] of m.cars) {
        const kw = txKw(m, n, nowMs);
        if (kw == null) {
          bound = false;
          continue;
        }
        sum += kw;
        const evse = m.evses.find((e) => e.number === n);
        const car = m.cars.get(n);
        if (evse != null && car != null && evse.kind === 'ac' && kw > 0.05) {
          const phases = carPanelPhases(m, evse, car).length;
          const ampsA = (kw * 1000) / (PHASE_VOLTAGE_V * phases);
          if (ampsA < AC_MIN_A - 0.05) {
            h.violations.push(
              `I3 ${m.ocppId} EVSE ${String(n)}: EVSE limit ${ampsA.toFixed(2)} A below the 6 A minimum at ${moment} ${describeStation(m)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
            );
          }
        }
        if (kw < 0.05) sessionPaused = true;
      }
      if (bound) gets = Math.min(gets, sum);
    } else {
      // The station shares its limit over its sessions (review M3): each AC
      // session gets its 6 A floor on its own phases, and the station's minimum
      // is met by what the cars draw, not by the station limit in kW.
      const draws = actualDraws(m, nowMs);
      let drawnKw = 0;
      for (const [n, d] of draws) {
        drawnKw += d.kw;
        const evse = m.evses.find((e) => e.number === n);
        if (evse?.kind !== 'ac') continue;
        if (d.a < 0.05) sessionPaused = true;
        else if (d.a < AC_MIN_A - 0.05) {
          h.violations.push(
            `I3 ${m.ocppId} EVSE ${String(n)}: session gets ${d.a.toFixed(2)} A of its station limit, below the 6 A minimum at ${moment} ${describeStation(m)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
          );
        }
      }
      if (stationKw != null) gets = Math.min(gets, drawnKw);
    }
    if (gets < 0.05 || sessionPaused) {
      paused.add(m.id);
      continue;
    }
    // The minimum never asks for more than the cars can draw: each car at its
    // EVSE current on its own phases (a DC session at its EVSE rating).
    let drawableKw = 0;
    for (const [n, car] of m.cars) {
      const evse = m.evses.find((e) => e.number === n);
      if (evse == null) continue;
      drawableKw +=
        evse.kind === 'ac'
          ? (Math.min(evse.ratingA, car.maxA) *
              PHASE_VOLTAGE_V *
              carPanelPhases(m, evse, car).length) /
            1000
          : evse.ratingKw;
    }
    // Nor more than its circuit carries on the panel phases its cars charge on.
    const phaseCapKw =
      m.circuit === 'three'
        ? circuitKw(spec.threePhaseBreakerA, 3) / 3
        : circuitKw(spec.singlePhaseBreakerA, 1);
    const demandOn = new Map<Phase, number>();
    for (const [n, car] of m.cars) {
      const evse = m.evses.find((e) => e.number === n);
      if (evse == null) continue;
      const phases = carPanelPhases(m, evse, car);
      const perPhaseKw =
        evse.kind === 'ac'
          ? (Math.min(evse.ratingA, car.maxA) * PHASE_VOLTAGE_V) / 1000
          : evse.ratingKw / phases.length;
      for (const p of phases) demandOn.set(p, (demandOn.get(p) ?? 0) + perPhaseKw);
    }
    const attainableKw = [...demandOn.values()].reduce((s, d) => s + Math.min(d, phaseCapKw), 0);
    // An own minimum the phases cannot carry is out of reach (the CSMS knows
    // no wiring): then only the 6 A floors are owed, checked per session above.
    const required =
      m.minPowerKw > attainableKw + 1e-6
        ? 0
        : Math.min(
            m.minPowerKw,
            m.evses.reduce((s, e) => s + e.ratingKw, 0),
            drawableKw,
          );
    const takesCredit = m.maxStackLevel == null || m.maxStackLevel >= 2;
    const heldOnPath = (takesCredit ? heldFullNodes : heldFullWithoutSun).some((node) =>
      node.ids.has(m.id),
    );
    // The minimum is owed only when the path has room for the minimums of all
    // sessions on it (I3, load management v0.1.53 plan); else its floors hold it (I11).
    const fullOnPath = (takesCredit ? fullNodes : fullWithoutSun).some((node) =>
      node.ids.has(m.id),
    );
    if (required > 0 && gets < required - 0.1 && !heldOnPath && !fullOnPath) {
      h.violations.push(
        `I3 ${m.ocppId}: gets ${gets.toFixed(3)} kW, below its minimum ${required.toFixed(3)} kW at ${moment} ${describeStation(m)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
      );
    }
  }
  for (const id of paused) {
    const m = charging.find((x) => x.id === id);
    if (m == null) continue;
    // A station with no minimum is owed nothing above 0 when the priority
    // strategy gives every kW to higher priorities first.
    if ((minimum.get(id) ?? 0) <= 0 && spec.strategy === 'priority_based') continue;
    const takesCredit = m.maxStackLevel == null || m.maxStackLevel >= 2;
    const full = [
      ...new Set([
        ...(takesCredit ? fullNodes : fullWithoutSun),
        ...(takesCredit ? heldFullNodes : heldFullWithoutSun),
      ]),
    ].filter((node) => node.ids.has(id));
    if (full.length === 0) {
      h.violations.push(
        `I3 ${m.ocppId}: a session paused while every node on its path has room for the minimums at ${moment} minimums ${JSON.stringify(Object.fromEntries(minimum))} ${h.models.map(describeStation).join(' ')} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
      );
      continue;
    }
    // A box of its own, or any node its minimum does not fit alone, pauses it
    // whatever the others get.
    if (full.some((node) => node.name.startsWith('box ') && node.ids.size === 1)) continue;
    const alone = minimum.get(id) ?? 0;
    if (full.some((node) => alone + node.fixedKw > node.capKw + 1e-3)) continue;
    for (const q of charging) {
      if (paused.has(q.id) || q.loadPriority >= m.loadPriority) continue;
      if (!full.some((node) => node.ids.has(q.id))) continue;
      h.violations.push(
        `I3 ${m.ocppId} (priority ${String(m.loadPriority)}) paused before ${q.ocppId} (priority ${String(q.loadPriority)}) on ${full.map((n) => n.name).join(', ')} at ${moment} ${h.models.map(describeStation).join(' ')} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
      );
    }
  }
}

/** A station model in one line: its profiles and cars, for a violation message. */
export function describeStation(m: ModelStation): string {
  const profiles = m.profiles
    .map(
      (p) =>
        `${p.purpose}@${String(p.stackLevel)}#${String(p.id)} e${String(p.evseId)} ${p.transactionId ?? ''} ${String(p.limit)}${p.unit}${p.validToMs != null ? ` to ${String(p.validToMs)}` : ''}`,
    )
    .join(', ');
  const cars = [...m.cars.entries()]
    .map(
      ([n, c]) =>
        `e${String(n)}:${c.transactionId} ${String(c.phases)}ph p${String(c.evsePhase)} ${String(c.maxA)}A`,
    )
    .join(', ');
  return `{${m.ocppId} ${m.protocol} ${m.circuit} ${m.balancing} prio${String(m.loadPriority)} min${String(m.minPowerKw)} ${m.online ? 'on' : 'off'} units[${m.units.map((u) => `${u.id} ${String(u.budgetA)}A ${String(u.phases)}ph`).join(',')}] evses[${m.evses.map((e) => `${String(e.number)}:${e.kind} ${String(e.ratingA)}A ${e.unitId ?? '-'} ${e.wiring.join('')}`).join(',')}] profiles[${profiles}] cars[${cars}]}`;
}

function describePending(h: Harness): string {
  return [...h.pending]
    .filter(([, list]) => list.length > 0)
    .map(
      ([id, list]) =>
        `${id}:[${list
          .map((c) => {
            const p = profileOf(c.payload);
            return `${c.action}${p == null ? '' : ` ${p.purpose}@${String(p.stackLevel)} ${String(p.limit)}${p.unit}`}`;
          })
          .join(',')}]`,
    )
    .join(' ');
}

export { EPS, chargingNeedsProfileId };
