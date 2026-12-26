// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Every constant the load management rules decide with, pinned to its value as
// a literal. The rules' other tests and the property harnesses read these
// constants from the code under test, so only this file fails when one changes
// (a shorter pause hold, a lower AC floor). Changing a value here is a rule
// change and needs the owner's decision.

import { describe, expect, it } from 'vitest';
import { PHASE_CURRENT_THRESHOLD_A } from '../ev-phases.js';
import {
  ENERGY_ASSET_CREDIT_MIN_TTL_SECONDS,
  ENERGY_ASSET_FUTURE_SKEW_MS,
  ENERGY_ASSET_READING_TTL_RANGE,
} from '../energy-supply.js';
import {
  DEFAULT_TARIFF_LOAD_PRIORITY,
  IEC_CONTINUOUS_LOAD_PERCENT,
  NEC_CONTINUOUS_LOAD_PERCENT,
  UNIT_BUDGET_MIN_AC_A,
  UNIT_BUDGET_MIN_CONTINUOUS_AC_A,
} from '../load-allocation.js';
import {
  CREDIT_CLOCK_MARGIN_MS,
  CREDIT_PROFILE_MAX_HOLD_MS,
  NO_CREDIT_LIMIT,
} from '../load-limit-credit.js';
import {
  EPSILON_KW as RECORD_EPSILON_KW,
  OCPP_COMMAND_RESPONSE_TIMEOUT_MS,
} from '../load-limit-records.js';
import {
  ABOVE_LIMIT_AFTER_MS,
  ABOVE_LIMIT_VOLTAGE_SHARE,
  EVSE_FOLLOW_TOLERANCE_KW,
  EVSE_LIMIT_REPLY_BOUND_MS,
  REFUSAL_BACKOFF_FIRST_MS,
  REFUSAL_BACKOFF_MAX_MS,
} from '../load-limit-state.js';
import { EPSILON_KW, LOAD_MANAGEMENT_CYCLE_MS } from '../load-management-model.js';
import {
  LOAD_MANAGEMENT_CREDIT_RESEND_MS,
  LOAD_MANAGEMENT_CREDIT_STACK_LEVEL,
  LOAD_MANAGEMENT_PROFILE_ID,
  LOAD_MANAGEMENT_REFRESH_MS,
  LOAD_MANAGEMENT_STACK_LEVEL,
} from '../load-management-profiles.js';
import {
  AC_MIN_CURRENT_A,
  CUT_OFF_RESERVE_SESSION_PREFIX,
  EVSE_DEMAND_PROBE_MS,
  EVSE_DEMAND_PROBE_PERIOD_MS,
  EVSE_DEMAND_SETTLE_MS,
  PAUSE_HOLD_MS,
  PAUSE_IGNORED_A,
  PAUSE_IGNORED_DC_KW,
  PHASE_SELECTION_MARGIN_KW,
  PHASE_SELECTION_MARGIN_SHARE,
  PHASE_TO_USE_SETTLE_MS,
  pauseMayLift,
  UNRATED_AC_EVSE_A,
} from '../load-management-rules.js';

