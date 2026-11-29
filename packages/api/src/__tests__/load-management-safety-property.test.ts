// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The safety spec's property test (I1 to I7): a model site (a service
// transformer with solar, a three-phase panel with per-phase limits, a
// three-phase and a single-phase circuit) and 2 to 5 stations of OCPP 1.6,
// 2.0.1 and 2.1 (A and W, single- and three-phase chargers and cars, unit
// boxes with budgets, limits per station or per EVSE, phase switching) runs
// the real per-site cycle against an in-memory site row. Stations answer,
// refuse, answer with an error, apply without answering, reboot, drop off and
// reconnect; cars come and go and follow phase choices; other writers send
// profiles and clears through the one rule of the API; the solar reading goes
// stale; a second worker takes the site over from one whose lease was lost.
// After every change at a station and every publish the test checks the
// station models (what they hold, the calls on their way, a new car on every
// EVSE), the CSMS records against them, and after every quiet cycle the
// minimums (I3).

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
  recordAllocationEntryReply: () => Promise.resolve(),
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
  const { chargingNeedsProfileId } = await import('@evtivity/lib/charging-profile-ids');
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

import {
  entriesAfterConfigSave,
  mightEnforceKw,
  parseAppliedAllocations,
} from '@evtivity/services/load-limit-entries';
import { chargingNeedsProfileId } from '@evtivity/lib/charging-profile-ids';
import { EPSILON_KW } from '@evtivity/services/load-management-model';
import {
  stationLimitedPerEvse,
  sessionProfileCapFrom,
} from '@evtivity/services/session-profile-cap';
import { iso15118SendDecision } from '@evtivity/services/iso15118-send-decision';
import { clearDepotPlanProfiles } from '@evtivity/services/charging-plan-dispatch';
import {
  recordTxProfileSend,
  recordTxProfileSendByIdentity,
} from '@evtivity/services/tx-profile-record';
import { applyStationLimitEvent, client } from '@evtivity/database';
import type { PubSubClient } from '@evtivity/lib';
import { loadManagementProfileConflict } from '../lib/load-management-profile-conflict.js';
import {
  applyEvent,
  checkCounted,
  checkCountedNodes,
  checkMinimums,
  checkNodes,
  checkPublishFence,
  checkRefusalBackoff,
  checkRetryFloor,
  checkSendFloors,
  checkHeldSend,
  checkLimitCheckSend,
  limitCheckHeld,
  minimumsRead,
  heldAtCycleStart,
  idleUnboundedStations,
  boxDefaultsNotInForce,
  defaultInBackoff,
  checkEvseDefaults,
  profileOf,
  creditMayStillHold,
  checkUnits,
  createStations,
  cycleView,
  fakeClaim,
  fakeFenceHolds,
  fakeWrite,
  runCycle,
  shared,
  storedRowsOf,
  type Answer,
  type Command,
  type Harness,
  type StationScript,
  type StoredProfileRow,
  mayEnforceKw,
} from './helpers/lm-property/harness.js';
import {
  type ModelProfile,
  type ModelStation,
  type Phase,
} from './helpers/lm-property/station-physics.js';
import { SITE_ID, type SiteSpec, type SolarState } from './helpers/lm-property/site-model.js';

