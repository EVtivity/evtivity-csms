// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The safety spec's property test (rules R1 to R11 of 2026-12-01): a model
// site (a service transformer with solar, a three-phase panel with per-phase
// limits, a three-phase and a single-phase circuit) with 2 or 3 stations of
// OCPP 1.6, 2.0.1 and 2.1 (A and W, single- and three-phase chargers and cars,
// at most 2 unit boxes, limits per station, per EVSE or by EVSE defaults, phase
// switching) runs the real per-site cycle for 5 cycles against an in-memory
// site row. One fault set: stations answer, refuse, answer with an error,
// answer late, answer twice, apply without answering, never answer (a
// timeout), reboot, drop off and reconnect; cars come and go and follow phase
// choices; half the stations keep a paused car at 6 A (R4); a manual TxProfile
// push meets the API rule; the solar reading goes stale; a second worker takes
// the site over from one whose lease was lost. After every change at a station
// and every publish the test checks the node limits (R9, R11) per node, phase
// and unit box (the station models: what they hold, the calls on their way, a
// new car on every EVSE), the CSMS records against the models (R6, R7), every
// send (the fence R8, the floors R1, the backoff R7, R5 and R10 at 0), the
// pauses (R3: the 15-minute hold), the session ends (R4: only a paused session,
// once, resent only after a backoff, and a paused car that keeps drawing ended
// within a few cycles), and after every cycle that no TxProfile of another
// sender reaches a load-managed station (R10).
//
// The node limits are checked strictly after every step, per circuit, panel
// phase, transformer phase and unit box (80 percent of its fuse, 100 percent
// when rated for continuous load). Only two loads may stand above a limit: the
// recorded breach (R7), where the stations the CSMS counts with no bound
// (`countedUnbounded`, a refused or unanswered stop included) and the fixed
// load exceed the node on their own (each one found at a cycle's read, a unit
// box included, must be recorded by that cycle's `recordBreach`); and the R9
// window, the 6 A of a car that ignores its accepted pause until R4 ends it,
// at most until the end of the next cycle (`floor-window.ts`). No allowance
// stands for a paused or ended car beyond that window.
//
// 300 cases by default within a 60 s budget (the vitest timeout and an elapsed
// time check). LM_PROPERTY_RUNS sets the run count (3000 before a release),
// which scales the budget; LM_PROPERTY_SEED another seed; LM_PROPERTY_REPLAY a
// JSON file holding one printed counterexample, which then runs alone.

import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAppliedAllocations } from '@evtivity/load-rules/load-limit-records';
import {
  stationLimitedPerEvse,
  sessionProfileCapFrom,
} from '@evtivity/services/session-profile-cap';
import { iso15118SendDecision } from '@evtivity/services/iso15118-send-decision';
import { clearDepotPlanProfiles } from '@evtivity/services/charging-plan-dispatch';
import { LOAD_MANAGEMENT_CUT_MAX_WAIT_MS } from '@evtivity/services/load-management-send';
import type { PubSubClient } from '@evtivity/lib';
import { loadManagementProfileConflict } from '../lib/load-management-profile-conflict.js';
import { applyEvent, specBackoffMs } from './helpers/lm-property/harness-answers.js';
import { checkCounted, checkRefusedPauses } from './helpers/lm-property/harness-counted-checks.js';
import { checkCountedNodes, checkNodes } from './helpers/lm-property/harness-node-checks.js';
import {
  checkPublishFence,
  checkRefusalBackoff,
  checkDcAmpLimits,
  checkSendFloors,
} from './helpers/lm-property/harness-send-checks.js';
import { cycleView, runCycle } from './helpers/lm-property/harness-cycle.js';
import { checkEvseDefaults, checkUnits } from './helpers/lm-property/harness-unit-checks.js';
import {
  fakeClaim,
  fakeFenceHolds,
  fakeWrite,
  shared,
  storedRowsOf,
  type Command,
  type Harness,
} from './helpers/lm-property/harness.js';
import { createStations } from './helpers/lm-property/harness-stations.js';
import { type ModelStation } from './helpers/lm-property/station-physics.js';
import { SITE_ID, type SiteSpec, type SolarState } from './helpers/lm-property/site-model.js';
import {
  REGRESSIONS,
  TX_PROFILE_BACKOFF_RELEASE,
} from './load-management-safety-property.fixtures.js';
import {
  modelOf,
  startLimit,
  startProfiles,
  storedRow,
} from './helpers/lm-property/case-models.js';
import {
  CYCLE_MS,
  CYCLES,
  type EventSpec,
  KEEPS_FOREVER_MS,
  overlapArb,
  type OverlapSpec,
  PERMUTATIONS,
  siteArb,
  solarArb,
  START,
  stationsArb,
  type StationSpec,
} from './helpers/lm-property/case-spec.js';

// The module mocks reach the harness through these hooks, set once the
// modules are loaded (a mock factory that imported the harness would wait on
// the module it mocks).
const hooks = vi.hoisted(() => ({
  managedTx: (_stationId: string, _transactionId: string): boolean => false,
  claim: (_input: never): Promise<boolean> => Promise.resolve(false),
  fenceHolds: (): Promise<boolean> => Promise.resolve(false),
  storedRows: (): unknown[] => [],
  write: (..._args: never[]): Promise<boolean> => Promise.resolve(false),
  publish: (_command: never): void => undefined,
  results: new Set<(raw: string) => void>(),
  cars: (_stationId: string): Array<[number, { transactionId: string }]> => [],
  unitBoxEvses: (_stationId: string): Array<{ evse_id: number; stack_level: number }> => [],
  sitePlan: (): unknown => null,
  planSessions: (_stationDbIds: string[]): unknown[] => [],
  // The station event writer on the in-memory row; off while a probe only reads decisions.
  limitEvent: (_stationUuid: string, _event: never): boolean => false,
  recording: true,
  stationUuidOf: (_ocppId: string): string | null => null,
}));

