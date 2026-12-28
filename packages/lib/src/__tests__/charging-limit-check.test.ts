// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  buildTestProfileRequest,
  compositeEquals,
  compositeGate,
  closeOpenSteps,
  compositeHolds,
  compositeReading,
  emptyStep,
  evseTestLimit,
  knownProfileOf,
  isLimitCheckProfileId,
  limitCheckAwaitingConfirmation,
  limitCheckProfileId,
  limitCheckShapeOrder,
  limitCheckStepOrder,
  limitMethodStatus,
  passedMethod,
  shapeOutcome,
  shapePassed,
  shapeStepIds,
  slotConflicts,
  stepShapeRole,
  updateInPlaceLimit,
  type LimitCheckStep,
} from '../charging-limit-check.js';

const NOW = new Date('2026-11-26T12:00:00.000Z');

function step(
  id: LimitCheckStep['id'],
  state: LimitCheckStep['state'],
  shape?: LimitCheckStep['shape'],
) {
  return { ...emptyStep(id), state, shape: shape ?? null };
}

describe('test profile ids', () => {
  it('sit above every load management id of the station and below the TxProfile range', () => {
    expect(limitCheckProfileId(1_000_000_000, 'station_limit', 0)).toBe(1_000_001_000);
    expect(limitCheckProfileId(1_000_000_000, 'connector_default_l1', 16)).toBe(1_000_002_016);
    expect(limitCheckProfileId(1_000_000_000, 'connector_default_l0', 16)).toBe(1_000_003_016);
    expect(limitCheckProfileId(1_000_000_000, 'connector_default_l0', 999)).toBeLessThan(2 ** 30);
  });

  it('gives every shape its own ids on the same EVSE', () => {
    const ids = (['station_limit', 'connector_default_l1', 'connector_default_l0'] as const).map(
      (shape) => limitCheckProfileId(1_000_000_000, shape, 1),
    );
    expect(new Set(ids).size).toBe(3);
  });

  it('has no id when the load management id is near the int32 maximum', () => {
    expect(limitCheckProfileId(2_147_483_646, 'station_limit', 0)).toBeNull();
    expect(limitCheckProfileId(2 ** 30 - 1000, 'station_limit', 0)).toBeNull();
    expect(limitCheckProfileId(2 ** 30 - 1001, 'station_limit', 0)).toBe(2 ** 30 - 1);
    expect(limitCheckProfileId(2 ** 30 - 1001, 'station_limit', 1)).toBeNull();
    expect(limitCheckProfileId(2 ** 30 - 3001, 'connector_default_l0', 0)).toBe(2 ** 30 - 1);
    expect(limitCheckProfileId(2 ** 30 - 3000, 'connector_default_l0', 0)).toBeNull();
    expect(limitCheckProfileId(1_000_000_000, 'station_limit', 1000)).toBeNull();
  });

  it('reserves the test id range on every station', () => {
    expect(isLimitCheckProfileId(1_000_000_999)).toBe(false);
    expect(isLimitCheckProfileId(1_000_001_000)).toBe(true);
    expect(isLimitCheckProfileId(2 ** 30 - 1)).toBe(true);
    expect(isLimitCheckProfileId(2 ** 30)).toBe(false);
  });
});

describe('evseTestLimit', () => {
  it('uses the connector current of an AC EVSE', () => {
    expect(evseTestLimit({ ac: true, maxCurrentA: 32, maxPowerKw: 22, circuit: null })).toEqual({
      unit: 'A',
      limit: 32,
    });
  });
  it('derives the current from the power on the circuit supply', () => {
    expect(
      evseTestLimit({
        ac: true,
        maxCurrentA: null,
        maxPowerKw: 22,
        circuit: { voltageV: 230, phases: 3 },
      }),
    ).toEqual({ unit: 'A', limit: 31.8 });
  });
  it('never sends W for AC: no current and no circuit leaves it unrated; DC uses W', () => {
    expect(
      evseTestLimit({ ac: true, maxCurrentA: null, maxPowerKw: 22, circuit: null }),
    ).toBeNull();
    expect(
      evseTestLimit({
        ac: true,
        maxCurrentA: null,
        maxPowerKw: 7.4,
        circuit: { voltageV: 230, phases: 1 },
      }),
    ).toEqual({ unit: 'A', limit: 32.1 });
    expect(evseTestLimit({ ac: false, maxCurrentA: 200, maxPowerKw: 150, circuit: null })).toEqual({
      unit: 'W',
      limit: 150000,
    });
  });
  it('has no limit for an unrated EVSE', () => {
    expect(
      evseTestLimit({ ac: true, maxCurrentA: null, maxPowerKw: null, circuit: null }),
    ).toBeNull();
  });
});