const CYCLES = 5;
// The committed run; LM_PROPERTY_RUNS and LM_PROPERTY_SEED explore more cases or another seed.
const PROPERTY_RUNS = Number(process.env['LM_PROPERTY_RUNS'] ?? 3000);
const PROPERTY_SEED = Number(process.env['LM_PROPERTY_SEED'] ?? 20261125);
// LM_PROPERTY_REPLAY names a JSON file holding one printed counterexample: only it runs.
const REPLAY_FILE = process.env['LM_PROPERTY_REPLAY'];
const REPLAY: unknown = REPLAY_FILE == null ? null : JSON.parse(readFileSync(REPLAY_FILE, 'utf8'));
// Counterexamples kept as fixed cases: a retry between 0 and 6 A to a charging station
// whose A limit holds every phase (I10, seed 1 against the earlier retry floor).
// Then two cars of unknown phases on a box of W defaults and a station refusing
// every limit: a W floor of three phases and one D6 stop per cycle broke I2 (I11).
// Then charging stations reserved beside a station refusing every limit, their floors without
// room: a pending limit reply and a Charging Limit Check hold kept them out of D6 (I11).
// Then an ISO 15118 TxProfile resent by load management under the id of the refused one (I9,
// seeds 2 and 8): a load-managed station takes one TxProfile per session, load management's.
// Then a credit replacement refused once and left in force until its backoff passed (seed 1).
const REGRESSIONS: unknown[] = [
  [
    {
      transformerKw: 38,
      panelKw: 38,
      panelBreakerA: 68,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 68,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: true, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 2,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
  ],
  // Seed 3: a per-EVSE station whose unit box default was cut was sent 0 A while charging (I3).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 44,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: { budgetA: 16, phases: 1 },
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'evse',
          loadPriority: 1,
          minPowerKw: 3,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: { budgetA: 16, phases: 1 },
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 1,
          evse: 3,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 0,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 1, 0, 0, 0], ttlMs: 15000 },
    null,
  ],
  // A lost default sent again at a value that never went out: a raise in its box (I8a).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 40,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['W'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: 'evse_defaults_l1',
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: { budgetA: 16, phases: 1 },
          startLimitKw: null,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['accept', 'accept', 'reject'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [{ kind: 'resave', at: 10001, station: 0 }],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
  ],
  // A recompute while a reboot's resends were in flight raised a default of a box with an unknown one (I8a).
  [
    {
      transformerKw: 34,
      panelKw: 34,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 61,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: 'evse_defaults_l0',
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: { budgetA: 16, phases: 1 },
          startLimitKw: null,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['accept', 'silentApplied'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: true, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [{ kind: 'reboot', at: 12007, station: 0, downMs: 7994 }],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    { cycle: 3, atMs: 0 },
  ],
  // A station moved to EVSE defaults and back kept its retired station limit, whose
  // clear removed the new station limit of the same id (I4).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 40,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        { kind: 'method', at: 0, station: 1, to: 'evse_defaults_l0' },
        { kind: 'method', at: 14055, station: 1, to: null },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    { cycle: 1, atMs: 4054 },
  ],
  // Seed 1: a car on an idle EVSE of a station that ignores its 0 W pause draws 6 A.
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 6,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 32, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 5,
          minPowerKw: 0,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 3,
          phases: 3,
          maxA: 32,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 10001,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 1, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // Seed 4: an idle station of a one-phase unit box counted at three-phase idle floors (I3).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 51,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 6,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 3,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: { budgetA: 16, phases: 1 },
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 1], ttlMs: 15000 },
    null,
    [],
  ],
  // Seed 7: a EVSE defaults station of a one-phase box sent 0 A defaults while charging (I3).
  [
    {
      transformerKw: 34,
      panelKw: 34,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 40,
      singlePhaseBreakerA: 20,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: 1,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: 'evse_defaults_l0',
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: { budgetA: 16, phases: 1 },
          startLimitKw: null,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 1], ttlMs: 15000 },
    null,
    [],
  ],
  // Seed 7 again: the same station reporting W only, sent 0 W defaults (I3).
  [
    {
      transformerKw: 34,
      panelKw: 34,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 40,
      singlePhaseBreakerA: 20,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['W'],
          maxStackLevel: 1,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: 'evse_defaults_l0',
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: { budgetA: 16, phases: 1 },
          startLimitKw: null,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 1], ttlMs: 15000 },
    null,
    [],
  ],
  [
    {
      transformerKw: 34,
      panelKw: 34,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 40,
      singlePhaseBreakerA: 20,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['W'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: 'evse_defaults_l1',
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: { budgetA: 16, phases: 3 },
          startLimitKw: null,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 10001,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 10001,
          station: 0,
          evse: 2,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 1, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  [
    {
      transformerKw: 34,
      panelKw: 34,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 40,
      singlePhaseBreakerA: 20,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: ['W'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: 'evse_defaults_l1',
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: { budgetA: 16, phases: 3 },
          startLimitKw: null,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 20001,
          station: 1,
          evse: 2,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 20001,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 1, 0], ttlMs: 15000 },
    null,
    [],
  ],
  [
    {
      transformerKw: 34,
      panelKw: 34,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 60,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: ['W'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: 'evse_defaults_l1',
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: { budgetA: 16, phases: 3 },
          startLimitKw: null,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 1,
          evse: 2,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 0,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [1, 0, 0, 0, 0], ttlMs: 15000 },
    { cycle: 0, atMs: 1 },
    [],
  ],
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 4,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'stored',
          script: { answers: ['accept', 'silentApplied', 'accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 3,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 0,
          station: 1,
          evse: 2,
          phases: 1,
          maxA: 10,
          evsePhase: 3,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 32, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 5,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [{ kind: 'limitCheck', at: 0, cycle: 0, station: 0, state: 'open' }],
  ],
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 32, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 5,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [{ kind: 'limitCheck', at: 0, cycle: 0, station: 0, state: 'open' }],
  ],
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 42,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['callError', 'accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 32, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 5, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // Seed 6: a station refusing every limit charged beside two sessions at their floors; only
  // stations no limit bounds made the breach (I1 unavoidable breach).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
          pause: 'unproven',
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 2,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
          pause: 'ignored',
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 0,
          station: 1,
          evse: 2,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 10001,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 32,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // A W TxProfile of another sender on a connector-method station counts in full on every phase of its EVSE (I1).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: 'evse_defaults_l1',
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        { kind: 'txSend', at: 10001, station: 0, evse: 1, sender: 'plan', limitA: 10 },
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 1, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // Seed 1: a base limit cut held while a refused credit clear backs off (I1).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'stored',
          script: { answers: ['reject', 'accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 2,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // Seed 4: a DC session sent 0 while a Charging Limit Check reservation fills its circuit (I3).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A', 'W'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: true, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 1, 0], ttlMs: 15000 },
    null,
    [{ kind: 'limitCheck', at: 0, cycle: 0, station: 0, state: 'open' }],
  ],
  // Seed 5: a session below its minimum while a Charging Limit Check reservation fills a phase (I3).
  [
    {
      transformerKw: 30,
      panelKw: 40,
      panelBreakerA: 71,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: true, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 2,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 10, readings: [0, 2, 0, 0, 0], ttlMs: 15000 },
    null,
    [{ kind: 'limitCheck', at: 0, cycle: 0, station: 0, state: 'open' }],
  ],
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 40,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp2.0.1',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: true,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'evse',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'stored',
          script: { answers: ['accept', 'accept', 'callError'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        { kind: 'txSend', at: 1, station: 0, evse: 1, sender: 'iso15118', limitA: 6 },
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 43,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: true, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp2.1',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'evse',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: true, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: true, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: true, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 3, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['accept', 'reject', 'accept'], delaysMs: [0] },
        },
      ],
      [
        { kind: 'txSend', at: 1, station: 1, evse: 3, sender: 'iso15118', limitA: 6 },
        {
          kind: 'arrive',
          at: 0,
          station: 1,
          evse: 3,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // A credit replacement refused once stayed in force until its backoff passed, past
  // the circuit phase when two cars plugged in beside it (seed 1, cx-1b, I1).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 46,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: true, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: true, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: true, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 9,
          startCredit: { extraKw: 9, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['reject', 'accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 10001,
          station: 0,
          evse: 2,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 10001,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // The clear of a refused W credit counted it as an A limit, a third a phase: a raise
  // beside it passed the circuit phase (seed 3 at 15000 runs, I1).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: ['A', 'W'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['reject', 'accept'], delaysMs: [0] },
        },
      ],
      [],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // A refused clear of a refused credit replacement doubled the credit backoff: the
  // resend and the minimum came past the spec backoff (seed 3 at 15000 runs, cx-3b, I3).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 3,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['reject'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 16,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 1], ttlMs: 15000 },
    null,
    [],
  ],
  // A credit cut refused twice with its clear refused in between and backing off:
  // no lever left until the clear may go out (seed 1, cx-1c, I1 unavoidable breach).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 2, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['reject', 'accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 2,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 10001,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // A clear whose backoff ended just after a cycle's read is owed by the next cycle
  // (I3 timing), not excused away nor sent early (seed 1, cx-1d, I1 and I9).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 5,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 2, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['reject', 'accept'], delaysMs: [1] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 2,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // Two stations no limit bounds and the unmanaged load put a panel phase over: the
  // fixed load moves no more than they do (seed 1, cx-1e, I1 unavoidable breach).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 1,
      threePhaseBreakerA: 39,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: true, ratingA: 16, ratingKw: 21, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 2,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // A clear owed while a Charging Limit Check holds the station waits for the check
  // (seed 2, cx-2b, C5).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 37,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['reject', 'accept', 'callError'], delaysMs: [0, 2, 0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    { cycle: 0, atMs: 751 },
    [{ kind: 'limitCheck', at: 0, cycle: 4, station: 0, state: 'open' }],
  ],
  // A clear of the station limit answered while a later send of it waits came before it
  // on the wire: its Accepted kept the send's refusal from counting (seed 2, I9).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'stored',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [{ kind: 'resave', at: 0, station: 0 }],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    { cycle: 0, atMs: 0 },
    [],
  ],
  // A clear owed by a cycle that read the station offline (a drop): the next cycle
  // owes it, not the one that could not reach it (seed 3, I1).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 37,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['reject', 'accept'], delaysMs: [0] },
        },
      ],
      [
        { kind: 'drop', at: 31574, station: 1, downMs: 8427 },
        {
          kind: 'arrive',
          at: 2,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    { cycle: 0, atMs: 1 },
    [],
  ],
  // A clear of a credit of a known bound kept no bound while in flight: the raise claim
  // read it as unbounded and held the next station's floors one cycle more (seed 4, I3).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 4,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 2,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 1, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // A clear answered Accepted after the confirmation wait is no refusal (I9 backs off
  // refusals only), so the clear after the next refused credit is no early resend (seed 7).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 17,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: {
            answers: ['reject', 'accept', 'accept', 'accept', 'callError'],
            delaysMs: [0, 0, 5000, 0],
          },
        },
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // A refused credit cut resent and awaiting its reply owes no clear: the cycle after the
  // reply owes it (OCPP-J answers one call at a time; seed 4, lead decision, I1).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 37,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: {
            answers: ['callError', 'accept', 'callError', 'silentApplied'],
            delaysMs: [0, 2],
          },
        },
      ],
      [],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    { cycle: 0, atMs: 6501 },
    [],
  ],
  // A D6 stop of a station's only AC session raised its limit to the 6 A its DC session
  // needs only beside an AC one: past the stopped session's floor (seed 8, I11).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 51,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 32, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: true, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: true, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 10001,
          station: 1,
          evse: 3,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 0,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 1, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // A credit clear that got no answer is no refusal (I9 backs off refusals only, as for a
  // set): the cycle may send it again at once (seed 8).
  [
    {
      transformerKw: 47,
      panelKw: 47,
      panelBreakerA: 84,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 64,
      singlePhaseBreakerA: 20,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 3, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['reject', 'silentApplied', 'accept', 'accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: true, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [],
    ],
    { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
    { cycle: 3, atMs: 1 },
    [],
  ],
  // A minimum owed with no room on the path: the solar credit ended too soon to send, so the
  // transformer phase had no room for both minimums and the floors held the station (seed 12, I3).
  [
    {
      transformerKw: 30,
      panelKw: 32,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 57,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 9,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 10001,
          station: 1,
          evse: 1,
          phases: 3,
          maxA: 32,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 2, readings: [0, 0, 2, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // A station holding a W limit sent its next limit in A: its 6 A floor counted in W (one
  // phase's 6 A) went out as 2 A on three phases (seed 104, I3).
  [
    {
      transformerKw: 31,
      panelKw: 32,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 3, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: true,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 32, ratingKw: 20, rated: true, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: ['A', 'W'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 0,
          station: 2,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
        {
          kind: 'arrive',
          at: 0,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 1, readings: [0, 2, 0, 0, 0], ttlMs: 15000 },
    null,
    [],
  ],
  // A lost default of an idle EVSE resent at its last 6 A beside a station filling the circuit:
  // the resend is at most this cycle's value, 0 A here (seed 105, I1, I8 lead decision).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: true, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'none',
          script: {
            answers: ['accept', 'silentDropped', 'accept', 'reject', 'accept'],
            delaysMs: [0],
          },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: 'evse_defaults_l0',
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        { kind: 'reboot', at: 20001, station: 1, downMs: 1000 },
        {
          kind: 'arrive',
          at: 2,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 1, 0, 0], ttlMs: 15000 },
    { cycle: 0, atMs: 1 },
    [],
  ],
  // A D6 stop's 6 A default left on an idle EVSE of a station offline through the next cycle,
  // beside a station refusing its cut: no online session left to stop (seed 105, I11 lead decision).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: true, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'none',
          script: {
            answers: ['accept', 'silentDropped', 'accept', 'reject', 'accept'],
            delaysMs: [0],
          },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: 'evse_defaults_l0',
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        { kind: 'reboot', at: 28056, station: 1, downMs: 1945 },
        {
          kind: 'arrive',
          at: 2,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 1, 0, 0], ttlMs: 15000 },
    { cycle: 0, atMs: 1 },
    [],
  ],
  // The same, with the station going offline at the read of the cycle after the stop: its cut
  // is lost, so the next cycle that reaches it cuts it (seed 105, I11 lead decision).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: true, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: null,
          startEntry: 'none',
          script: {
            answers: ['accept', 'silentDropped', 'accept', 'reject', 'accept'],
            delaysMs: [0],
          },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: 'evse_defaults_l0',
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['accept'], delaysMs: [1] },
        },
      ],
      [
        { kind: 'reboot', at: 31751, station: 1, downMs: 1000 },
        {
          kind: 'arrive',
          at: 1752,
          station: 1,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [0, 0, 1, 0, 0], ttlMs: 15000 },
    { cycle: 0, atMs: 1751 },
    [],
  ],
  // Seed 7: a reserved station's credit replacement was capped at what its credit might
  // enforce, below the 6 A floor of the car charging there (I11).
  [
    {
      transformerKw: 30,
      panelKw: 30,
      panelBreakerA: 63,
      panelUnmanagedKw: 0,
      threePhaseBreakerA: 32,
      singlePhaseBreakerA: 16,
      strategy: 'equal_share',
    },
    [
      [
        {
          protocol: 'ocpp1.6',
          units: ['A'],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 1,
          refusesStationMax: false,
          reportsProfileId: false,
          limitMethod: null,
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: 2,
          startCredit: { extraKw: 1, validInMs: 1000 },
          startEntry: 'accepted',
          script: { answers: ['accept', 'accept', 'silentDropped'], delaysMs: [0] },
        },
        {
          protocol: 'ocpp1.6',
          units: [],
          maxStackLevel: null,
          single: false,
          singlePhaseCharger: false,
          wiringKnown: false,
          phaseSwitching: false,
          balancing: 'station',
          loadPriority: 1,
          minPowerKw: 0,
          refusesStationMax: true,
          reportsProfileId: false,
          limitMethod: 'evse_defaults_l0',
          evses: [
            { dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] },
          ],
          unit: null,
          startLimitKw: null,
          startCredit: null,
          startEntry: 'none',
          script: { answers: ['accept'], delaysMs: [0] },
        },
      ],
      [
        {
          kind: 'arrive',
          at: 30001,
          station: 0,
          evse: 1,
          phases: 1,
          maxA: 10,
          evsePhase: 1,
          refuses: false,
        },
      ],
    ],
    { creditKw: 0, readings: [1, 0, 0, 0, 0], ttlMs: 15000 },
    { cycle: 0, atMs: 1 },
    [],
  ],
];
// The seed 3 counterexample, run past the five cycles of the property (the carried clear rule).
const CARRIED_CLEAR_CASE = [
  {
    transformerKw: 30,
    panelKw: 30,
    panelBreakerA: 63,
    panelUnmanagedKw: 0,
    threePhaseBreakerA: 37,
    singlePhaseBreakerA: 16,
    strategy: 'equal_share',
  },
  [
    [
      {
        protocol: 'ocpp1.6',
        units: [],
        maxStackLevel: null,
        single: false,
        singlePhaseCharger: false,
        wiringKnown: false,
        phaseSwitching: false,
        balancing: 'station',
        loadPriority: 1,
        minPowerKw: 0,
        refusesStationMax: true,
        reportsProfileId: false,
        limitMethod: null,
        evses: [{ dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] }],
        unit: null,
        startLimitKw: null,
        startCredit: null,
        startEntry: 'accepted',
        script: { answers: ['accept'], delaysMs: [0] },
      },
      {
        protocol: 'ocpp1.6',
        units: [],
        maxStackLevel: null,
        single: false,
        singlePhaseCharger: false,
        wiringKnown: false,
        phaseSwitching: false,
        balancing: 'station',
        loadPriority: 1,
        minPowerKw: 1,
        refusesStationMax: false,
        reportsProfileId: false,
        limitMethod: null,
        evses: [{ dc: false, ratingA: 16, ratingKw: 20, rated: false, wiring: ['L1', 'L2', 'L3'] }],
        unit: null,
        startLimitKw: 2,
        startCredit: { extraKw: 1, validInMs: 1000 },
        startEntry: 'accepted',
        script: { answers: ['reject', 'accept'], delaysMs: [0] },
      },
    ],
    [
      { kind: 'drop', at: 31574, station: 1, downMs: 8427 },
      {
        kind: 'arrive',
        at: 2,
        station: 1,
        evse: 1,
        phases: 1,
        maxA: 10,
        evsePhase: 1,
        refuses: false,
      },
    ],
  ],
  { creditKw: 0, readings: [0, 0, 0, 0, 0], ttlMs: 15000 },
  { cycle: 0, atMs: 1 },
  [],
] as unknown as readonly [
  SiteSpec,
  readonly [StationSpec[], EventSpec[]],
  { creditKw: number; readings: number[]; ttlMs: number },
  OverlapSpec | null,
  EventSpec[],
];
const CYCLE_MS = 10_000;
// I10 liveness (state N): cycles an idle station may stay with no limit bounding it.
const LIVENESS_CYCLES = 2;
/** Decision 3 (b): a box default not known in force on an idle station is answered Accepted within this many cycles. */
const DEFAULT_LIVENESS_CYCLES = 2;
const START = Date.parse('2026-11-24T12:00:00Z');
const LM_ID = 1_000_000_000;