// The database: the site row with its fence (the harness row), and the stored
// accepted profiles `storedLimitsOf` selects.
// No station here is a member of a Local Controller zone (controller-zone-member.test.ts covers it).
vi.mock('../lib/controller-zone-member.js', () => ({
  isControllerZoneMemberIdentity: vi.fn(() => Promise.resolve(false)),
  controllerZoneMessage: () => 'controller zone',
}));
vi.mock('@evtivity/database', () => ({
  // The one raw query of the ledger: a station's id by its OCPP identity.
  client: (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?');
    if (!text.includes('FROM charging_stations WHERE station_id =')) {
      return Promise.reject(new Error(`Raw query not modelled: ${text.slice(0, 80)}`));
    }
    const id = hooks.stationUuidOf(String(values[0]));
    return Promise.resolve(id == null ? [] : [{ id }]);
  },
  applyStationLimitEvent: (_sql: unknown, stationUuid: string, event: never) =>
    Promise.resolve(hooks.recording ? hooks.limitEvent(stationUuid, event) : false),
  db: {
    // The stored profiles; a join (a station's reported MaxExternalConstraintsId)
    // finds no row, as no model station reports one.
    select: () => ({
      from: () => ({
        where: () => Promise.resolve(hooks.storedRows()),
        innerJoin: () => ({ where: () => Promise.resolve([]) }),
      }),
    }),
    // The one raw query the command routes run here: the EVSEs a default of load
    // management holds (unit boxes, connector method). Any other raw query fails.
    execute: (query: { queryChunks: unknown[] }) => {
      const text = query.queryChunks
        .map((c) => (c as { value?: unknown }).value)
        .filter((v): v is string[] => Array.isArray(v))
        .flat()
        .join('');
      if (!text.includes('station_unit_load_budgets')) {
        return Promise.reject(new Error(`Raw query not modelled: ${text.slice(0, 80)}`));
      }
      const stationId = query.queryChunks.find((c) => typeof c === 'string') as string;
      return Promise.resolve(hooks.unitBoxEvses(stationId));
    },
  },
  chargingProfiles: { stationId: 'station_id', source: 'source', profileData: 'profile_data' },
  stationConfigurations: {
    value: 'value',
    stationId: 'station_id',
    component: 'component',
    variable: 'variable',
    attributeType: 'attribute_type',
  },
  chargingStations: { id: 'id', stationId: 'station_id' },
  claimAndLogAllocations: (input: never) => hooks.claim(input),
  writeLoadManagementRecords: (...args: never[]) => hooks.write(...args),
  loadManagementFenceHolds: () => hooks.fenceHolds(),
  // Only after a failed fence read or send, which the harness never has.
  loseUnsentCommands: () => Promise.reject(new Error('not simulated')),
  recordAllocationEntryReply: () => Promise.resolve(),
  markAllocationEntriesNotSent: () => Promise.resolve(),
  // The depot plan the TxProfile probe hands the plan dispatch.
  isFleetChargingEnabled: () => Promise.resolve(true),
  getSitePlan: () => Promise.resolve(hooks.sitePlan()),
  listPlanSessions: (stationDbIds: string[]) => Promise.resolve(hooks.planSessions(stationDbIds)),
  patchSitePlanEntries: () => Promise.resolve(),
}));

vi.mock('@evtivity/lib/pubsub-instance', async () => {
  const actual = await vi.importActual<typeof import('@evtivity/lib/pubsub-instance')>(
    '@evtivity/lib/pubsub-instance',
  );
  return {
    ...actual,
    getPubSub: () => ({
      publish: (channel: string, message: string) => {
        if (channel === 'ocpp_commands') hooks.publish(JSON.parse(message) as never);
        return Promise.resolve();
      },
      subscribe: (_channel: string, handler: (raw: string) => void) => {
        hooks.results.add(handler);
        return Promise.resolve({
          unsubscribe: () => {
            hooks.results.delete(handler);
            return Promise.resolve();
          },
        });
      },
      ping: () => Promise.resolve(true),
    }),
  };
});

// The database reads of the API rule: every model station is managed, no depot
// plan runs, and a session is limited per EVSE when its station limits per EVSE.
vi.mock('../lib/charging-profile-id.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/charging-profile-id.js')>();
  const { chargingProfileClearCriteria } = await import('@evtivity/lib');
  const { chargingNeedsProfileId } = await import('@evtivity/load-rules/charging-profile-ids');
  const carsOf = (stationId: string) => hooks.cars(stationId);
  return {
    ...actual,
    isLoadManagedStationIdentity: () => Promise.resolve(true),
    maxExternalConstraintsIdByIdentity: () => Promise.resolve(null),
    plannedProfileIdConflict: () => Promise.resolve(null),
    isPlannedTransaction: () => Promise.resolve(false),
    isPlannedConnectorSession: () => Promise.resolve(false),
    plannedClearConflict: () => Promise.resolve(null),
    loadManagedClearConflict: (_stationId: string, payload: Record<string, unknown>) => {
      const c = chargingProfileClearCriteria(payload);
      return Promise.resolve(actual.clearRemovesLoadManagement(c, null));
    },
    isEvseManagedTransaction: (stationId: string, tx: string) =>
      Promise.resolve(hooks.managedTx(stationId, tx)),
    isEvseManagedConnectorSession: (stationId: string, connector: number) =>
      Promise.resolve(
        carsOf(stationId).some(
          ([n, car]) => n === connector && hooks.managedTx(stationId, car.transactionId),
        ),
      ),
    evseManagedProfileIdConflict: (stationId: string, profileId: number | null) =>
      Promise.resolve(
        carsOf(stationId).find(
          ([, car]) =>
            profileId === chargingNeedsProfileId(stationId, car.transactionId) &&
            hooks.managedTx(stationId, car.transactionId),
        )?.[1].transactionId ?? null,
      ),
    evseManagedClearConflict: (stationId: string, payload: Record<string, unknown>) => {
      const c = chargingProfileClearCriteria(payload);
      if (c.chargingProfilePurpose != null && c.chargingProfilePurpose !== 'TxProfile') {
        return Promise.resolve(null);
      }
      if (c.evseId === 0) return Promise.resolve(null);
      const hit = carsOf(stationId).find(([n, car]) => {
        if (c.chargingProfileId != null) {
          return c.chargingProfileId === chargingNeedsProfileId(stationId, car.transactionId);
        }
        return c.evseId == null || c.evseId === n;
      });
      return Promise.resolve(
        hit != null && hooks.managedTx(stationId, hit[1].transactionId)
          ? hit[1].transactionId
          : null,
      );
    },
  };
});

// The committed run is 300 cases; LM_PROPERTY_RUNS and LM_PROPERTY_SEED explore more cases or another seed.
const DEFAULT_RUNS = 300;

const PROPERTY_RUNS = Number(process.env['LM_PROPERTY_RUNS'] ?? DEFAULT_RUNS);

const PROPERTY_SEED = Number(process.env['LM_PROPERTY_SEED'] ?? 20261125);

/** The time budget: 60 s for the 300 committed cases, scaled only for a larger LM_PROPERTY_RUNS. */
const BUDGET_MS = 60_000 * Math.max(1, PROPERTY_RUNS / DEFAULT_RUNS);

// LM_PROPERTY_REPLAY names a JSON file holding one printed counterexample: only it runs.
const REPLAY_FILE = process.env['LM_PROPERTY_REPLAY'];