describe('updateInPlaceLimit', () => {
  it('halves the rating, never below 6 A', () => {
    expect(updateInPlaceLimit('A', 32)).toBe(16);
    expect(updateInPlaceLimit('A', 10)).toBe(6);
    expect(updateInPlaceLimit('W', 22000)).toBe(11000);
  });
});

describe('buildTestProfileRequest', () => {
  it('builds an absolute station limit on EVSE 0 at stack level 1', () => {
    const req = buildTestProfileRequest({
      shape: 'station_limit',
      evseId: 0,
      profileId: 7,
      unit: 'A',
      limit: 64,
      now: NOW,
    });
    expect(req).toMatchObject({
      evseId: 0,
      chargingProfile: {
        id: 7,
        stackLevel: 1,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
        chargingProfileKind: 'Absolute',
      },
    });
    const schedule = (
      req['chargingProfile'] as { chargingSchedule: Array<Record<string, unknown>> }
    ).chargingSchedule[0];
    expect(schedule?.['startSchedule']).toBe('2026-11-26T11:59:00.000Z');
  });
  it('builds a relative TxDefaultProfile at stack level 0 without a start', () => {
    const req = buildTestProfileRequest({
      shape: 'connector_default_l0',
      evseId: 3,
      profileId: 9,
      unit: 'A',
      limit: 32,
      now: NOW,
    });
    const profile = req['chargingProfile'] as Record<string, unknown>;
    expect(profile).toMatchObject({
      stackLevel: 0,
      chargingProfilePurpose: 'TxDefaultProfile',
      chargingProfileKind: 'Relative',
    });
    const schedule = (profile['chargingSchedule'] as Array<Record<string, unknown>>)[0];
    expect(schedule?.['startSchedule']).toBeUndefined();
  });
});

describe('slotConflicts', () => {
  const targets = [
    { evseId: 1, profileId: 1001 },
    { evseId: 2, profileId: 1002 },
  ];
  it('names a known profile in the same purpose, stack level and EVSE', () => {
    const known = [
      knownProfileOf(
        { id: 5, chargingProfilePurpose: 'TxDefaultProfile', stackLevel: 1 },
        2,
        'csms_set',
      ),
    ];
    expect(slotConflicts('connector_default_l1', targets, known)).toEqual([
      expect.objectContaining({ evseId: 2, profileId: 5, source: 'known_profile' }),
    ]);
    expect(slotConflicts('connector_default_l0', targets, known)).toEqual([]);
  });
  it('counts a profile on EVSE 0 on every EVSE', () => {
    const known = [
      knownProfileOf({ id: 5, chargingProfilePurpose: 'TxDefaultProfile', stackLevel: 0 }, 0, 'x'),
    ];
    expect(slotConflicts('connector_default_l0', targets, known)).toHaveLength(2);
  });
  it('maps the 1.6 ChargePointMaxProfile onto the station limit slot', () => {
    const known = [
      knownProfileOf(
        { chargingProfileId: 3, chargingProfilePurpose: 'ChargePointMaxProfile', stackLevel: 1 },
        0,
        'csms_set',
      ),
    ];
    expect(slotConflicts('station_limit', [{ evseId: 0, profileId: 1000 }], known)).toHaveLength(1);
  });
  it('names a known profile that holds a test id, whatever its slot', () => {
    const known = [
      knownProfileOf({ id: 1001, chargingProfilePurpose: 'TxProfile', stackLevel: 3 }, 1, 'x'),
    ];
    expect(slotConflicts('connector_default_l1', targets, known)).toEqual([
      expect.objectContaining({ source: 'profile_id', profileId: 1001 }),
    ]);
  });
});