type EventSpec =
  | {
      kind: 'arrive';
      at: number;
      station: number;
      evse: number;
      phases: 1 | 3;
      maxA: number;
      evsePhase: 1 | 2 | 3;
      refuses: boolean;
    }
  | { kind: 'leave'; at: number; station: number; evse: number }
  | { kind: 'reboot'; at: number; station: number; downMs: number }
  | { kind: 'drop'; at: number; station: number; downMs: number }
  | { kind: 'writer'; at: number; station: number; action: number; level: number; limit: number }
  /**
   * A config save that turns load management off and on again while stations
   * hold their profiles, every clear of the turn off lost (B3).
   */
  | { kind: 'resave'; at: number; station: number }
  /**
   * Another sender's TxProfile for the transaction on `evse`, decided on a state
   * read before the station's method changed (I8d): the ISO 15118 computer, the
   * depot plan dispatch or a manual push, each recorded before its publish.
   */
  | {
      kind: 'txSend';
      at: number;
      station: number;
      evse: number;
      sender: 'iso15118' | 'plan' | 'push';
      limitA: number;
    }
  /**
   * A Charging Limit Check holds the station from the start of `cycle` on: a
   * run is open, test profiles await their clear, or the hold ends (C5).
   */
  | {
      kind: 'limitCheck';
      at: number;
      cycle: number;
      station: number;
      state: 'open' | 'pending' | 'none';
    }
  /**
   * The operator changes the station's limit method (the method route):
   * refused while the station charges (review M-b).
   */
  | {
      kind: 'method';
      at: number;
      station: number;
      to: 'station_max' | 'evse_defaults_l0' | 'evse_defaults_l1' | null;
    };

interface StationSpec {
  protocol: ModelStation['protocol'];
  units: Array<'A' | 'W'>;
  maxStackLevel: number | null;
  single: boolean;
  singlePhaseCharger: boolean;
  wiringKnown: boolean;
  phaseSwitching: boolean;
  balancing: 'station' | 'evse';
  loadPriority: number;
  minPowerKw: number;
  /** Refuses every station max profile (an ABL eM4 master with extenders). */
  refusesStationMax: boolean;
  /** An OCPP 2.x station that reports MaxExternalConstraintsId (B3: its credit ids are known). */
  reportsProfileId?: boolean;
  /** Held by EVSE defaults (I8): it refuses station max profiles and holds none at the start. */
  limitMethod?: 'evse_defaults_l0' | 'evse_defaults_l1' | null;
  evses: Array<{ dc: boolean; ratingA: number; ratingKw: number; rated: boolean; wiring: Phase[] }>;
  unit: { budgetA: number; phases: 1 | 3 } | null;
  startLimitKw: number | null;
  /** A credit profile (stack level 2) the station holds at the start, above its limit until `validInMs`. */
  startCredit: { extraKw: number; validInMs: number } | null;
  startEntry: 'accepted' | 'stored' | 'none';
  script: StationScript;
}

/** A worker whose lease is lost during a cycle, and the worker that takes the site over. */
interface OverlapSpec {
  cycle: number;
  atMs: number;
}

const PERMUTATIONS: Phase[][] = [
  ['L1', 'L2', 'L3'],
  ['L2', 'L3', 'L1'],
  ['L3', 'L1', 'L2'],
  ['L1', 'L3', 'L2'],
  ['L3', 'L2', 'L1'],
  ['L2', 'L1', 'L3'],
];

const answerArb = fc.constantFrom<Answer>(
  'accept',
  'accept',
  'accept',
  'accept',
  'reject',
  'callError',
  'silentApplied',
  'silentDropped',
);

const stationArb: fc.Arbitrary<StationSpec> = fc
  .record({
    protocol: fc.constantFrom<ModelStation['protocol']>('ocpp1.6', 'ocpp2.0.1', 'ocpp2.1'),
    units: fc.constantFrom<Array<'A' | 'W'>>([], ['W'], ['A'], ['A', 'W']),
    maxStackLevel: fc.constantFrom<number | null>(null, 1, 2, 3),
    single: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
    singlePhaseCharger: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
    wiringKnown: fc.boolean(),
    phaseSwitching: fc.boolean(),
    balancing: fc.constantFrom<'station' | 'evse'>('station', 'evse'),
    loadPriority: fc.integer({ min: 1, max: 9 }),
    minPowerKw: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 12 })),
    refusesStationMax: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
    reportsProfileId: fc.boolean(),
    limitMethod: fc.constantFrom<NonNullable<StationSpec['limitMethod']> | null>(
      null,
      null,
      null,
      null,
      'evse_defaults_l0',
      'evse_defaults_l1',
    ),
    evses: fc.array(
      fc.record({
        dc: fc.integer({ min: 0, max: 6 }).map((n) => n === 0),
        ratingA: fc.constantFrom(16, 32),
        ratingKw: fc.integer({ min: 20, max: 50 }),
        rated: fc.integer({ min: 0, max: 6 }).map((n) => n !== 0),
        wiring: fc.constantFrom(...PERMUTATIONS),
      }),
      { minLength: 1, maxLength: 3 },
    ),
    unit: fc.option(
      fc.record({
        budgetA: fc.integer({ min: 16, max: 40 }),
        phases: fc.constantFrom<1 | 3>(1, 3),
      }),
      { nil: null },
    ),
    startLimitKw: fc.option(fc.integer({ min: 2, max: 20 }), { nil: null }),
    startCredit: fc.option(
      fc.record({
        extraKw: fc.integer({ min: 1, max: 10 }),
        validInMs: fc.integer({ min: 1_000, max: 60_000 }),
      }),
      { nil: null },
    ),
    startEntry: fc.constantFrom<StationSpec['startEntry']>('accepted', 'stored', 'none'),
    script: fc.record({
      answers: fc.array(answerArb, { minLength: 1, maxLength: 6 }),
      delaysMs: fc.array(fc.integer({ min: 0, max: 8_000 }), { minLength: 1, maxLength: 4 }),
    }),
  })
  .map((s) => ({
    ...s,
    singlePhaseCharger: s.singlePhaseCharger && s.protocol !== 'ocpp1.6' && !s.single,
    // DC on the three-phase circuit only, never on a single-phase charger.
    evses: s.evses.map((e) => ({ ...e, dc: e.dc && !s.single && !s.singlePhaseCharger })),
    // A station whose stack level stops at 1 cannot hold a stack level 2 credit profile.
    // Any other may hold one the CSMS has no entry or copy of (a lost reply, entries
    // lost with a config save): counted unknown until its clear is answered (B3).
    startCredit: s.maxStackLevel === 1 || s.limitMethod != null ? null : s.startCredit,
    // A station on the connector method refuses station max profiles and holds none (I8).
    ...(s.limitMethod != null
      ? { refusesStationMax: true, startLimitKw: null, startEntry: 'none' as const }
      : {}),
  }));