describe('load management rule constants', () => {
  it.each([
    ['PAUSE_HOLD_MS (R3: 15 minutes)', PAUSE_HOLD_MS, 900_000],
    ['AC_MIN_CURRENT_A (R1: IEC 61851 6 A)', AC_MIN_CURRENT_A, 6],
    ['PAUSE_IGNORED_A (R4)', PAUSE_IGNORED_A, 1],
    ['PAUSE_IGNORED_DC_KW (R4)', PAUSE_IGNORED_DC_KW, 1],
    ['REFUSAL_BACKOFF_FIRST_MS (R7: 30 s)', REFUSAL_BACKOFF_FIRST_MS, 30_000],
    ['REFUSAL_BACKOFF_MAX_MS (R7: 5 minutes)', REFUSAL_BACKOFF_MAX_MS, 300_000],
    ['EVSE_LIMIT_REPLY_BOUND_MS', EVSE_LIMIT_REPLY_BOUND_MS, 600_000],
    ['EVSE_FOLLOW_TOLERANCE_KW', EVSE_FOLLOW_TOLERANCE_KW, 0.69],
    ['ABOVE_LIMIT_AFTER_MS (R9: two cycles)', ABOVE_LIMIT_AFTER_MS, 20_000],
    ['ABOVE_LIMIT_VOLTAGE_SHARE (EN 50160)', ABOVE_LIMIT_VOLTAGE_SHARE, 0.1],
    ['EPSILON_KW (model)', EPSILON_KW, 1e-9],
    ['EPSILON_KW (limit records)', RECORD_EPSILON_KW, 1e-6],
    ['OCPP_COMMAND_RESPONSE_TIMEOUT_MS', OCPP_COMMAND_RESPONSE_TIMEOUT_MS, 35_000],
    ['LOAD_MANAGEMENT_CYCLE_MS', LOAD_MANAGEMENT_CYCLE_MS, 10_000],
    ['LOAD_MANAGEMENT_PROFILE_ID', LOAD_MANAGEMENT_PROFILE_ID, 1_000_000_000],
    ['LOAD_MANAGEMENT_STACK_LEVEL', LOAD_MANAGEMENT_STACK_LEVEL, 1],
    ['LOAD_MANAGEMENT_CREDIT_STACK_LEVEL', LOAD_MANAGEMENT_CREDIT_STACK_LEVEL, 2],
    ['LOAD_MANAGEMENT_CREDIT_RESEND_MS', LOAD_MANAGEMENT_CREDIT_RESEND_MS, 25_000],
    ['LOAD_MANAGEMENT_REFRESH_MS', LOAD_MANAGEMENT_REFRESH_MS, 300_000],
    ['CREDIT_CLOCK_MARGIN_MS', CREDIT_CLOCK_MARGIN_MS, 60_000],
    ['CREDIT_PROFILE_MAX_HOLD_MS', CREDIT_PROFILE_MAX_HOLD_MS, 690_000],
    ['UNRATED_AC_EVSE_A', UNRATED_AC_EVSE_A, 32],
    ['EVSE_DEMAND_SETTLE_MS', EVSE_DEMAND_SETTLE_MS, 60_000],
    ['EVSE_DEMAND_PROBE_PERIOD_MS', EVSE_DEMAND_PROBE_PERIOD_MS, 600_000],
    ['EVSE_DEMAND_PROBE_MS', EVSE_DEMAND_PROBE_MS, 120_000],
    ['PHASE_TO_USE_SETTLE_MS', PHASE_TO_USE_SETTLE_MS, 60_000],
    ['PHASE_SELECTION_MARGIN_KW', PHASE_SELECTION_MARGIN_KW, 1.5],
    ['PHASE_SELECTION_MARGIN_SHARE', PHASE_SELECTION_MARGIN_SHARE, 0.1],
    ['PHASE_CURRENT_THRESHOLD_A', PHASE_CURRENT_THRESHOLD_A, 1],
    ['DEFAULT_TARIFF_LOAD_PRIORITY', DEFAULT_TARIFF_LOAD_PRIORITY, 5],
    ['NEC_CONTINUOUS_LOAD_PERCENT (R11)', NEC_CONTINUOUS_LOAD_PERCENT, 80],
    ['IEC_CONTINUOUS_LOAD_PERCENT (R11)', IEC_CONTINUOUS_LOAD_PERCENT, 100],
    ['UNIT_BUDGET_MIN_AC_A', UNIT_BUDGET_MIN_AC_A, 7.5],
    ['UNIT_BUDGET_MIN_CONTINUOUS_AC_A', UNIT_BUDGET_MIN_CONTINUOUS_AC_A, 6],
    ['ENERGY_ASSET_CREDIT_MIN_TTL_SECONDS', ENERGY_ASSET_CREDIT_MIN_TTL_SECONDS, 70],
    ['ENERGY_ASSET_FUTURE_SKEW_MS', ENERGY_ASSET_FUTURE_SKEW_MS, 30_000],
  ])('%s', (_name, actual, expected) => {
    expect(actual).toBe(expected);
  });

  it('ENERGY_ASSET_READING_TTL_RANGE', () => {
    expect(ENERGY_ASSET_READING_TTL_RANGE).toEqual({ min: 15, max: 600, default: 120 });
  });

  it('NO_CREDIT_LIMIT', () => {
    expect(NO_CREDIT_LIMIT).toEqual({ state: 'accepted', sentKw: 0, mightKw: 0 });
  });

  it('CUT_OFF_RESERVE_SESSION_PREFIX', () => {
    expect(CUT_OFF_RESERVE_SESSION_PREFIX).toBe('cutoff-reserve:');
  });
});

describe('R3 pause hold boundary', () => {
  const PAUSED_AT = Date.parse('2026-12-12T10:00:00Z');
  const pause = {
    sessionId: 'ses_1',
    pausedAtMs: PAUSED_AT,
    rootSessionIds: ['ses_2'],
    held: true,
  };
  const active = new Set(['ses_1', 'ses_2']);

  it('holds at 14:59 while every session under its root is still active', () => {
    expect(pauseMayLift(pause, active, PAUSED_AT + 14 * 60_000 + 59_000)).toBe(false);
    expect(pauseMayLift(pause, active, PAUSED_AT + 900_000 - 1)).toBe(false);
  });

  it('lifts at 15:00', () => {
    expect(pauseMayLift(pause, active, PAUSED_AT + 900_000)).toBe(true);
  });

  it('lifts at once when a session under its root ended, or when it was not held', () => {
    expect(pauseMayLift(pause, new Set(['ses_1']), PAUSED_AT + 1_000)).toBe(true);
    expect(pauseMayLift({ ...pause, held: false }, active, PAUSED_AT + 1_000)).toBe(true);
  });
});