describe('composite readings', () => {
  const accepted = (limit: number) => ({
    status: 'Accepted',
    schedule: { chargingSchedulePeriod: [{ startPeriod: 0, limit }] },
  });
  it('reads the limit now, no limit for -1, and unavailable for a refusal', () => {
    expect(compositeReading(accepted(16))).toEqual({ kind: 'limit', limit: 16 });
    expect(compositeReading(accepted(-1))).toEqual({ kind: 'none' });
    expect(compositeReading({ status: 'Rejected' })).toEqual({
      kind: 'unavailable',
      reason: 'Rejected',
    });
    expect(compositeReading(null)).toEqual({ kind: 'unavailable', reason: 'no_answer' });
  });
  it('holds a limit at most the one sent and equals within the tolerance', () => {
    expect(compositeHolds({ kind: 'limit', limit: 32 }, 'A', 32)).toBe(true);
    expect(compositeHolds({ kind: 'limit', limit: 32.2 }, 'A', 32)).toBe(false);
    expect(compositeHolds({ kind: 'none' }, 'A', 32)).toBe(false);
    expect(compositeEquals({ kind: 'limit', limit: 16 }, 'A', 16)).toBe(true);
    expect(compositeEquals({ kind: 'limit', limit: 32 }, 'A', 16)).toBe(false);
  });
});

describe('compositeGate (1.6)', () => {
  const base = {
    known: [],
    connectorId: 1,
    rating: 32,
    unit: 'A' as const,
    voltageV: 230,
    phases: 3,
    now: NOW,
    durationS: 604800,
  };
  it('matches a station that reports no limit or its rating', () => {
    expect(
      compositeGate({
        ...base,
        reply: {
          status: 'Accepted',
          schedule: { chargingSchedulePeriod: [{ startPeriod: 0, limit: -1 }] },
        },
      }),
    ).toEqual({ kind: 'match' });
    expect(
      compositeGate({
        ...base,
        reply: {
          status: 'Accepted',
          schedule: { chargingSchedulePeriod: [{ startPeriod: 0, limit: 32 }] },
        },
      }),
    ).toEqual({ kind: 'match' });
  });
  it('finds a lower limit no known profile explains', () => {
    expect(
      compositeGate({
        ...base,
        reply: {
          status: 'Accepted',
          schedule: {
            chargingSchedulePeriod: [
              { startPeriod: 0, limit: 32 },
              { startPeriod: 3600, limit: 10 },
            ],
          },
        },
      }),
    ).toEqual({ kind: 'differs', limit: 10 });
  });
  it('explains a lower limit by a profile EVtivity sent', () => {
    const known = [
      knownProfileOf(
        {
          id: 5,
          chargingProfilePurpose: 'TxDefaultProfile',
          stackLevel: 0,
          chargingProfileKind: 'Absolute',
          chargingSchedule: [
            {
              chargingRateUnit: 'A',
              startSchedule: '2026-11-26T11:00:00.000Z',
              chargingSchedulePeriod: [{ startPeriod: 0, limit: 10 }],
            },
          ],
        },
        1,
        'csms_set',
      ),
    ];
    expect(
      compositeGate({
        ...base,
        known,
        reply: {
          status: 'Accepted',
          schedule: { chargingSchedulePeriod: [{ startPeriod: 0, limit: 10 }] },
        },
      }),
    ).toEqual({ kind: 'match' });
  });
  it('leaves a connector whose station refuses the composite unchecked', () => {
    expect(compositeGate({ ...base, reply: { status: 'Rejected' } })).toEqual({
      kind: 'unchecked',
      reason: 'Rejected',
    });
  });
});