const REPLAY: unknown = REPLAY_FILE == null ? null : JSON.parse(readFileSync(REPLAY_FILE, 'utf8'));

/** What the TxProfile probes saw (R7): load-managed sessions, and manual TxProfiles refused. */
interface TxProfileProbes {
  pushesRefused: number;
  managedSessions: number;
}

const QUARTER_HOUR_MS = 900_000;

/**
 * R7: a load-managed station takes one TxProfile per session, load
 * management's own. Runs the ISO 15118 send decision on every charging
 * session (its cap read by the real cap rule) and the depot plan dispatch
 * with every charging session planned; no TxProfile of theirs reaches a
 * load-managed station.
 */
async function probeTxProfiles(
  h: Harness,
  site: SiteSpec,
  solar: SolarState,
  counts: TxProfileProbes,
): Promise<void> {
  const nowMs = Date.now();
  for (const m of h.models) {
    for (const [evseNumber, car] of m.cars) {
      const kind = m.evses.find((x) => x.number === evseNumber)?.kind ?? 'ac';
      const cap = sessionProfileCapFrom({
        transactionId: car.transactionId,
        stationDbId: m.id,
        kind,
        evPhases: car.phases === 3 ? 'L1L2L3' : `L${String(car.evsePhase)}`,
        tariffMaxCurrentA: car.tariffA ?? null,
        circuit: null,
        loadManagementEnabled: h.row.enabled,
        appliedAllocations: h.row.appliedAllocations,
        managed: true,
        balancingMode: m.balancing,
        loadLimitMethod: m.limitMethod ?? null,
        evseNumber,
      });
      const decision = iso15118SendDecision({
        iso15118Enabled: true,
        transactionId: car.transactionId,
        station: cap.station,
        depotPlanned: false,
        cap,
        schedule: {
          evMaxW: car.maxA * 230 * car.phases,
          connectorMaxW: null,
          energyWh: null,
          departureTime: null,
          nowMs,
        },
      });
      counts.managedSessions += 1;
      if (decision.send) {
        h.violations.push(
          `R7 ${m.ocppId}: ISO 15118 TxProfile of ${String(decision.limitW)} W for ${car.transactionId} on EVSE ${String(evseNumber)} of a load-managed station`,
        );
      }
    }
  }
  const view = cycleView(site, h.models, solar, nowMs);
  const sessions = h.models.flatMap((m) =>
    [...m.cars].map(([evseNumber, car]) => ({
      id: car.sessionId,
      stationDbId: m.id,
      evseDbId: `${m.id}_e${String(evseNumber)}`,
      vehicleId: `veh-${car.sessionId}`,
      transactionId: car.transactionId,
      energyDeliveredWh: 0,
      lastSocPercent: null,
      lastSocAt: null,
      evseMaxKw: null,
      acCharging: m.evses.find((x) => x.number === evseNumber)?.kind !== 'dc',
      evseNumber,
    })),
  );
  const slotStartMs = Math.floor(nowMs / QUARTER_HOUR_MS) * QUARTER_HOUR_MS;
  hooks.sitePlan = () => ({
    computedAt: new Date(nowMs),
    staleAt: null,
    trigger: null,
    slotStarts: [0, 1, 2, 3].map((i) => new Date(slotStartMs + i * QUARTER_HOUR_MS).toISOString()),
    plan: sessions.map((s) => ({
      departureId: `vdp-${s.id}`,
      vehicleId: s.vehicleId,
      sessionId: s.id,
      stationDbId: s.stationDbId,
      evseDbId: s.evseDbId,
      minKw: 0,
      powerKw: [7, 7, 7, 7],
    })),
  });
  hooks.planSessions = (stationDbIds) =>
    sessions.filter((s) => stationDbIds.includes(s.stationDbId));
  const sent: Command[] = [];
  const pubsub = {
    publish: (channel: string, message: string) => {
      if (channel === 'ocpp_commands') sent.push(JSON.parse(message) as Command);
      return Promise.resolve();
    },
  } as unknown as PubSubClient;
  const log = {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  };
  // A decision probe: the plan sends it captures never reach a station, so none is recorded.
  hooks.recording = false;
  try {
    await clearDepotPlanProfiles({
      siteId: SITE_ID,
      stations: view.stations,
      log,
      nowMs,
      pubsub,
    });
  } finally {
    hooks.recording = true;
  }
  for (const command of sent) {
    const profile = command.payload['chargingProfile'] as Record<string, unknown> | undefined;
    if (
      command.action !== 'SetChargingProfile' ||
      profile?.['chargingProfilePurpose'] !== 'TxProfile'
    ) {
      continue;
    }
    h.violations.push(
      `R7 ${command.stationId}: depot plan TxProfile ${JSON.stringify(command.payload)} to a load-managed station`,
    );
  }
}

/** R7: a manual TxProfile push for a session of a load-managed station is refused by the API rule. */
async function probeManualPush(
  h: Harness,
  model: ModelStation,
  evse: number,
  transactionId: string,
  limitA: number,
  counts: TxProfileProbes,
): Promise<void> {
  const payload: Record<string, unknown> = {
    evseId: evse,
    chargingProfile: {
      id: 8,
      stackLevel: 2,
      chargingProfilePurpose: 'TxProfile',
      chargingProfileKind: 'Absolute',
      transactionId,
      chargingSchedule: [
        {
          id: 1,
          chargingRateUnit: 'A',
          chargingSchedulePeriod: [{ startPeriod: 0, limit: limitA }],
        },
      ],
    },
  };
  const conflict = await loadManagementProfileConflict(
    model.ocppId,
    'SetChargingProfile',
    payload,
    { maxExternalId: null },
  );
  if (conflict != null) {
    counts.pushesRefused += 1;
    return;
  }
  h.violations.push(
    `R7 ${model.ocppId}: manual TxProfile for ${transactionId} not refused on a load-managed station`,
  );
}

interface CaseResult {
  h: Harness;
  txProbes: TxProfileProbes;
  overlaps: number;
  methodChanges: number;
}

