// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import type postgres from 'postgres';
import type { CommandResult } from '../ocpp-command.js';
import {
  runPauseStep,
  runShapeStep,
  runUpdateInPlaceStep,
  type CheckStation,
  type StepRun,
} from '../station-limit-check-steps.js';
import { LIMIT_CHECK_STEP_IDS, emptyStep, shapePassed } from '@evtivity/lib/charging-limit-check';

function makeRun(
  held: Array<{ evseId: number; profile: Record<string, unknown> }>,
  send: ReturnType<typeof vi.fn>,
): StepRun {
  const sql = (async (strings: TemplateStringsArray) => {
    const text = strings.join('?');
    if (text.includes('station_limit_checks')) return [];
    if (text.includes('charging_profiles')) {
      return held.map((h) => ({ evse_id: h.evseId, profile_data: h.profile }));
    }
    if (text.includes('charging_stations')) {
      return [{ online: true, active: false, busy: false }];
    }
    throw new Error(`unexpected query: ${text.slice(0, 80)}`);
  }) as unknown as postgres.Sql;
  const deps = {
    sql,
    send: send as StepRun['deps']['send'],
    now: () => new Date('2026-11-28T12:00:00.000Z'),
    wait: async () => undefined,
    log: {
      warn: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    } as unknown as StepRun['deps']['log'],
  };
  const station: CheckStation = {
    id: 'sta_1',
    ocppId: 'CS-1',
    protocol: 'ocpp1.6',
    firmware: '1.0',
    online: true,
    siteId: 'sit_1',
    method: 'evse_defaults_l0',
    unitBoxBudgets: false,
    circuit: null,
    profileIdBase: 1_000_000_000,
    evses: [{ evseId: 1, ac: true, rating: { unit: 'A', limit: 32 } }],
  };
  return {
    deps,
    station,
    checkId: 'slc_1',
    steps: LIMIT_CHECK_STEP_IDS.map((id) => emptyStep(id)),
    pendingClears: [],
    known: [],
    persist: vi.fn(() => Promise.resolve()),
    lostSends: [],
    renew: vi.fn(() => Promise.resolve({ cancelled: false })),
  };
}

const HELD_PROFILE: Record<string, unknown> = {
  id: 1_000_000_002,
  stackLevel: 0,
  chargingProfilePurpose: 'TxDefaultProfile',
  chargingProfileKind: 'Relative',
  chargingSchedule: [
    {
      id: 1,
      chargingRateUnit: 'A',
      chargingSchedulePeriod: [{ startPeriod: 0, limit: 32 }],
    },
  ],
};

function compositeReply(limit: number | null): CommandResult {
  return {
    commandId: 'cmd_1',
    response: {
      status: 'Accepted',
      schedule: {
        chargingSchedulePeriod: limit == null ? [] : [{ startPeriod: 0, limit }],
      },
    },
  };
}

describe('Charging Limit Check read-back pass', () => {
  it('passes a shape whose slot the live defaults hold, without sending', async () => {
    const send = vi.fn(async (_stationOcppId: string, _action: string) => compositeReply(32));
    const run = makeRun([{ evseId: 1, profile: HELD_PROFILE }], send);
    await runShapeStep(run, 'connector_default_l0');
    const step = run.steps.find((s) => s.id === 'connector_default_l0');
    expect(step?.state).toBe('passed');
    expect(step?.summary.code).toBe('existing_default_applied');
    expect(step?.evses[0]?.outcome).toBe('passed');
    for (const call of send.mock.calls) {
      expect(call[1]).toBe('GetCompositeSchedule');
    }
    expect(shapePassed(run.steps, 'connector_default_l0')).toBe(false);
  });

  it('fails the shape when the composite does not apply the held default', async () => {
    const send = vi.fn(async (_stationOcppId: string, _action: string) => compositeReply(40));
    const run = makeRun([{ evseId: 1, profile: HELD_PROFILE }], send);
    await runShapeStep(run, 'connector_default_l0');
    const step = run.steps.find((s) => s.id === 'connector_default_l0');
    expect(step?.state).toBe('failed');
    expect(step?.evses[0]?.problem).toBe('composite_mismatch');
  });

  it('fails the shape when no composite limit is reported', async () => {
    const send = vi.fn(async (_stationOcppId: string, _action: string) => compositeReply(null));
    const run = makeRun([{ evseId: 1, profile: HELD_PROFILE }], send);
    await runShapeStep(run, 'connector_default_l0');
    const step = run.steps.find((s) => s.id === 'connector_default_l0');
    expect(step?.state).toBe('failed');
    expect(step?.evses[0]?.problem).toBe('composite_mismatch');
  });

  it('fails closed when the held profile carries no readable limit', async () => {
    const send = vi.fn(async (_stationOcppId: string, _action: string) => compositeReply(32));
    const held = {
      ...HELD_PROFILE,
      chargingSchedule: [{ id: 1, chargingRateUnit: 'A', chargingSchedulePeriod: [] }],
    };
    const run = makeRun([{ evseId: 1, profile: held }], send);
    await runShapeStep(run, 'connector_default_l0');
    const step = run.steps.find((s) => s.id === 'connector_default_l0');
    expect(step?.state).toBe('failed');
    expect(step?.evses[0]?.problem).toBe('composite_unavailable');
  });

  it('skips the update and pause steps of a held shape, and shapePassed counts the shape', async () => {
    const send = vi.fn(async (_stationOcppId: string, _action: string) => compositeReply(32));
    const run = makeRun([{ evseId: 1, profile: HELD_PROFILE }], send);
    await runShapeStep(run, 'connector_default_l0');
    await runUpdateInPlaceStep(run, 'connector_default_l0');
    await runPauseStep(run, 'connector_default_l0');
    const update = run.steps.find((s) => s.id === 'connector_default_l0_update');
    const pause = run.steps.find((s) => s.id === 'connector_default_l0_pause');
    expect(update?.state).toBe('skipped');
    expect(update?.summary.code).toBe('skipped_lm_holds_slot');
    expect(pause?.state).toBe('skipped');
    expect(pause?.summary.code).toBe('skipped_lm_holds_slot');
    expect(shapePassed(run.steps, 'connector_default_l0')).toBe(true);
  });
});