describe('shape steps', () => {
  it('names the update and pause step of each shape and maps them back', () => {
    expect(shapeStepIds('connector_default_l1')).toEqual({
      shape: 'connector_default_l1',
      update: 'connector_default_l1_update',
      pause: 'connector_default_l1_pause',
    });
    expect(stepShapeRole('station_limit_pause')).toEqual({ shape: 'station_limit', role: 'pause' });
    expect(stepShapeRole('connector_default_l0')).toEqual({
      shape: 'connector_default_l0',
      role: 'shape',
    });
    expect(stepShapeRole('profiles')).toBeNull();
  });

  it('passes a shape only when it was accepted and updated in place', () => {
    const steps = [
      step('connector_default_l0', 'passed'),
      step('connector_default_l0_update', 'passed'),
      step('connector_default_l1', 'passed'),
      step('connector_default_l1_update', 'warning'),
    ];
    expect(shapePassed(steps, 'connector_default_l0')).toBe(true);
    expect(shapePassed(steps, 'connector_default_l1')).toBe(false);
    expect(shapePassed(steps, 'station_limit')).toBe(false);
  });

  it('tries the whole-station limit, then EVSE Default Limits levels 1 and 0', () => {
    expect(limitCheckShapeOrder()).toEqual([
      'station_limit',
      'connector_default_l1',
      'connector_default_l0',
    ]);
    expect(limitCheckStepOrder()).toEqual([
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
    ]);
  });

  it('reads the passed method of a result', () => {
    const base = { provenUnits: [], failures: [], pauseAccepted: null, blindSpots: false };
    expect(
      passedMethod({ ...base, shape: 'connector_default_l0', method: 'evse_defaults_l0' }),
    ).toBe('evse_defaults_l0');
    expect(passedMethod({ ...base, shape: null, method: null })).toBeNull();
    expect(passedMethod(null)).toBeNull();
  });
});

function finished(
  passed: 'station_max' | 'evse_defaults_l1' | 'evse_defaults_l0' | null,
  over: { status?: string; firmwareVersion?: string | null; outOfDateAt?: string | null } = {},
) {
  return {
    status: over.status ?? 'completed',
    firmwareVersion: over.firmwareVersion ?? '1.2',
    outOfDateAt: over.outOfDateAt ?? null,
    result: {
      blindSpots: false,
      shape: null,
      method: passed,
      pauseAccepted: null,
      provenUnits: [],
      failures: [],
    },
  };
}

describe('limitCheckAwaitingConfirmation (C6)', () => {
  const planned = [
    {
      evseId: 0,
      purpose: 'ChargingStationMaxProfile',
      stackLevel: 1,
      kind: 'Absolute' as const,
      unit: 'A' as const,
      limits: [64],
    },
  ];
  function run(sendState: LimitCheckStep['state'], started: boolean): LimitCheckStep[] {
    const done = (id: LimitCheckStep['id']) => ({
      ...step(id, 'passed'),
      finishedAt: NOW.toISOString(),
    });
    return [
      done('settings'),
      done('profiles'),
      {
        ...step('station_limit', sendState),
        planned,
        startedAt: started ? NOW.toISOString() : null,
      },
      { ...step('station_limit_update', 'pending'), planned },
    ];
  }

  it('waits once the read steps are done and no sending step has started', () => {
    expect(
      limitCheckAwaitingConfirmation({ status: 'running', steps: run('pending', false) }),
    ).toBe(true);
  });

  it('does not wait once a sending step started, on a finished run or before the plan', () => {
    expect(limitCheckAwaitingConfirmation({ status: 'running', steps: run('running', true) })).toBe(
      false,
    );
    expect(
      limitCheckAwaitingConfirmation({ status: 'cancelled', steps: run('pending', false) }),
    ).toBe(false);
    const unplanned = run('pending', false).map((s) => ({ ...s, planned: null }));
    expect(limitCheckAwaitingConfirmation({ status: 'running', steps: unplanned })).toBe(false);
    const reading = run('pending', false).map((s) =>
      s.id === 'profiles' ? { ...s, finishedAt: null } : s,
    );
    expect(limitCheckAwaitingConfirmation({ status: 'running', steps: reading })).toBe(false);
  });
});