async function runCase(
  site: SiteSpec,
  specs: StationSpec[],
  events: EventSpec[],
  solarSpec: { creditKw: number; readings: number[]; ttlMs: number },
  overlap: OverlapSpec | null,
  cycles = CYCLES,
): Promise<CaseResult> {
  const models = specs.map((s, i) => modelOf(s, i, site));
  const solar: SolarState = { creditKw: solarSpec.creditKw, freshUntilMs: null, unknown: false };
  const h: Harness = {
    row: { enabled: true, appliedAllocations: null, appliedAt: null, fence: 0 },
    models,
    violations: [],
    // The CSMS stored the copy of every profile a station accepted from it.
    storedRows: specs.flatMap((s, i) =>
      s.startEntry === 'none' ? [] : startProfiles(s).map((p) => storedRow(`sta_${String(i)}`, p)),
    ),
    pending: new Map(),
    trace: [],
    stoppedTransactions: new Set(),
    cyclesStarted: 0,
    commandCycles: new Map(),
    carArrivals: new Map(),
    unavoidable: 0,
    floorWindows: new Map(),
    floorWindowBreaches: 0,
    refusedPausesChecked: 0,
    breachesAtRead: null,
    recordedBreaches: new Set(),
    breachRecordsChecked: 0,
    staleAttempts: 0,
    creditSends: 0,
    evseDefaultsApplied: 0,
    refusals: new Map(),
    latestSend: new Map(),
    refusalsSeen: 0,
    timeoutsSeen: 0,
    chargingRetries: 0,
    lateReplies: 0,
    duplicateReplies: 0,
    sendFloorsChecked: 0,
    forgottenIds: new Set(),
    loggedCreditIds: new Map(),
    creditClears: 0,
    idleChecked: 0,
    publish: () => undefined,
    resultHandlers: hooks.results,
  };
  shared.harness = h;
  // The API's own rule decides which sessions load management limits per EVSE.
  hooks.managedTx = (stationId, tx) => {
    const m = models.find((x) => x.ocppId === stationId);
    return (
      m != null &&
      stationLimitedPerEvse({
        managed: true,
        loadLimitMethod: m.limitMethod ?? null,
        balancingMode: m.balancing,
      }) &&
      [...m.cars.values()].some((c) => c.transactionId === tx)
    );
  };
  const counted: Array<Promise<void>> = [];
  const check = (moment: string): void => {
    checkNodes(h, site, solar, moment);
    checkCountedNodes(h, site, solar, moment);
    checkUnits(h, moment);
    checkRefusedPauses(h, moment);
    counted.push(
      checkEvseDefaults(h, site, solar, moment).catch((err: unknown) => {
        h.violations.push(`checkEvseDefaults failed at ${moment}: ${String(err)}`);
      }),
    );
    counted.push(
      checkCounted(h, site, solar, moment).catch((err: unknown) => {
        h.violations.push(`checkCounted failed at ${moment}: ${String(err)}`);
      }),
    );
  };
  const scripts = new Map(specs.map((s, i) => [`sta_${String(i)}`, s.script]));
  const stations = createStations(h, scripts, check);
  let methodChanges = 0;
  h.publish = (command) => {
    if (command.commandId != null) h.commandCycles.set(command.commandId, h.cyclesStarted);
    checkPublishFence(h, command);
    checkRefusalBackoff(h, command);
    checkSendFloors(h, command);
    checkDcAmpLimits(h, command);
    stations(command);
    check(`${command.stationId} sent ${command.action}`);
  };
  // The CSMS knows what each station holds at the start: an accepted entry, a
  // stored profile only, or nothing.
  h.row.appliedAllocations = specs
    .map((s, i) => ({ s, m: models[i] }))
    .filter(({ s, m }) => s.startEntry === 'accepted' && m != null)
    .map(({ s, m }) => ({
      stationId: m?.ocppId,
      stationDbId: m?.id,
      allocatedKw: s.startLimitKw ?? 0,
      // The unit the station accepted its limit in, as the reply writer stores it.
      ...(s.startLimitKw != null ? { acceptedUnits: [startLimit(s, s.startLimitKw).unit] } : {}),
      limit:
        s.startLimitKw != null
          ? {
              state: 'accepted',
              commandId: `start-${String(m?.id)}`,
              sentKw: s.startLimitKw,
              mightKw: s.startLimitKw,
              ...(startLimit(s, s.startLimitKw).unit === 'W'
                ? { sentInW: true, mightInW: true }
                : {}),
            }
          : { state: 'unknown', mightKw: null },
      ...(s.startLimitKw != null && s.startCredit != null
        ? {
            credit: {
              limit: {
                state: 'accepted',
                commandId: `start-credit-${String(m?.id)}`,
                sentKw: s.startLimitKw + s.startCredit.extraKw,
                mightKw: s.startLimitKw + s.startCredit.extraKw,
                ...(startLimit(s, s.startLimitKw).unit === 'W'
                  ? { sentInW: true, mightInW: true }
                  : {}),
              },
              until: new Date(START + s.startCredit.validInMs).toISOString(),
            },
          }
        : {}),
    }));

  const txProbes: TxProfileProbes = { pushesRefused: 0, managedSessions: 0 };
  const stamp = (n: number): string => `tx-${String(n)}-${String(Date.now())}`;
  let sessions = 0;
  for (const e of events) {
    setTimeout(() => {
      const model = models[e.station];
      if (model == null) return;
      const nowMs = Date.now();
      if (e.kind === 'arrive') {
        const evse = model.evses.find((x) => x.number === e.evse);
        if (evse == null || model.cars.has(evse.number) || !model.online) return;
        sessions += 1;
        h.carArrivals.set(stamp(sessions), h.cyclesStarted);
        model.cars.set(evse.number, {
          sessionId: `ses-${String(sessions)}`,
          transactionId: stamp(sessions),
          startedAtMs: nowMs,
          phases: evse.kind === 'dc' ? 3 : e.phases,
          maxA: e.maxA,
          evsePhase: e.evsePhase,
          switchTo: null,
          refusesSwitch: e.refuses,
          tariffA: e.tariffA ?? null,
          tariffPriority: e.tariffPriority ?? null,
        });
        check(`${model.ocppId} car plugged in on EVSE ${String(evse.number)}`);
      } else if (e.kind === 'leave') {
        const car = model.cars.get(e.evse);
        if (car == null) return;
        model.cars.delete(e.evse);
        // A TxProfile ends with its transaction, and the station's own end drops its record.
        model.profiles = model.profiles.filter((p) => p.transactionId !== car.transactionId);
        applyEvent(h, model, { type: 'txProfileEnded', transactionId: car.transactionId });
        check(`${model.ocppId} car left EVSE ${String(e.evse)}`);
      } else if (e.kind === 'txSend') {
        const car = model.cars.get(e.evse);
        if (car == null) return;
        void probeManualPush(h, model, e.evse, car.transactionId, e.limitA, txProbes);
      } else if (e.kind === 'method') {
        if ((model.limitMethod ?? null) === e.to) return;
        // The route refuses a change while the station has an active session (409).
        if (model.cars.size > 0) return;
        methodChanges += 1;
        model.limitMethod = e.to;
        // The route: the method stored, the station limit record unknown, nothing
        // cleared (the cycle clears what the old method left once it is not needed).
        h.row.appliedAt = null;
        applyEvent(h, model, {
          type: 'methodChanged',
          toEvseDefaults: e.to === 'evse_defaults_l0' || e.to === 'evse_defaults_l1',
        });
        check(`${model.ocppId} limit method changed to ${String(e.to)}`);
      } else {
        if (!model.online) return;
        model.online = false;
        model.connection += 1;
        if (e.kind === 'reboot') {
          // A reboot ends the transactions; the profiles persist (OCPP keeps them).
          for (const car of model.cars.values()) {
            model.profiles = model.profiles.filter((p) => p.transactionId !== car.transactionId);
          }
          model.cars.clear();
        }
        check(`${model.ocppId} went offline`);
        setTimeout(() => {
          model.online = true;
          if (e.kind === 'reboot') {
            applyEvent(h, model, { type: 'boot' });
            // A boot ends every backoff: the answers still to come start none.
            // A boot counts as unbound:
            // the station's latest limits count as failed calls the next cycle acts
            // on, so a floor window that waited on them ends with that cycle (R1).
            h.failedLimitCalls ??= new Map();
            for (const [key, id] of h.latestSend) {
              if (!key.startsWith(`${model.ocppId}|`)) continue;
              h.forgottenIds.add(id);
              h.failedLimitCalls.set(id, h.cyclesStarted);
            }
          }
          check(`${model.ocppId} back online`);
        }, e.downMs);
      }
    }, e.at);
  }
  // Cars follow a phase choice after a while.
  const follow = setInterval(() => {
    const nowMs = Date.now();
    for (const m of models) {
      for (const car of m.cars.values()) {
        if (car.switchTo != null && car.switchTo.atMs <= nowMs) {
          car.evsePhase = car.switchTo.phase;
          car.switchTo = null;
          check(`${m.ocppId} car moved to phase ${String(car.evsePhase)}`);
        }
      }
    }
  }, 1_000);

  // Each worker takes the site lock: it raises the fence and holds a lease.
  const takeSite = (): { fence: number; signal: AbortSignal; lose: () => void } => {
    h.row.fence += 1;
    const lease = new AbortController();
    return { fence: h.row.fence, signal: lease.signal, lose: () => lease.abort() };
  };

  let overlaps = 0;
  check('start');
  for (let cycle = 0; cycle < cycles; cycle += 1) {
    const reading = solarSpec.readings[cycle] ?? 0;
    // A reading this cycle (most of them), none (the old one goes stale), or unknown assets.
    if (reading >= 2) {
      solar.freshUntilMs = Date.now() + solarSpec.ttlMs;
      solar.unknown = false;
    } else {
      solar.unknown = reading === 0;
    }
    h.cyclesStarted += 1;
    // I1: the nodes and unit boxes in an unavoidable breach when the cycle reads; the cycle must record each.
    h.recordedBreaches = new Set();
    h.breachesAtRead = new Set();
    check(`cycle ${String(cycle)} read`);
    const breachesAtRead = h.breachesAtRead;
    h.breachesAtRead = null;
    const runs: Array<Promise<void>> = [];
    const done = { count: 0 };
    const run = (worker: { fence: number; signal: AbortSignal }): void => {
      runs.push(
        runCycle(h, site, solar, worker).finally(() => {
          done.count += 1;
        }),
      );
    };
    const first = takeSite();
    run(first);
    const takeover = overlap?.cycle === cycle;
    if (takeover) {
      // The first worker loses its lease; a second one takes the site over
      // while the first may still wait on its replies.
      overlaps += 1;
      setTimeout(() => {
        first.lose();
        run(takeSite());
      }, overlap.atMs);
    }
    const expected = takeover ? 2 : 1;
    // A cycle waits for its cuts up to the total bound of the cut wait (35 s from the publish).
    for (
      let waited = 0;
      waited < LOAD_MANAGEMENT_CUT_MAX_WAIT_MS + CYCLE_MS && done.count < expected;
      waited += 250
    ) {
      await vi.advanceTimersByTimeAsync(250);
    }
    await Promise.all(runs);
    h.cyclesEnded = h.cyclesStarted;
    // R7: no TxProfile of another sender reaches a load-managed station.
    await probeTxProfiles(h, site, solar, txProbes);
    for (const node of breachesAtRead) {
      h.breachRecordsChecked += 1;
      if (!h.recordedBreaches.has(node)) {
        h.violations.push(
          `I1 ${node}: an unavoidable breach at the read of cycle ${String(cycle)} that the cycle did not record (recorded ${JSON.stringify([...h.recordedBreaches])}) rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
        );
      }
    }
    // Let the cycle's commands be answered before the next one.
    await vi.advanceTimersByTimeAsync(Math.max(0, CYCLE_MS - 250));
  }
  clearInterval(follow);
  await Promise.all(counted);
  return { h, txProbes, overlaps, methodChanges };
}

hooks.claim = (input) => fakeClaim(input);

hooks.write = (...args) => fakeWrite(...(args as unknown as Parameters<typeof fakeWrite>));

hooks.fenceHolds = () => fakeFenceHolds();

hooks.storedRows = () => storedRowsOf();

hooks.cars = (stationId) => [
  ...(shared.harness?.models.find((m) => m.ocppId === stationId)?.cars.entries() ?? []),
];

hooks.publish = (command) => shared.harness?.publish(command);

hooks.limitEvent = (stationUuid, event) => {
  const h = shared.harness;
  const model = h?.models.find((m) => m.id === stationUuid);
  return h != null && model != null ? applyEvent(h, model, event) : false;
};

hooks.stationUuidOf = (ocppId) =>
  shared.harness?.models.find((m) => m.ocppId === ocppId)?.id ?? null;

hooks.unitBoxEvses = (stationId) => {
  const model = shared.harness?.models.find((m) => m.ocppId === stationId);
  if (model == null) return [];
  const boxed = new Set(model.units.map((u) => u.id));
  const level = model.limitMethod === 'evse_defaults_l0' ? 0 : 1;
  const onConnectorMethod = model.limitMethod != null && model.limitMethod !== 'station_max';
  return model.evses
    .filter((e) => onConnectorMethod || (e.unitId != null && boxed.has(e.unitId)))
    .map((e) => ({ evse_id: e.number, stack_level: level }));
};

/** What breaks the start: whatever cars plug in under what the stations hold must fit every node, phase and unit box. */
function startViolations(site: SiteSpec, specs: StationSpec[]): string[] {
  const solar: SolarState = { creditKw: 0, freshUntilMs: null, unknown: false };
  const probe = {
    models: specs.map((s, i) => modelOf(s, i, site)),
    violations: [] as string[],
    pending: new Map(),
    row: { enabled: true, appliedAllocations: null, appliedAt: null, fence: 0 },
    trace: [],
    stoppedTransactions: new Set(),
    commandCycles: new Map(),
    strictNodes: true,
    // A station on the connector method starts with no record and no default sent.
    startUnbound: new Set(
      specs.flatMap((s, i) =>
        s.limitMethod != null && s.startEntry === 'none' ? [`sta_${String(i)}`] : [],
      ),
    ),
    unavoidable: 0,
    floorWindows: new Map(),
    floorWindowBreaches: 0,
  } as unknown as Harness;
  checkCountedNodes(probe, site, solar, 'start');
  checkUnits(probe, 'start');
  return probe.violations;
}

/** True when the site starts safe (`startViolations` finds nothing). */
function startsSafe(site: SiteSpec, specs: StationSpec[]): boolean {
  return startViolations(site, specs).length === 0;
}

describe('load management safety property (R1 to R11)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    shared.harness = null;
  });

  // A station moved to EVSE Default Limits while idle, a car plugging in
  // before the next cycle reads the EVSE idle and a second car beside it, both charging
  // to the end. A default that counts what its EVSE held before never sees an idle read,
  // so the station limit of the earlier method must still clear, and every rule hold meanwhile.
  it('clears the station limit of the earlier method while cars on two EVSEs overlap after a move to EVSE defaults', async () => {
    const site: SiteSpec = {
      transformerKw: 60,
      panelKw: 60,
      panelBreakerA: 100,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 63,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    };
    const evse = { dc: false, ratingA: 16, ratingKw: 20, rated: true, wiring: PERMUTATIONS[0] };
    const spec: StationSpec = {
      protocol: 'ocpp1.6',
      units: ['A'],
      maxStackLevel: null,
      single: false,
      singlePhaseCharger: false,
      wiringKnown: false,
      phaseSwitching: false,
      balancing: 'evse',
      loadPriority: 1,
      minPowerKw: 0,
      refusesStationMax: false,
      reportsProfileId: false,
      limitMethod: null,
      evses: [{ ...evse }, { ...evse }] as StationSpec['evses'],
      unit: null,
      startLimitKw: 4,
      startCredit: null,
      startEntry: 'accepted',
      keepsTxDefaultMs: KEEPS_FOREVER_MS,
      climbsAfterMs: null,
      script: { answers: ['accept'], delaysMs: [0] },
    };
    const car = { phases: 3, maxA: 32, evsePhase: 1, refuses: false } as const;
    const events: EventSpec[] = [
      { kind: 'method', at: 10_001, station: 0, to: 'evse_defaults_l1' },
      { kind: 'arrive', at: 20_001, station: 0, evse: 1, ...car },
      { kind: 'arrive', at: 25_000, station: 0, evse: 2, ...car },
    ];
    const solar = { creditKw: 0, readings: Array.from({ length: 9 }, () => 1), ttlMs: 15_000 };
    const result = await runCase(site, [spec], events, solar, null, 9);
    expect(result.h.violations).toEqual([]);
    expect(result.methodChanges).toBe(1);
    expect([...result.h.models[0]!.cars.keys()]).toEqual([1, 2]);
    const [entry] = parseAppliedAllocations(result.h.row.appliedAllocations) ?? [];
    expect(entry?.method).toBe('evse_defaults');
    // The station limit of the earlier method is cleared: an accepted clear holds no limit.
    expect(entry?.limit.sentKw).toBeUndefined();
    expect(
      result.h.models[0]!.profiles.some((p) => p.purpose === 'ChargingStationMaxProfile'),
    ).toBe(false);
  });

  // Public issue 76: an OCPP 1.6 master with extenders (16 EVSEs on EVSE Default Limits)
  // answers every CALL on its one connection about 1.2 s after it gets it, so the later
  // cuts of a send are answered more than 5 s after their publish but well within 5 s of
  // their send. Its cars keep the default they drew before a cut, for 15 s or for the whole
  // session (1.6 before errata 3.8). The send must confirm those cuts, a late or lost
  // answer must keep the last known bound, a raise beside a cut must wait until the cut car
  // follows (R6), and none of this may record a breach on its own.
  const issue76Case = async (keepsTxDefaultMs: number) => {
    const site: SiteSpec = {
      transformerKw: 150,
      panelKw: 150,
      panelBreakerA: 250,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 100,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    };
    const evse = { dc: false, ratingA: 32, ratingKw: 22, rated: true, wiring: PERMUTATIONS[0] };
    const spec: StationSpec = {
      protocol: 'ocpp1.6',
      units: [],
      maxStackLevel: null,
      single: false,
      singlePhaseCharger: false,
      wiringKnown: false,
      phaseSwitching: false,
      balancing: 'evse',
      loadPriority: 5,
      minPowerKw: 0,
      refusesStationMax: true,
      ignoresPause: false,
      reportsProfileId: false,
      limitMethod: 'evse_defaults_l0',
      evses: Array.from({ length: 16 }, () => ({ ...evse })) as StationSpec['evses'],
      unit: null,
      startLimitKw: null,
      startCredit: null,
      startEntry: 'none',
      keepsTxDefaultMs,
      climbsAfterMs: null,
      script: { answers: ['accept'], delaysMs: [1_200], serial: true },
    };
    const car = { phases: 3, maxA: 16, evsePhase: 1, refuses: false } as const;
    const arrive = (at: number, evses: number[]): EventSpec[] =>
      evses.map((n) => ({ kind: 'arrive' as const, at, station: 0, evse: n, ...car }));
    const events = [
      ...arrive(45_001, [1, 2, 3, 4, 5, 6, 7, 8]),
      ...arrive(75_001, [9, 10, 11, 12]),
    ];
    const solar = { creditKw: 0, readings: Array.from({ length: 12 }, () => 1), ttlMs: 15_000 };
    const result = await runCase(site, [spec], events, solar, null, 12);
    expect(result.h.violations).toEqual([]);
    // Every cycle built its Dashboard health and its store failed: nothing changed.
    expect(result.h.healthStores ?? 0).toBeGreaterThan(0);
    // Replies came later than 5 s after their publish: the case exercises the send clock.
    expect(result.h.lateReplies).toBeGreaterThan(0);
    // The cars that charged under a higher default were cut while they keep it.
    expect(result.h.models[0]!.keptDefaults ?? 0).toBeGreaterThan(0);
    // Once the first defaults were answered (cycle 4 on), no breach is recorded.
    expect((result.h.breachCycles ?? []).filter((b) => b.cycle >= 4)).toEqual([]);
    return result;
  };

  it(
    'records no breach for a 16-EVSE station answering in turn on one connection (issue 76)',
    { timeout: 30_000 },
    async () => {
      const result = await issue76Case(15_000);
      // Every charging EVSE holds a default above 0 A at the station, and the record says so.
      const [entry] = parseAppliedAllocations(result.h.row.appliedAllocations) ?? [];
      const model = result.h.models[0]!;
      const charging = [...model.cars.keys()];
      expect(charging).toHaveLength(12);
      for (const n of charging) {
        const held = model.profiles.find((p) => p.purpose === 'TxDefaultProfile' && p.evseId === n);
        expect(held?.limit ?? 0, `EVSE ${String(n)} at the station`).toBeGreaterThan(0);
        const d = entry?.evseDefaults?.find((x) => x.evseNumber === n);
        expect(d?.limit?.state, `EVSE ${String(n)} record`).toBe('accepted');
        expect(d?.limit?.sentKw ?? 0, `EVSE ${String(n)} record`).toBeGreaterThan(0);
      }
    },
  );

  it(
    'keeps a 16-EVSE station within its circuit while its cut cars keep their earlier default (issue 76)',
    { timeout: 30_000 },
    async () => {
      const result = await issue76Case(KEEPS_FOREVER_MS);
      // The new cars get no raise while the cut cars draw their earlier default.
      const model = result.h.models[0]!;
      for (const n of [9, 10, 11, 12]) {
        const held = model.profiles.find((p) => p.purpose === 'TxDefaultProfile' && p.evseId === n);
        expect(held?.limit ?? 0, `EVSE ${String(n)} at the station`).toBe(0);
      }
    },
  );

  // A car that keeps its start default after a cut holds the raises of its own
  // station only. A station on the other circuit, beside it under the panel with room to
  // spare, gets its raise when its car plugs in.
  it(
    'raises a station on another circuit while a cut car keeps its start default (review M2)',
    { timeout: 30_000 },
    async () => {
      const site: SiteSpec = {
        transformerKw: 150,
        panelKw: 150,
        panelBreakerA: 250,
        panelUnmanagedKw: 0,
        threePhaseBreakerA: 40,
        singlePhaseBreakerA: 32,
        strategy: 'equal_share',
      };
      const evse = { dc: false, ratingA: 32, ratingKw: 22, rated: true, wiring: PERMUTATIONS[0] };
      const em4: StationSpec = {
        protocol: 'ocpp1.6',
        units: [],
        maxStackLevel: null,
        single: false,
        singlePhaseCharger: false,
        wiringKnown: false,
        phaseSwitching: false,
        balancing: 'evse',
        loadPriority: 5,
        minPowerKw: 0,
        refusesStationMax: true,
        ignoresPause: false,
        reportsProfileId: false,
        limitMethod: 'evse_defaults_l0',
        evses: Array.from({ length: 4 }, () => ({ ...evse })) as StationSpec['evses'],
        unit: null,
        startLimitKw: null,
        startCredit: null,
        startEntry: 'none',
        keepsTxDefaultMs: KEEPS_FOREVER_MS,
        climbsAfterMs: null,
        script: { answers: ['accept'], delaysMs: [0] },
      };
      const other: StationSpec = {
        ...em4,
        protocol: 'ocpp2.1',
        single: true,
        balancing: 'station',
        limitMethod: null,
        refusesStationMax: false,
        evses: [{ ...evse, wiring: ['L1', 'L2', 'L3'] }] as StationSpec['evses'],
        keepsTxDefaultMs: null,
      };
      const car = { phases: 3, maxA: 32, evsePhase: 1, refuses: false } as const;
      const events: EventSpec[] = [
        { kind: 'arrive', at: 25_001, station: 0, evse: 1, ...car },
        { kind: 'arrive', at: 45_001, station: 0, evse: 2, ...car },
        { kind: 'arrive', at: 65_001, station: 1, evse: 1, ...car, phases: 1 },
      ];
      const solar = { creditKw: 0, readings: Array.from({ length: 10 }, () => 1), ttlMs: 15_000 };
      const result = await runCase(site, [em4, other], events, solar, null, 10);
      expect(result.h.violations).toEqual([]);
      // The cut car keeps its start default, so the eM4's own new car waits at 0 A.
      expect(result.h.models[0]!.keptDefaults ?? 0).toBeGreaterThan(0);
      // The other station got its raise: its station limit at the station is above 0.
      const limit = result.h.models[1]!.profiles.find(
        (p) => p.purpose === 'ChargingStationMaxProfile',
      );
      expect(limit?.limit ?? 0).toBeGreaterThan(0);
    },
  );

  // A station that refuses every credit profile, over enough cycles for the
  // accepted clear of the refused credit and the next credit send. The refusal backoff
  // stays across the accepted clear, so the credit goes out again only after the doubled wait.
  it('keeps the credit refusal backoff across an accepted clear of the refused credit', async () => {
    const [site, [specs, events], solar] = REGRESSIONS.find(
      (r) => (r as [unknown, [StationSpec[]]])[1][0][0]?.refusesCredit === true,
    ) as [
      SiteSpec,
      [StationSpec[], EventSpec[]],
      { creditKw: number; readings: number[]; ttlMs: number },
    ];
    const cycles = 16;
    const readings = Array.from({ length: cycles }, () => 5);
    const result = await runCase(site, specs, events, { ...solar, readings }, null, cycles);
    expect(result.h.violations).toEqual([]);
    const credits = result.h.trace.filter((t) => t.includes('ChargingStationMaxProfile@2'));
    const clears = result.h.trace.filter((t) => /ClearChargingProfile/.test(t));
    // Refused credits, each cleared, and sent again: at 30 s, then 60 s and 120 s apart at least.
    expect(credits.length).toBeGreaterThanOrEqual(3);
    expect(clears.length).toBeGreaterThanOrEqual(2);
    // The trace stamps each send in seconds.
    const at = credits.map((t) => Number(t.trim().split(' ')[0]));
    console.info('L2 credit sends at', at.join(','), 'clears', clears.length);
    for (let i = 1; i < at.length; i++) {
      expect((at[i] ?? 0) - (at[i - 1] ?? 0), `credit ${String(i)}`).toBeGreaterThanOrEqual(
        specBackoffMs(i) / 1000,
      );
    }
  });

  it('keeps the TxProfile refusal backoff across a release and an accepted clear', async () => {
    const [site, [specs, events], solar, overlap] = TX_PROFILE_BACKOFF_RELEASE as [
      SiteSpec,
      [StationSpec[], EventSpec[]],
      { creditKw: number; readings: number[]; ttlMs: number },
      OverlapSpec | null,
    ];
    const result = await runCase(site, specs, events, solar, overlap);
    expect(result.h.violations).toEqual([]);
    // The trace stamps each send in seconds: no TxProfile of CS-0 within 30 s of its refusal.
    const sends = result.h.trace.filter((t) => /^\s*\d+ CS-0 SetChargingProfile TxProfile/.test(t));
    const at = sends.map((t) => Number(t.trim().split(' ')[0]));
    const refusedAt = at[1] ?? 0;
    for (const later of at.slice(2)) expect(later - refusedAt).toBeGreaterThanOrEqual(30);
  });

  // A case that fails the start check is skipped by `fc.pre` and tests nothing: every
  // regression and a replayed counterexample must start safe.
  it('starts every regression case and a replayed case safe', () => {
    const cases = REPLAY == null ? REGRESSIONS : [REPLAY];
    const unsafe = cases.flatMap((c, i) => {
      const [site, [specs]] = c as [SiteSpec, [StationSpec[]]];
      const found = startViolations(site, specs);
      return found.length === 0 ? [] : [`case ${String(i)}: ${found[0]?.slice(0, 400) ?? ''}`];
    });
    expect(unsafe).toEqual([]);
  });

  it(
    'keeps every node, phase and unit box within its limit, counts every station at least at what it may draw, sends no limit below the session floors and backs off every refusal and timeout',
    { timeout: BUDGET_MS },
    async () => {
      const startedMs = vi.getRealSystemTime();
      const totals = {
        overlaps: 0,
        staleAttempts: 0,
        creditSends: 0,
        creditClears: 0,
        evseDefaultLimits: 0,
        refusalsSeen: 0,
        timeoutsSeen: 0,
        lateReplies: 0,
        duplicateReplies: 0,
        chargingRetries: 0,
        sendFloors: 0,
        unavoidable: 0,
        breachRecordsChecked: 0,
        floorWindowBreaches: 0,
        refusedPausesChecked: 0,
        keptDefaults: 0,
        lostCutDrops: 0,
        pushesRefused: 0,
        managedSessions: 0,
        idleChecked: 0,
        pausesChecked: 0,
        stopsSent: 0,
      };
      await fc.assert(
        fc.asyncProperty(
          siteArb,
          stationsArb,
          solarArb,
          overlapArb,
          async (site, [specs, events], solarSpec, overlap) => {
            // The site must start safe: whatever cars plug in under the limits the
            // stations hold at the start fits every node, phase and unit box.
            vi.clearAllTimers();
            vi.setSystemTime(START);
            // A replayed case runs as given: an unsafe start fails it, never a random case instead.
            if (REPLAY != null) expect(startViolations(site, specs)).toEqual([]);
            else fc.pre(startsSafe(site, specs));
            const { h, txProbes, overlaps } = await runCase(
              site,
              specs,
              events,
              solarSpec,
              overlap,
            );
            totals.overlaps += overlaps;
            totals.staleAttempts += h.staleAttempts;
            totals.creditSends += h.creditSends;
            totals.creditClears += h.creditClears;
            totals.evseDefaultLimits += h.evseDefaultsApplied;
            totals.refusalsSeen += h.refusalsSeen;
            totals.timeoutsSeen += h.timeoutsSeen;
            totals.lateReplies += h.lateReplies;
            totals.duplicateReplies += h.duplicateReplies;
            totals.chargingRetries += h.chargingRetries;
            totals.sendFloors += h.sendFloorsChecked;
            totals.unavoidable += h.unavoidable;
            totals.breachRecordsChecked += h.breachRecordsChecked;
            totals.floorWindowBreaches += h.floorWindowBreaches;
            totals.refusedPausesChecked += h.refusedPausesChecked;
            totals.keptDefaults += h.models.reduce((n, m) => n + (m.keptDefaults ?? 0), 0);
            totals.lostCutDrops += h.models.reduce((n, m) => n + (m.lostCutDrops ?? 0), 0);
            totals.pushesRefused += txProbes.pushesRefused;
            totals.managedSessions += txProbes.managedSessions;
            totals.idleChecked += h.idleChecked;
            totals.pausesChecked += h.pausesChecked ?? 0;
            totals.stopsSent += h.stopSends?.size ?? 0;
            expect(h.violations).toEqual([]);
          },
        ),
        REPLAY == null
          ? { numRuns: PROPERTY_RUNS, seed: PROPERTY_SEED, examples: REGRESSIONS as never[] }
          : { numRuns: 1, seed: PROPERTY_SEED, examples: [REPLAY as never], endOnFailure: true },
      );
      if (REPLAY != null) return;
      // Each kept check met its input at least once, else the run proves nothing about it:
      // worker overlap (the fence, R5), credit profiles and their clears, EVSE defaults,
      expect(totals.overlaps).toBeGreaterThan(0);
      expect(totals.creditSends).toBeGreaterThan(0);
      expect(totals.creditClears).toBeGreaterThan(0);
      expect(totals.evseDefaultLimits).toBeGreaterThan(0);
      // refusals and timeouts (R6), late and duplicated replies,
      expect(totals.refusalsSeen).toBeGreaterThan(0);
      expect(totals.timeoutsSeen).toBeGreaterThan(0);
      expect(totals.lateReplies).toBeGreaterThan(0);
      expect(totals.duplicateReplies).toBeGreaterThan(0);
      // limits and retries sent beside AC cars (R3),
      expect(totals.chargingRetries).toBeGreaterThan(0);
      expect(totals.sendFloors).toBeGreaterThan(0);
      // a car that keeps its earlier default (R2),
      expect(totals.keptDefaults).toBeGreaterThan(0);
      // a refused 0 A pause, counted with no bound (R6),
      expect(totals.refusedPausesChecked).toBeGreaterThan(0);
      // and load-managed sessions probed for other TxProfile senders (R7).
      expect(totals.managedSessions).toBeGreaterThan(0);
      expect(totals.pushesRefused).toBeGreaterThan(0);
      // idle EVSEs on EVSE Default Limits checked at 0 A (R5),
      expect(totals.idleChecked).toBeGreaterThan(0);
      // pauses held against their 15 minutes (R3) and sessions ended after an ignored pause (R4).
      expect(totals.pausesChecked).toBeGreaterThan(0);
      expect(totals.stopsSent).toBeGreaterThan(0);
      const elapsedMs = vi.getRealSystemTime() - startedMs;
      console.info(
        `load management property: ${String(PROPERTY_RUNS)} cases and ${String(REGRESSIONS.length)} regressions in ${String(elapsedMs)} ms (budget ${String(BUDGET_MS)} ms), ${JSON.stringify(totals)}`,
      );
      // The time budget: a slower run fails, named, and its slow part is fixed.
      expect(elapsedMs).toBeLessThan(BUDGET_MS);
    },
  );
});