const eventArb = (stations: number): fc.Arbitrary<EventSpec> =>
  fc.oneof(
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('method' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.integer({ min: 0, max: stations - 1 }),
        to: fc.constantFrom<Extract<EventSpec, { kind: 'method' }>['to']>(
          null,
          'station_max',
          'evse_defaults_l0',
          'evse_defaults_l1',
        ),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant('txSend' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.integer({ min: 0, max: stations - 1 }),
        evse: fc.integer({ min: 1, max: 3 }),
        sender: fc.constantFrom<'iso15118' | 'plan' | 'push'>('iso15118', 'plan', 'push'),
        limitA: fc.integer({ min: 6, max: 32 }),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('resave' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.constant(0),
      }),
    },
    {
      weight: 5,
      arbitrary: fc.record({
        kind: fc.constant('arrive' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.integer({ min: 0, max: stations - 1 }),
        evse: fc.integer({ min: 1, max: 3 }),
        phases: fc.constantFrom<1 | 3>(1, 3),
        maxA: fc.constantFrom(10, 16, 32),
        evsePhase: fc.constantFrom<1 | 2 | 3>(1, 2, 3),
        refuses: fc.boolean(),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant('leave' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.integer({ min: 0, max: stations - 1 }),
        evse: fc.integer({ min: 1, max: 3 }),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('reboot' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.integer({ min: 0, max: stations - 1 }),
        downMs: fc.integer({ min: 1_000, max: 20_000 }),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('drop' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.integer({ min: 0, max: stations - 1 }),
        downMs: fc.integer({ min: 1_000, max: 25_000 }),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant('writer' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.integer({ min: 0, max: stations - 1 }),
        action: fc.integer({ min: 0, max: 9 }),
        level: fc.integer({ min: 0, max: 3 }),
        limit: fc.integer({ min: 6, max: 100 }),
      }),
    },
  );

// Drawn after every other input, so the cases without a hold stay the ones the seeds drew before.
const limitCheckArb: fc.Arbitrary<Array<Extract<EventSpec, { kind: 'limitCheck' }>>> = fc.array(
  fc.record({
    kind: fc.constant('limitCheck' as const),
    at: fc.constant(0),
    cycle: fc.integer({ min: 0, max: CYCLES - 1 }),
    station: fc.integer({ min: 0, max: 4 }),
    state: fc.constantFrom<'open' | 'pending' | 'none'>('open', 'pending', 'none'),
  }),
  { maxLength: 3 },
);

const siteArb: fc.Arbitrary<SiteSpec> = fc.record({
  transformerKw: fc.integer({ min: 30, max: 120 }),
  panelKw: fc.integer({ min: 30, max: 120 }),
  panelBreakerA: fc.integer({ min: 63, max: 160 }),
  panelUnmanagedKw: fc.integer({ min: 0, max: 6 }),
  threePhaseBreakerA: fc.integer({ min: 32, max: 100 }),
  singlePhaseBreakerA: fc.integer({ min: 16, max: 50 }),
  strategy: fc.constantFrom<SiteSpec['strategy']>('equal_share', 'priority_based'),
});

const overlapArb: fc.Arbitrary<OverlapSpec | null> = fc.option(
  fc.record({
    cycle: fc.integer({ min: 0, max: CYCLES - 1 }),
    atMs: fc.integer({ min: 0, max: CYCLE_MS - 500 }),
  }),
  { nil: null },
);

const solarArb = fc.record({
  creditKw: fc.integer({ min: 0, max: 25 }),
  readings: fc.array(fc.integer({ min: 0, max: 9 }), { minLength: CYCLES, maxLength: CYCLES }),
  // From under one cycle to past the credit replacement, so credits are sent, refused and lapse.
  ttlMs: fc.integer({ min: 15_000, max: 600_000 }),
});

/** The limit unit and value of `kw` for a station that takes `units` (K01.FR.26: an A-only station holds no W limit). */
function startLimit(spec: StationSpec, kw: number): { unit: 'A' | 'W'; limit: number } {
  return spec.units.length > 0 && !spec.units.includes('W')
    ? { unit: 'A', limit: (kw * 1000) / (230 * (spec.single || spec.singlePhaseCharger ? 1 : 3)) }
    : { unit: 'W', limit: kw * 1000 };
}

/** The profiles a station holds at the start: its limit and a credit profile above it. */
function startProfiles(spec: StationSpec): ModelProfile[] {
  if (spec.startLimitKw == null) return [];
  const profiles: ModelProfile[] = [
    {
      id: LM_ID,
      purpose: 'ChargingStationMaxProfile',
      stackLevel: 1,
      evseId: 0,
      ...startLimit(spec, spec.startLimitKw),
    },
  ];
  if (spec.startCredit != null) {
    profiles.push({
      id: LM_ID + 1,
      purpose: 'ChargingStationMaxProfile',
      stackLevel: 2,
      evseId: 0,
      ...startLimit(spec, spec.startLimitKw + spec.startCredit.extraKw),
      validToMs: START + spec.startCredit.validInMs,
    });
  }
  return profiles;
}

/** The station accepts the limits load management sends it (not a station refusing station limits on that method). */
function acceptsLimits(m: ModelStation): boolean {
  return !(
    m.refusesStationMax === true &&
    (m.limitMethod == null || m.limitMethod === 'station_max')
  );
}

/** The station may take a stack level 2 credit profile (none reported, or 2 and up). */
function takesCredit(spec: StationSpec): boolean {
  return spec.maxStackLevel == null || spec.maxStackLevel >= 2;
}

/** The stored copy of a profile a station holds (`charging_profiles`, csms_set). */
function storedRow(stationId: string, p: ModelProfile): StoredProfileRow {
  return {
    stationId,
    profileData: {
      id: p.id,
      stackLevel: p.stackLevel,
      chargingProfilePurpose: p.purpose,
      chargingProfileKind: 'Absolute',
      evseId: p.evseId,
      ...(p.validToMs != null ? { validTo: new Date(p.validToMs).toISOString() } : {}),
      chargingSchedule: [
        {
          id: 1,
          chargingRateUnit: p.unit,
          chargingSchedulePeriod: [{ startPeriod: 0, limit: p.limit }],
        },
      ],
    },
  };
}

function modelOf(spec: StationSpec, index: number): ModelStation {
  const id = `sta_${String(index)}`;
  const units =
    spec.unit != null && spec.evses.length >= 2 && !spec.evses.some((e) => e.dc)
      ? [
          {
            id: `unt_${String(index)}`,
            budgetA: spec.unit.budgetA,
            phases: spec.single ? (1 as const) : spec.unit.phases,
          },
        ]
      : [];
  return {
    id,
    ocppId: `CS-${String(index)}`,
    protocol: spec.protocol,
    reportedUnits: spec.units,
    maxStackLevel: spec.maxStackLevel,
    circuit: spec.single ? 'single' : 'three',
    singlePhaseCharger: spec.singlePhaseCharger,
    wiringKnown: spec.wiringKnown,
    phaseSwitching: spec.phaseSwitching,
    balancing: spec.balancing,
    loadPriority: spec.loadPriority,
    evses: spec.evses.map((e, i) => {
      const phases = spec.single || spec.singlePhaseCharger ? 1 : 3;
      const kw = e.dc ? e.ratingKw : (e.ratingA * 230 * phases) / 1000;
      return {
        number: i + 1,
        kind: e.dc ? 'dc' : 'ac',
        ratingA: e.ratingA,
        ratingKw: kw,
        reportedKw: e.rated ? kw : null,
        unitId: units.length > 0 && i < 2 ? (units[0]?.id ?? null) : null,
        wiring: e.wiring,
      };
    }),
    units,
    profiles: startProfiles(spec),
    cars: new Map(),
    online: true,
    connection: 0,
    minPowerKw: spec.minPowerKw,
    refusesStationMax: spec.refusesStationMax,
    // No station is trusted to pause a car: each AC car keeps its 6 A (D6).
    pauseIgnored: true,
    reportsProfileId: spec.protocol !== 'ocpp1.6' && spec.reportsProfileId === true,
    limitMethod: spec.limitMethod ?? null,
  };
}

/** The payload of an other writer's command; `action` picks the writer, `level` its stack level. */
function writerCommand(
  model: ModelStation,
  e: Extract<EventSpec, { kind: 'writer' }>,
): {
  action: 'SetChargingProfile' | 'ClearChargingProfile' | 'UsePriorityCharging';
  payload: Record<string, unknown>;
} {
  const tx = [...model.cars.values()][0]?.transactionId;
  const schedule = (unit: 'A' | 'W', limit: number) => [
    { id: 1, chargingRateUnit: unit, chargingSchedulePeriod: [{ startPeriod: 0, limit }] },
  ];
  const set = (profile: Record<string, unknown>, evseId = 0) => ({
    action: 'SetChargingProfile' as const,
    payload: { evseId, chargingProfile: { chargingProfileKind: 'Absolute', ...profile } },
  });
  switch (e.action) {
    case 0:
      return set({
        id: 5,
        stackLevel: e.level,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
        chargingSchedule: schedule('W', e.limit * 1000),
      });
    case 1:
      return set({
        id: LM_ID + (e.level % 2),
        stackLevel: e.level,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
        chargingSchedule: schedule('W', e.limit * 1000),
      });
    case 2:
      return set(
        {
          id: 7,
          stackLevel: e.level,
          chargingProfilePurpose: 'TxDefaultProfile',
          chargingSchedule: schedule('A', e.limit),
        },
        e.level % 2,
      );
    case 3:
      return set(
        {
          id: 8,
          stackLevel: e.level,
          chargingProfilePurpose: 'TxProfile',
          transactionId: tx ?? 'tx-none',
          chargingSchedule: schedule('A', e.limit),
        },
        1,
      );
    case 4:
      return set(
        {
          id: tx != null ? chargingNeedsProfileId(model.ocppId, tx) : 9,
          stackLevel: 1,
          chargingProfilePurpose: 'TxProfile',
          transactionId: tx ?? 'tx-none',
          chargingSchedule: schedule('A', e.limit),
        },
        1,
      );
    case 5:
      return set(
        {
          id: 10,
          stackLevel: e.level,
          chargingProfilePurpose: 'PriorityCharging',
          transactionId: tx ?? 'tx-none',
          chargingSchedule: schedule('A', e.limit),
        },
        1,
      );
    case 6:
      return set({
        id: 11,
        stackLevel: e.level,
        chargingProfilePurpose: 'LocalGeneration',
        chargingSchedule: schedule('W', e.limit * 1000),
      });
    case 7:
      return {
        action: 'ClearChargingProfile',
        payload: { chargingProfileId: [LM_ID, LM_ID + 1, 5, 7][e.level] },
      };
    case 8:
      return {
        action: 'ClearChargingProfile',
        payload: {
          chargingProfileCriteria: {
            chargingProfilePurpose: 'ChargingStationMaxProfile',
            stackLevel: [0, 1, 2, null][e.level],
            evseId: 0,
          },
        },
      };
    default:
      return {
        action: 'UsePriorityCharging',
        payload: { transactionId: tx ?? 'tx-none', activate: true },
      };
  }
}

/** What the TxProfile probes saw: load-managed sessions, and sends to stations not managed. */
interface TxProfileProbes {
  /** TxProfiles other senders recorded and published to a station not load managed (I8d). */
  ledgerSends: number;
  /** Manual TxProfiles refused to a load-managed station (I8d). */
  pushesRefused: number;
  managedSessions: number;
  isoSendsElsewhere: number;
}

const QUARTER_HOUR_MS = 900_000;

/**
 * I8d: a load-managed station takes one TxProfile per session, load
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
  const loadManaged = new Set(h.models.filter(() => h.row.enabled).map((m) => m.ocppId));
  for (const m of h.models) {
    for (const [evseNumber, car] of m.cars) {
      const kind = m.evses.find((x) => x.number === evseNumber)?.kind ?? 'ac';
      const cap = sessionProfileCapFrom({
        transactionId: car.transactionId,
        stationDbId: m.id,
        kind,
        evPhases: car.phases === 3 ? 'L1L2L3' : `L${String(car.evsePhase)}`,
        tariffMaxCurrentA: null,
        circuit: null,
        loadManagementEnabled: h.row.enabled,
        appliedAllocations: h.row.appliedAllocations,
        managed: true,
        balancingMode: m.balancing,
        loadLimitMethod: m.limitMethod ?? null,
        evseNumber,
      });
      const decide = (station: typeof cap.station) =>
        iso15118SendDecision({
          iso15118Enabled: true,
          transactionId: car.transactionId,
          station,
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
      const decision = decide(cap.station);
      // The same session on a station off its circuit: the gate lets that one through.
      if (cap.station != null && decide({ ...cap.station, managed: false }).send) {
        counts.isoSendsElsewhere += 1;
      }
      if (!loadManaged.has(m.ocppId)) continue;
      counts.managedSessions += 1;
      if (decision.send) {
        h.violations.push(
          `I8d ${m.ocppId}: ISO 15118 TxProfile of ${String(decision.limitW)} W for ${car.transactionId} on EVSE ${String(evseNumber)} of a load-managed station`,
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
      `I8d ${command.stationId}: depot plan TxProfile ${JSON.stringify(command.payload)} to a load-managed station`,
    );
  }
}

interface CaseResult {
  h: Harness;
  txProbes: TxProfileProbes;
  limitCheckCycles: number;
  overlaps: number;
  quietCycles: number;
  owedChecked: number;
  /** Owed clears carried past a cycle that could not reach the station, then checked. */
  carriedClearsChecked: number;
  methodChanges: {
    done: number;
    refusedCharging: number;
    defaultClears: number;
    defaultReplaces: number;
  };
}

async function runCase(
  site: SiteSpec,
  specs: StationSpec[],
  events: EventSpec[],
  solarSpec: { creditKw: number; readings: number[]; ttlMs: number },
  overlap: OverlapSpec | null,
  cycles = CYCLES,
): Promise<CaseResult> {
  const models = specs.map(modelOf);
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
    acceptedIds: new Set(),
    latestDefault: new Map(),
    defaultSends: new Map(),
    defaultsUnconfirmed: new Map(),
    windowSendsChecked: 0,
    defaultsLivenessChecked: 0,
    defaultRefusals: new Map(),
    connectorOnce: new Set(),
    answeredIds: new Set(),
    limitUnits: new Map(),
    loggedCreditIds: new Map(),
    heldAtCycleStart: new Map(),
    pendingAtCycleStart: new Set(),
    heldChecked: 0,
    limitCheckHeld: new Set(),
    cycleReserved: [],
    idleUnbounded: new Map(),
    heldReleased: 0,
    refusedLimit: new Set(),
    lateIds: new Set(),
    trace: [],
    cycleIds: new Set(),
    foreignEvents: 0,
    stoppedTransactions: new Set(),
    sessionStops: new Map(),
    cyclesStarted: 0,
    cycleReadMs: 0,
    owedClears: new Map(),
    cyclesEnded: 0,
    carArrivals: new Map(),
    excusedIdle: 0,
    excusedStops: 0,
    unavoidable: 0,
    unreached: new Set(),
    offlineSinceRead: new Set(),
    sessionStopAudits: 0,
    staleAttempts: 0,
    creditSends: 0,
    evseDefaultsApplied: 0,
    refusals: new Map(),
    latestSend: new Map(),
    refusalsSeen: 0,
    chargingRetries: 0,
    sendFloorsChecked: 0,
    forgottenIds: new Set(),
    // The CSMS knows no limit of a station it has neither an entry nor a stored copy for,
    // until the station accepts one (I10).
    limitForgotten: new Set(
      specs.flatMap((s, i) => (s.startEntry === 'none' ? [`sta_${String(i)}`] : [])),
    ),
    // The CSMS cannot bound the credit of a station that takes one, has no entry
    // and no stored copy of a credit profile (B3).
    creditUnknown: new Set(
      specs.flatMap((s, i) =>
        takesCredit(s) &&
        (s.startEntry === 'none' ||
          (s.startEntry === 'stored' && (s.startCredit == null || s.startLimitKw == null)))
          ? [`sta_${String(i)}`]
          : [],
      ),
    ),
    clearIds: new Map(),
    creditClears: 0,
    creditClearFailures: 0,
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
  const methodChanges = { done: 0, refusedCharging: 0, defaultClears: 0, defaultReplaces: 0 };
  const quiet = { changes: 0 };
  const publishes: Command[] = [];
  h.publish = (command) => {
    checkPublishFence(h, command);
    checkRefusalBackoff(h, command);
    checkRetryFloor(h, command);
    checkSendFloors(h, command);
    checkHeldSend(h, command);
    checkLimitCheckSend(h, command);
    publishes.push(command);
    if (command.commandId != null) h.cycleIds.add(command.commandId);
    const clearedId = command.payload['chargingProfileId'];
    if (
      command.action === 'ClearChargingProfile' &&
      command.commandId != null &&
      typeof clearedId === 'number' &&
      clearedId > LM_ID + 1
    ) {
      methodChanges.defaultClears += 1;
    }
    // A default sent to an EVSE whose old default is retired replaces it by its id.
    const sentDefault = profileOf(command.payload);
    if (sentDefault?.purpose === 'TxDefaultProfile' && sentDefault.evseId > 0) {
      const model = models.find((m) => m.ocppId === command.stationId);
      const entry = (parseAppliedAllocations(h.row.appliedAllocations) ?? []).find(
        (x) => x.stationDbId === model?.id,
      );
      if (entry?.retiredDefaults?.some((d) => d.evseNumber === sentDefault.evseId) === true) {
        methodChanges.defaultReplaces += 1;
      }
    }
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

  const resaves = { count: 0 };
  let limitCheckCycles = 0;
  const txProbes: TxProfileProbes = {
    ledgerSends: 0,
    pushesRefused: 0,
    managedSessions: 0,
    isoSendsElsewhere: 0,
  };

  const stamp = (n: number): string => `tx-${String(n)}-${String(Date.now())}`;
  let sessions = 0;
  // Every station accepts at once and only cars come and go: the liveness of I10 is owed.
  const calm =
    specs.every(
      (spec) =>
        spec.script.answers.every((a) => a === 'accept') &&
        spec.script.delaysMs.every((d) => d === 0),
    ) && events.every((e) => e.kind === 'arrive' || e.kind === 'leave' || e.kind === 'limitCheck');
  for (const e of events) {
    // A Charging Limit Check changes at a cycle start, so every worker of the cycle reads it.
    if (e.kind === 'limitCheck') continue;
    setTimeout(() => {
      const model = models[e.station];
      if (model == null) return;
      quiet.changes += 1;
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
        // The ISO 15118 computer runs on NotifyEVChargingNeeds, an OCPP 2.x message.
        if (car == null || (e.sender === 'iso15118' && model.protocol === 'ocpp1.6')) return;
        // A load-managed station takes one TxProfile per session, load management's
        // (I8d): the ISO 15118 computer and the depot plan send it none, and the plan
        // runs on load-managed stations only.
        if (e.sender === 'plan' || (e.sender === 'iso15118' && h.row.enabled)) return;
        const commandId = randomUUID();
        const transactionId = car.transactionId;
        const limitW = e.limitA * 230 * car.phases;
        const payload: Record<string, unknown> =
          e.sender === 'push'
            ? {
                evseId: e.evse,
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
                      chargingSchedulePeriod: [{ startPeriod: 0, limit: e.limitA }],
                    },
                  ],
                },
              }
            : {
                evseId: e.evse,
                chargingProfile: {
                  id: chargingNeedsProfileId(model.ocppId, transactionId),
                  stackLevel: 1,
                  chargingProfilePurpose: 'TxProfile',
                  chargingProfileKind: 'Absolute',
                  transactionId,
                  chargingSchedule: [
                    {
                      id: 1,
                      startSchedule: new Date().toISOString(),
                      chargingRateUnit: 'W',
                      chargingSchedulePeriod: [{ startPeriod: 0, limit: limitW }],
                    },
                  ],
                },
              };
        void (async () => {
          if (e.sender === 'push') {
            const conflict = await loadManagementProfileConflict(
              model.ocppId,
              'SetChargingProfile',
              payload,
              { maxExternalId: null },
            );
            if (conflict != null) {
              txProbes.pushesRefused += 1;
              return;
            }
            if (h.row.enabled) {
              h.violations.push(
                `I8d ${model.ocppId}: manual TxProfile for ${transactionId} not refused on a load-managed station`,
              );
            }
            await recordTxProfileSendByIdentity(client, model.ocppId, payload, commandId);
          } else {
            // The ISO 15118 computer replaces the EVSE limit record of the transaction first.
            if (e.sender === 'iso15118') {
              await applyStationLimitEvent(client, model.id, {
                type: 'evseSend',
                transactionId,
                commandId,
                kw: limitW / 1000,
              });
            }
            await recordTxProfileSend(client, model.id, payload, commandId);
          }
          txProbes.ledgerSends += 1;
          h.publish({
            stationId: model.ocppId,
            action: 'SetChargingProfile',
            payload,
            commandId,
            writer: true,
          });
        })();
      } else if (e.kind === 'resave') {
        // Every station keeps what it holds; the CSMS knows none of it any more,
        // its refusal backoffs (I9) included.
        h.row.appliedAllocations = entriesAfterConfigSave(h.row.appliedAllocations, {
          turnsOff: true,
        });
        h.row.appliedAt = null;
        h.refusals.clear();
        resaves.count += 1;
        // Answers still to come (also of a call the station ran without answering).
        for (const commandId of h.latestSend.values()) h.forgottenIds.add(commandId);
        for (const m of models) h.limitForgotten.add(m.id);
        // The turn off's clears are not confirmed: every credit is unknown again.
        h.clearIds.clear();
        specs.forEach((s, i) => {
          if (takesCredit(s)) h.creditUnknown.add(`sta_${String(i)}`);
        });
        check('load management was turned off and on again');
      } else if (e.kind === 'method') {
        if ((model.limitMethod ?? null) === e.to) return;
        // The route refuses a change while the station has an active session (409).
        if (model.cars.size > 0) {
          methodChanges.refusedCharging += 1;
          return;
        }
        methodChanges.done += 1;
        model.limitMethod = e.to;
        // The route: the method stored, the station limit record unknown, nothing
        // cleared (the cycle clears what the old method left once it is not needed).
        h.row.appliedAt = null;
        applyEvent(h, model, {
          type: 'methodChanged',
          toEvseDefaults: e.to === 'evse_defaults_l0' || e.to === 'evse_defaults_l1',
        });
        check(`${model.ocppId} limit method changed to ${String(e.to)}`);
      } else if (e.kind === 'reboot' || e.kind === 'drop') {
        if (!model.online) return;
        model.online = false;
        h.unreached.add(model.id);
        h.offlineSinceRead.add(model.id);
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
          quiet.changes += 1;
          model.online = true;
          if (e.kind === 'reboot') {
            applyEvent(h, model, { type: 'boot' });
            // A boot leaves the CSMS no known limit of the station (I10): it owes nothing
            // until the station accepts a new one, as after a config save.
            for (const [key, id] of h.latestSend) {
              if (key.startsWith(`${model.ocppId}|`)) h.forgottenIds.add(id);
            }
            h.limitForgotten.add(model.id);
          }
          check(`${model.ocppId} back online`);
        }, e.downMs);
      } else {
        const command = writerCommand(model, e);
        void loadManagementProfileConflict(model.ocppId, command.action, command.payload, {
          maxExternalId: null,
        }).then((conflict) => {
          if (conflict != null) return;
          h.publish({
            stationId: model.ocppId,
            action: command.action,
            payload: command.payload,
            writer: true,
          });
        });
      }
    }, e.at);
  }
  // Cars follow a phase choice after a while.
  const follow = setInterval(() => {
    const nowMs = Date.now();
    for (const m of models) {
      for (const car of m.cars.values()) {
        if (car.switchTo != null && car.switchTo.atMs <= nowMs) {
          quiet.changes += 1;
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
  let quietCycles = 0;
  let quietBefore = false;
  // I3: stations that became owed during the cycle before (lead decision 2026-11-26).
  let owedNext = new Set<string>();
  let owedChecked = 0;
  const carriedClears = new Set<string>();
  let carriedClearsChecked = 0;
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
    quiet.changes = 0;
    for (const e of events) {
      if (e.kind !== 'limitCheck' || e.cycle !== cycle) continue;
      const model = models[e.station];
      if (model == null) continue;
      quiet.changes += 1;
      model.limitCheck =
        e.state === 'none'
          ? null
          : { open: e.state === 'open', pendingTestProfiles: e.state === 'pending' ? 1 : 0 };
    }
    h.limitCheckHeld = new Set(models.filter((m) => limitCheckHeld(m)).map((m) => m.id));
    h.cycleReserved = [];
    h.foreignEvents = 0;
    h.cycleIds.clear();
    const from = publishes.length;
    const resavesBefore = resaves.count;
    const offlineAtStart = new Set(models.filter((m) => !m.online).map((m) => m.id));
    // I10: the charging stations no limit bounds as this cycle reads them are sent nothing.
    h.heldAtCycleStart = await heldAtCycleStart(h, site, solar);
    h.heldChecked += h.heldAtCycleStart.size;
    // I5: every online station whose limit is not confirmed (awaiting or lost)
    // at the start of the cycle is sent its station limit again in it.
    const cycleStartMs = Date.now();
    h.cyclesStarted += 1;
    h.cycleReadMs = cycleStartMs;
    const reachedAtRead = new Set(h.models.filter((m) => m.online).map((m) => m.id));
    for (const m of h.models) if (!m.online) h.unreached.add(m.id);
    h.offlineSinceRead.clear();
    // I3 of this cycle is judged at its read, from the harness's own bookkeeping.
    const read = minimumsRead(h, site, cycleStartMs);
    // What each station may enforce when the cycle reads, by the harness's own station models.
    const decidedKw = new Map(models.map((m) => [m.id, mayEnforceKw(h, m, cycleStartMs)]));
    const owed = (parseAppliedAllocations(h.row.appliedAllocations) ?? [])
      .filter((e) => e.limit.state === 'awaiting' || e.limit.state === 'lost')
      .map((e) => {
        const model = models.find((m) => m.id === e.stationDbId);
        const acCharging =
          model != null &&
          [...model.cars.keys()].some(
            (n) => model.evses.find((x) => x.number === n)?.kind === 'ac',
          );
        return { entry: e, model, charging: (model?.cars.size ?? 0) > 0, acCharging };
      })
      // A station on the connector method is sent no station limit (I8), and one a Charging
      // Limit Check holds nothing (C5): they owe none.
      .filter(
        ({ model }) =>
          model?.online === true &&
          !h.limitCheckHeld.has(model.id) &&
          (model.limitMethod == null || model.limitMethod === 'station_max'),
      );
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
    for (let waited = 0; waited < 2 * CYCLE_MS && done.count < expected; waited += 250) {
      await vi.advanceTimersByTimeAsync(250);
    }
    await Promise.all(runs);
    // C5: every allocation of the cycle counted a held station as reserved, a station
    // with a test profile to clear at its maximum at least.
    for (const id of h.limitCheckHeld) {
      const model = models.find((m) => m.id === id);
      if (model == null) continue;
      limitCheckCycles += 1;
      const maximumKw = model.evses.every((x) => x.reportedKw != null)
        ? model.evses.reduce((sum, x) => sum + (x.reportedKw ?? 0), 0)
        : null;
      for (const reserved of h.cycleReserved) {
        const kw = reserved.get(id);
        const short =
          kw == null ||
          ((model.limitCheck?.pendingTestProfiles ?? 0) > 0 &&
            maximumKw != null &&
            kw < maximumKw - EPSILON_KW);
        if (short) {
          h.violations.push(
            `C5 ${model.ocppId}: held by a Charging Limit Check (${JSON.stringify(model.limitCheck)}) but reserved at ${String(kw)} kW of ${String(maximumKw)} kW in cycle ${String(cycle)}`,
          );
        }
      }
    }
    // The CSMS's other TxProfile senders run on the state the cycle left (I8).
    await probeTxProfiles(h, site, solar, txProbes);
    // Let the cycle's commands be answered before the next one.
    await vi.advanceTimersByTimeAsync(Math.max(0, CYCLE_MS - 250));
    h.cyclesEnded += 1;
    for (const id of [...h.unreached]) {
      const reached = reachedAtRead.has(id) && !h.offlineSinceRead.has(id);
      if (reached && (h.pending.get(id)?.length ?? 0) === 0) h.unreached.delete(id);
    }
    const sent = publishes.slice(from);
    // A clear owed by the next cycle (I3 timing) goes out in it while the credit may hold.
    for (const [id, owedIn] of [...h.owedClears]) {
      if (owedIn >= h.cyclesStarted) continue;
      h.owedClears.delete(id);
      const model = models.find((m) => m.id === id);
      if (model == null || !creditMayStillHold(model, Date.now())) continue;
      // A station offline when the cycle read it, or now, cannot be sent the clear:
      // the next cycle owes it.
      if (offlineAtStart.has(model.id) || !model.online) {
        h.owedClears.set(id, h.cyclesStarted);
        carriedClears.add(id);
        continue;
      }
      // An accepted credit or an answered clear ended the refusal: nothing is owed.
      if (!h.refusals.has(`${model.ocppId}|creditClear`)) continue;
      if (resaves.count !== resavesBefore) continue;
      // A held station is sent nothing (I10), one a Charging Limit Check holds no profile (C5).
      if (h.heldAtCycleStart.has(model.id) || limitCheckHeld(model)) continue;
      if (carriedClears.delete(id)) carriedClearsChecked += 1;
      const cleared = sent.some(
        (c) =>
          c.stationId === model.ocppId &&
          (c.action === 'ClearChargingProfile' || profileOf(c.payload)?.stackLevel === 2),
      );
      if (!cleared) {
        h.violations.push(
          `I1 ${model.ocppId}: the clear owed by cycle ${String(owedIn + 1)} was not sent in it rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
        );
      }
    }
    // A config save during the cycle made every record unknown: the next cycle owes them.
    const owedNow = resaves.count === resavesBefore ? owed : [];
    for (const { entry, model, charging, acCharging } of owedNow) {
      if (model == null) continue;
      const resent = sent.some((c) => {
        if (c.stationId !== model.ocppId || c.action !== 'SetChargingProfile') return false;
        const profile = c.payload['chargingProfile'] as Record<string, unknown> | undefined;
        return (
          profile?.['chargingProfilePurpose'] === 'ChargingStationMaxProfile' &&
          profile['stackLevel'] === 1
        );
      });
      // Never 0 W to a charging station: one that might enforce nothing (a known
      // 0 W limit) or has no floor (DC only) and no room is held until the room grows (I10).
      const after = (parseAppliedAllocations(h.row.appliedAllocations) ?? []).find(
        (e) => e.stationDbId === model.id,
      );
      const afterMight = after == null ? null : mightEnforceKw(after, { nowMs: Date.now() });
      // The cycle decided on the record it read: a boot that lands after that read makes
      // the record unknown, which the next cycle owes, not this one.
      const decidedMight = decidedKw.get(model.id) ?? null;
      const zeroAtDecision =
        (afterMight != null && afterMight <= EPSILON_KW) ||
        (decidedMight != null && decidedMight <= EPSILON_KW && after?.limit.state === 'unknown');
      // A station charging DC only at the start of the cycle has no 6 A floor: with
      // no room its retry would be 0 W.
      // A charging station no limit bounds is owed nothing until its sessions end (I10).
      if (
        !resent &&
        charging &&
        (h.heldAtCycleStart.has(model.id) || zeroAtDecision || !acCharging)
      ) {
        continue;
      }
      if (!resent) {
        h.violations.push(
          `I5 ${model.ocppId} (${entry.limit.state}) online and not sent its limit in cycle ${String(cycle)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
        );
      }
    }
    // I3 for a cycle that allocated on a state every station had answered
    // (the cycle before was quiet) and that was quiet itself: every limit
    // answered within the confirmation wait (a later answer is lost for the
    // cycle, so its raises wait), nothing changed at a station, no call still
    // on its way. With
    // the energy assets unknown the cycle raises no limit (the failure model),
    // so the minimums are owed only by a cycle that read them.
    const quietNow =
      quiet.changes === 0 &&
      h.foreignEvents === 0 &&
      models.every((m) => m.online) &&
      [...h.pending.values()].every((list) => list.length === 0) &&
      sent.every(
        (c) => c.commandId != null && h.acceptedIds.has(c.commandId) && !h.lateIds.has(c.commandId),
      );
    if (quietNow && quietBefore && !solar.unknown) {
      quietCycles += 1;
      checkMinimums(h, site, solar, `end of cycle ${String(cycle)}`, read);
      owedChecked += owedNext.size;
    } else if (quietNow && !solar.unknown && owedNext.size > 0) {
      // An obligation that arose during the cycle before is owed by this one: its
      // stations are held to I3 even when the cycle before was not quiet.
      const before = h.violations.length;
      checkMinimums(
        h,
        site,
        solar,
        `end of cycle ${String(cycle)} (owed since cycle ${String(cycle - 1)})`,
        read,
      );
      const owedOcpp = models.filter((m) => owedNext.has(m.id)).map((m) => m.ocppId);
      const found = h.violations.splice(before);
      h.violations.push(
        ...found.filter((v) =>
          owedOcpp.some((id) => v.startsWith(`I3 ${id}:`) || v.startsWith(`I3 ${id} `)),
        ),
      );
      owedChecked += owedNext.size;
    }
    // An obligation stays owed until a quiet cycle has checked it.
    const owedJudged = quietNow && !solar.unknown;
    quietBefore = quietNow;
    // The stations owed at the end of this cycle that this cycle's read did not owe.
    const owedAfter = minimumsRead(h, site).owed;
    owedNext = new Set([
      ...(owedJudged ? [] : owedNext),
      ...[...owedAfter].filter((id) => !read.owed.has(id)),
    ]);
    // I10 liveness: a station idle with no limit bounding it gets an accepted limit
    // within LIVENESS_CYCLES cycles, when it answers every limit it is sent.
    const idle = await idleUnboundedStations(h, site, solar);
    for (const m of models) {
      const count = h.idleUnbounded.get(m.id) ?? 0;
      // Load management sends a station a Charging Limit Check holds nothing (C5).
      if (!idle.has(m.id) || h.limitCheckHeld.has(m.id)) {
        if (count > 0) h.heldReleased += 1;
        h.idleUnbounded.delete(m.id);
        continue;
      }
      h.idleUnbounded.set(m.id, count + 1);
      if (count + 1 > LIVENESS_CYCLES && calm && acceptsLimits(m)) {
        h.violations.push(
          `I10 liveness ${m.ocppId}: idle with no limit bounding it for ${String(count + 1)} cycles at the end of cycle ${String(cycle)} ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
        );
      }
    }
    // Decision 3 (b): on an idle connector station every box default is known in force
    // within DEFAULT_LIVENESS_CYCLES cycles in which the station answered all it was sent
    // Accepted in time; a cycle with another answer, or a refusal still in its backoff, does
    // not count (a refused default counts as answered only once it is accepted).
    for (const m of models) {
      const open = boxDefaultsNotInForce(h, m);
      if (open.length === 0 || !m.online || m.cars.size > 0 || h.limitCheckHeld.has(m.id)) {
        h.defaultsUnconfirmed.delete(m.id);
        continue;
      }
      const acceptedAll = sent
        .filter((c) => c.stationId === m.ocppId)
        .every(
          (c) =>
            c.commandId != null && h.acceptedIds.has(c.commandId) && !h.lateIds.has(c.commandId),
        );
      if (!acceptedAll || open.some((n) => defaultInBackoff(h, m, n))) continue;
      const count = (h.defaultsUnconfirmed.get(m.id) ?? 0) + 1;
      h.defaultsUnconfirmed.set(m.id, count);
      h.defaultsLivenessChecked += 1;
      if (count > DEFAULT_LIVENESS_CYCLES) {
        h.violations.push(
          `I8b liveness ${m.ocppId}: idle with box defaults ${open.join(',')} not known in force for ${String(count)} cycles at the end of cycle ${String(cycle)} ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
        );
      }
    }
  }
  clearInterval(follow);
  await Promise.all(counted);
  return {
    h,
    txProbes,
    limitCheckCycles,
    overlaps,
    quietCycles,
    owedChecked,
    carriedClearsChecked,
    methodChanges,
  };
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

/** A case printed before the Charging Limit Check holds were drawn runs with none. */
function withNoLimitCheck(example: unknown): unknown {
  return Array.isArray(example) && example.length === 4 ? [...(example as unknown[]), []] : example;
}

/**
 * True when the site starts safe: whatever cars plug in under what the
 * stations hold at the start fits every node, phase and unit box.
 */
function startsSafe(site: SiteSpec, specs: StationSpec[]): boolean {
  const solar: SolarState = { creditKw: 0, freshUntilMs: null, unknown: false };
  const probe = {
    models: specs.map(modelOf),
    violations: [] as string[],
    pending: new Map(),
    row: { enabled: true, appliedAllocations: null, appliedAt: null, fence: 0 },
    trace: [],
    connectorOnce: new Set(),
    strictNodes: true,
  } as unknown as Harness;
  checkCountedNodes(probe, site, solar, 'start');
  checkUnits(probe, 'start');
  return probe.violations.length === 0;
}

describe('load management safety property (I1 to I7)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    shared.harness = null;
  });

  // A refused credit cut and clear: the clear's backoff ends just after the 630 read, so
  // the 640 cycle owes it, but it reads the station offline (a drop). The 650 cycle, the
  // first that reaches it, owes the clear (seed 3, 06657ca2a). Five cycles end at 640,
  // so this case runs seven.
  it('owes a clear carried past an offline cycle to the next cycle that reaches the station', async () => {
    const [site, [specs, events], solarSpec, overlap, limitChecks] = CARRIED_CLEAR_CASE;
    const result = await runCase(site, specs, [...events, ...limitChecks], solarSpec, overlap, 7);
    expect(result.h.violations).toEqual([]);
    expect(result.carriedClearsChecked).toBeGreaterThan(0);
  });

  it(
    'keeps every node, phase and unit box within its limit, never counts a station below what it may enforce, gives every session its minimum and lets no stale worker send',
    { timeout: 300_000 },
    async () => {
      let overlaps = 0;
      let quietCycles = 0;
      let staleAttempts = 0;
      let creditSends = 0;
      let evseDefaultLimits = 0;
      let refusalsSeen = 0;
      let chargingRetries = 0;
      let sendFloors = 0;
      let creditClears = 0;
      let creditClearFailures = 0;
      let heldChecked = 0;
      let windowSends = 0;
      let livenessChecks = 0;
      let heldReleased = 0;
      let owedChecked = 0;
      let excusedIdle = 0;
      let excusedStops = 0;
      let unavoidable = 0;
      const methods = { done: 0, refusedCharging: 0, defaultClears: 0, defaultReplaces: 0 };
      const txProbes: TxProfileProbes = {
        ledgerSends: 0,
        pushesRefused: 0,
        managedSessions: 0,
        isoSendsElsewhere: 0,
      };
      let limitCheckCycles = 0;
      await fc.assert(
        fc.asyncProperty(
          siteArb,
          fc
            .integer({ min: 2, max: 5 })
            .chain((n) =>
              fc.tuple(
                fc.tuple(...Array.from({ length: n }, () => stationArb)),
                fc.array(eventArb(n), { minLength: 0, maxLength: 24 }),
                fc.boolean(),
              ),
            )
            // A calm case (half of them): every station answers at once and only
            // cars arrive and leave, so cycles go quiet and the minimums (I3)
            // are checked; the other cases run the full failure model.
            .map(([specs, events, calm]): readonly [StationSpec[], EventSpec[]] =>
              calm
                ? ([
                    specs.map((spec) => ({
                      ...spec,
                      script: { answers: ['accept'], delaysMs: [0] },
                    })),
                    events.filter((e) => e.kind === 'arrive' || e.kind === 'leave'),
                  ] as const)
                : ([specs, events] as const),
            ),
          solarArb,
          overlapArb,
          limitCheckArb,
          async (site, [specs, events], solarSpec, overlap, limitChecks) => {
            // The site must start safe: whatever cars plug in under the limits the
            // stations hold at the start fits every node, phase and unit box.
            vi.clearAllTimers();
            vi.setSystemTime(START);
            fc.pre(startsSafe(site, specs));
            const result = await runCase(
              site,
              specs,
              [...events, ...limitChecks],
              solarSpec,
              overlap,
            );
            overlaps += result.overlaps;
            quietCycles += result.quietCycles;
            staleAttempts += result.h.staleAttempts;
            creditSends += result.h.creditSends;
            evseDefaultLimits += result.h.evseDefaultsApplied;
            refusalsSeen += result.h.refusalsSeen;
            chargingRetries += result.h.chargingRetries;
            sendFloors += result.h.sendFloorsChecked;
            creditClears += result.h.creditClears;
            creditClearFailures += result.h.creditClearFailures;
            heldChecked += result.h.heldChecked;
            windowSends += result.h.windowSendsChecked;
            livenessChecks += result.h.defaultsLivenessChecked;
            heldReleased += result.h.heldReleased;
            owedChecked += result.owedChecked;
            excusedIdle += result.h.excusedIdle;
            excusedStops += result.h.excusedStops;
            unavoidable += result.h.unavoidable;
            methods.done += result.methodChanges.done;
            methods.refusedCharging += result.methodChanges.refusedCharging;
            methods.defaultClears += result.methodChanges.defaultClears;
            methods.defaultReplaces += result.methodChanges.defaultReplaces;
            txProbes.ledgerSends += result.txProbes.ledgerSends;
            txProbes.pushesRefused += result.txProbes.pushesRefused;
            txProbes.managedSessions += result.txProbes.managedSessions;
            limitCheckCycles += result.limitCheckCycles;
            txProbes.isoSendsElsewhere += result.txProbes.isoSendsElsewhere;
            expect(result.h.violations).toEqual([]);
          },
        ),
        REPLAY == null
          ? {
              numRuns: PROPERTY_RUNS,
              seed: PROPERTY_SEED,
              examples: REGRESSIONS.map(withNoLimitCheck) as never[],
            }
          : {
              numRuns: 1,
              seed: PROPERTY_SEED,
              examples: [withNoLimitCheck(REPLAY) as never],
              endOnFailure: true,
            },
      );
      if (REPLAY != null) return;
      // A run that never sends a credit profile does not test the credit path (review H1).
      expect(creditSends).toBeGreaterThan(0);
      // Stations on the connector method held by their defaults (I8).
      expect(evseDefaultLimits).toBeGreaterThan(0);
      // Nor one without refusals (I9) or retries to a charging station (I10).
      expect(refusalsSeen).toBeGreaterThan(0);
      expect(chargingRetries).toBeGreaterThan(0);
      // Nor one that sends no limit to a station or EVSE with an AC car (I11 floors).
      expect(sendFloors).toBeGreaterThan(0);
      // Nor one without charging stations held until their sessions end, and released after (I10).
      expect(heldChecked).toBeGreaterThan(0);
      expect(heldReleased).toBeGreaterThan(0);
      // Nor one without obligations that arose during a cycle, checked by the next (I3).
      expect(owedChecked).toBeGreaterThan(0);
      // Nor one without clears of unknown credit profiles, failed ones included (B3).
      expect(creditClears).toBeGreaterThan(0);
      expect(creditClearFailures).toBeGreaterThan(0);
      // Nor one whose cycles almost never go quiet: I3 is checked only then (review M3).
      expect(quietCycles).toBeGreaterThan(PROPERTY_RUNS / 10);
      // Nor one without method changes both ways, refused ones while charging, and
      // retired defaults cleared or replaced by the new method's default (M1).
      expect(methods.done).toBeGreaterThan(0);
      expect(methods.refusedCharging).toBeGreaterThan(0);
      expect(methods.defaultClears + methods.defaultReplaces).toBeGreaterThan(0);
      // Nor one without a lost default window and an idle station waiting on its defaults (decision 3).
      expect(windowSends).toBeGreaterThan(0);
      expect(livenessChecks).toBeGreaterThan(0);
      // Nor one whose TxProfile probes never met a load-managed session or a refused
      // manual TxProfile, or whose ISO 15118 computer never sends to a station not managed (I8d).
      expect(txProbes.managedSessions).toBeGreaterThan(0);
      expect(txProbes.pushesRefused).toBeGreaterThan(0);
      expect(txProbes.isoSendsElsewhere).toBeGreaterThan(0);
      // Nor one without station cycles held by a Charging Limit Check (C5).
      expect(limitCheckCycles).toBeGreaterThan(0);
      // Nor one whose bounded idle window (I11) is never met.
      expect(excusedIdle).toBeGreaterThan(0);
      console.info(
        `load management property: ${String(PROPERTY_RUNS)} cases, ${String(overlaps)} worker takeovers (${String(staleAttempts)} stale writes refused), ${String(creditSends)} credit profiles sent, ${String(evseDefaultLimits)} EVSE defaults applied, ${String(refusalsSeen)} refusals and ${String(chargingRetries)} retries to charging stations checked (none at 0 or below the allowance), ${String(sendFloors)} limits sent beside AC cars checked against their floors, ${String(heldChecked)} station cycles held while charging (${String(heldReleased)} released with a limit), ${String(creditClears)} unknown credit clears (${String(creditClearFailures)} failed), ${String(quietCycles)} quiet cycles checked for minimums (${String(owedChecked)} obligations from the cycle before), ${String(methods.done)} method changes (${String(methods.refusedCharging)} refused while charging, ${String(methods.defaultClears)} retired defaults cleared, ${String(methods.defaultReplaces)} replaced), ${String(windowSends)} defaults sent in a lost default window, ${String(livenessChecks)} idle cycles with a box default not in force, ${String(txProbes.ledgerSends)} TxProfiles of other senders recorded and sent to stations not managed, ${String(txProbes.pushesRefused)} manual TxProfiles refused, ${String(txProbes.managedSessions)} load-managed sessions probed for TxProfiles (${String(txProbes.isoSendsElsewhere)} ISO 15118 sends to stations not managed), ${String(limitCheckCycles)} station cycles held by a Charging Limit Check, ${String(excusedIdle)} breaches within the idle window and ${String(excusedStops)} within a D6 stop window (I11), ${String(unavoidable)} made entirely of stations no limit bounds`,
      );
    },
  );
});