describe('limitMethodStatus', () => {
  it('is confirmed while the method is the passed method of the newest run on the same firmware', () => {
    const base = { stationMethod: 'evse_defaults_l0', stationFirmware: '1.2' };
    expect(limitMethodStatus({ ...base, newestFinished: finished('evse_defaults_l0') })).toBe(
      'confirmed',
    );
    expect(
      limitMethodStatus({
        ...base,
        stationFirmware: '1.3',
        newestFinished: finished('evse_defaults_l0'),
      }),
    ).toBe('out_of_date');
    expect(
      limitMethodStatus({
        ...base,
        newestFinished: finished('evse_defaults_l0', {
          outOfDateAt: '2026-11-27T10:00:00.000Z',
        }),
      }),
    ).toBe('out_of_date');
  });

  it('confirms a station without a pick as the Whole-Station Limit, which then runs', () => {
    const base = { stationMethod: null, stationFirmware: '1.2' };
    expect(limitMethodStatus({ ...base, newestFinished: finished('station_max') })).toBe(
      'confirmed',
    );
    expect(limitMethodStatus({ ...base, newestFinished: finished('evse_defaults_l1') })).toBe(
      'not_confirmed',
    );
  });

  it('is not confirmed when the method is not the passed method of the newest run', () => {
    expect(
      limitMethodStatus({
        stationMethod: 'station_max',
        stationFirmware: '1.2',
        newestFinished: finished('evse_defaults_l0'),
      }),
    ).toBe('not_confirmed');
  });

  it('is not checked without a finished run', () => {
    expect(
      limitMethodStatus({
        stationMethod: 'station_max',
        stationFirmware: null,
        newestFinished: null,
      }),
    ).toBe('not_checked');
  });

  it('is failed after a completed run that passed no shape, not checked after a cancelled one', () => {
    expect(
      limitMethodStatus({
        stationMethod: null,
        stationFirmware: null,
        newestFinished: finished(null),
      }),
    ).toBe('failed');
    expect(
      limitMethodStatus({
        stationMethod: null,
        stationFirmware: null,
        newestFinished: finished(null, { status: 'cancelled' }),
      }),
    ).toBe('not_checked');
  });
});

describe('shapeOutcome', () => {
  const accepted = step('station_limit', 'passed');
  const update = (state: LimitCheckStep['state'], code = 'x') => ({
    ...step('station_limit_update', state),
    summary: { code, params: {} },
  });

  it('is the result of the limit change once the station accepted the method', () => {
    for (const state of ['failed', 'conflict', 'warning'] as const) {
      const steps = [
        accepted,
        update(state, 'not_replaced'),
        step('station_limit_pause', 'skipped'),
      ];
      expect(shapeOutcome(steps, 'station_limit')).toEqual({
        state,
        summary: { code: 'not_replaced', params: {} },
      });
      expect(shapePassed(steps, 'station_limit')).toBe(false);
    }
  });

  it('is passed only with both steps, whatever the pause step says', () => {
    const steps = [accepted, update('passed'), step('station_limit_pause', 'warning')];
    expect(shapeOutcome(steps, 'station_limit')?.state).toBe('passed');
    expect(
      shapeOutcome([accepted, update('skipped', 'skipped_lm_holds_slot')], 'station_limit')?.state,
    ).toBe('passed');
  });

  it('still runs while the limit change waits, and keeps the state of a method not accepted', () => {
    expect(shapeOutcome([accepted, update('pending')], 'station_limit')?.state).toBe('running');
    expect(shapeOutcome([accepted, update('running')], 'station_limit')?.state).toBe('running');
    for (const state of ['pending', 'skipped', 'failed'] as const) {
      const steps = [step('station_limit', state), update('skipped')];
      expect(shapeOutcome(steps, 'station_limit')?.state).toBe(state);
    }
    expect(shapeOutcome([accepted], 'connector_default_l1')).toBeNull();
  });
});

describe('closeOpenSteps', () => {
  it('leaves nothing running in a run that ended before its last step', () => {
    const steps = closeOpenSteps(
      [
        step('station_limit', 'passed'),
        step('station_limit_update', 'running'),
        step('connector_default_l1', 'pending'),
        step('follows_change', 'pending'),
      ],
      NOW.toISOString(),
    );
    expect(steps.map((s) => s.state)).toEqual(['passed', 'skipped', 'skipped', 'pending']);
    expect(steps[1]).toMatchObject({
      summary: { code: 'skipped_check_ended' },
      finishedAt: NOW.toISOString(),
    });
    // Accepted, but its limit change never finished: neither passed nor running.
    expect(shapeOutcome(steps, 'station_limit')?.state).toBe('skipped');
    expect(shapePassed(steps, 'station_limit')).toBe(false);
  });
});
