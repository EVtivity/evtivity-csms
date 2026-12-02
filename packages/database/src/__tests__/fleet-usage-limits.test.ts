// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type postgres from 'postgres';

const { getCompanyCurrency, getSystemTimezone, getSlice } = vi.hoisted(() => ({
  getCompanyCurrency: vi.fn(),
  getSystemTimezone: vi.fn(),
  getSlice: vi.fn(),
}));
vi.mock('../lib/system-settings.js', () => ({ getCompanyCurrency, getSystemTimezone }));
vi.mock('../lib/fleet-credit-settings.js', () => ({ getFleetCreditReservationCents: getSlice }));

const {
  readUsageLimits,
  checkUsageLimits,
  spendLeftCents,
  energyLeftWh,
  energyLimitReached,
  sessionSpendLeftCents,
  usageSpendBindsSession,
  claimFleetUsageLimitNotice,
  USAGE_PENDING_WINDOW_MS,
} = await import('../lib/fleet-usage-limits.js');
const { loadCardChargePlace } = await import('../lib/fleet-card-scope.js');

interface Call {
  text: string;
  values: unknown[];
}

type Answer = [string, Record<string, unknown>[][]];

/**
 * A tagged-template sql mock. Each answer is a fragment and a queue of row
 * sets: every matching query takes the next set, the last one repeats.
 */
function makeSql(answers: Answer[] = []): {
  sql: postgres.Sql;
  calls: Call[];
  state: { begins: number };
} {
  const calls: Call[] = [];
  const state = { begins: 0 };
  const queues = answers.map(([fragment, sets]) => ({ fragment, sets: [...sets] }));
  const fn = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
    const text = strings.join('?');
    calls.push({ text, values });
    const match = queues.find((q) => text.includes(q.fragment));
    if (match == null) return Promise.resolve([]);
    const rows = match.sets.length > 1 ? match.sets.shift() : match.sets[0];
    return Promise.resolve(rows ?? []);
  };
  (fn as unknown as { begin: unknown }).begin = async (
    work: (tx: unknown) => Promise<unknown>,
  ): Promise<unknown> => {
    state.begins += 1;
    return work(fn);
  };
  return { sql: fn as unknown as postgres.Sql, calls, state };
}

const NO_CARD_LIMITS = {
  fleet_id: 'flt_a',
  daily_session_limit: null,
  concurrent_session_limit: null,
  monthly_energy_limit_kwh: null,
};
const NO_FLEET_LIMITS = {
  daily_session_limit: null,
  concurrent_session_limit: null,
  monthly_energy_limit_kwh: null,
  monthly_spend_limit_cents: null,
  member_monthly_spend_limit_cents: null,
  usage_alert_percent: 80,
};

function use(daily: number, concurrent: number, energy: number, spend: number) {
  return [
    {
      daily: String(daily),
      concurrent: String(concurrent),
      energy: String(energy),
      spend: String(spend),
    },
  ];
}

const USE_SQL = 'FROM charging_sessions cs';

function useCalls(calls: Call[]): Call[] {
  return calls.filter((c) => c.text.includes(USE_SQL));
}

beforeEach(() => {
  getCompanyCurrency.mockReset();
  getCompanyCurrency.mockResolvedValue('EUR');
  getSystemTimezone.mockReset();
  getSystemTimezone.mockResolvedValue('Europe/Berlin');
  getSlice.mockReset();
  getSlice.mockResolvedValue(500);
});

describe('readUsageLimits', () => {
  it('is null and counts nothing when neither card nor fleet has a limit', async () => {
    const { sql, calls } = makeSql([
      ['FROM driver_tokens', [[NO_CARD_LIMITS]]],
      ['FROM fleets', [[NO_FLEET_LIMITS]]],
    ]);
    const check = await readUsageLimits(sql, {
      tokenId: 'dtk_1',
      fleetId: 'flt_a',
      driverId: 'drv_1',
    });
    expect(check).toBeNull();
    expect(useCalls(calls)).toHaveLength(0);
  });

  it('ignores limits of a card without a fleet (only fleet cards have usage limits)', async () => {
    const { sql } = makeSql([
      ['FROM driver_tokens', [[{ ...NO_CARD_LIMITS, fleet_id: null, daily_session_limit: 2 }]]],
    ]);
    expect(
      await readUsageLimits(sql, { tokenId: 'dtk_1', fleetId: null, driverId: null }),
    ).toBeNull();
  });

  it('a member limit applies only with a driver', async () => {
    const fleet = { ...NO_FLEET_LIMITS, member_monthly_spend_limit_cents: 5000 };
    const { sql, calls } = makeSql([['FROM fleets', [[fleet]]]]);
    expect(
      await readUsageLimits(sql, { tokenId: null, fleetId: 'flt_a', driverId: null }),
    ).toBeNull();
    expect(useCalls(calls)).toHaveLength(0);
  });

  it('states only the set card limits, energy in Wh, counted by the card', async () => {
    const card = { ...NO_CARD_LIMITS, daily_session_limit: 3, monthly_energy_limit_kwh: 50 };
    const { sql, calls } = makeSql([
      ['FROM driver_tokens', [[card]]],
      [USE_SQL, [use(2, 1, 12_000, 900)]],
    ]);
    const check = await readUsageLimits(sql, { tokenId: 'dtk_1', fleetId: null, driverId: null });
    expect(check?.states).toEqual([
      { kind: 'daily_sessions', scope: 'card', limit: 3, used: 2 },
      { kind: 'energy', scope: 'card', limit: 50_000, used: 12_000 },
    ]);
    expect(check?.reached).toBeNull();
    expect(check?.alertPercent).toBeNull();
    expect(calls.some((c) => c.text.includes('cs.token_id = ?') && c.values[0] === 'dtk_1')).toBe(
      true,
    );
  });

  it('states the card concurrent limit and reaches it at the count', async () => {
    const card = { ...NO_CARD_LIMITS, concurrent_session_limit: 1 };
    const { sql } = makeSql([
      ['FROM driver_tokens', [[card]]],
      [USE_SQL, [use(0, 1, 0, 0)]],
    ]);
    const check = await readUsageLimits(sql, { tokenId: 'dtk_1', fleetId: null, driverId: null });
    expect(check?.reached).toEqual({
      kind: 'concurrent_sessions',
      scope: 'card',
      limit: 1,
      used: 1,
    });
  });

  it('states every fleet limit and the member limit, with the alert percent', async () => {
    const fleet = {
      daily_session_limit: 40,
      concurrent_session_limit: 5,
      monthly_energy_limit_kwh: 1000,
      monthly_spend_limit_cents: 100_000,
      member_monthly_spend_limit_cents: 10_000,
      usage_alert_percent: 75,
    };
    const { sql, calls } = makeSql([
      ['FROM fleets', [[fleet]]],
      [USE_SQL, [use(10, 2, 400_000, 60_000), use(1, 1, 5_000, 10_000)]],
    ]);
    const check = await readUsageLimits(sql, {
      tokenId: null,
      fleetId: 'flt_a',
      driverId: 'drv_1',
    });
    expect(check?.states).toEqual([
      { kind: 'daily_sessions', scope: 'fleet', limit: 40, used: 10 },
      { kind: 'concurrent_sessions', scope: 'fleet', limit: 5, used: 2 },
      { kind: 'energy', scope: 'fleet', limit: 1_000_000, used: 400_000 },
      { kind: 'pool_spend', scope: 'fleet', limit: 100_000, used: 60_000 },
      { kind: 'member_spend', scope: 'member', limit: 10_000, used: 10_000 },
    ]);
    expect(check?.reached?.kind).toBe('member_spend');
    expect(check?.alertPercent).toBe(75);
    // The member is counted inside the fleet's account sessions.
    const member = calls.find((c) => c.text.includes('AND cs.driver_id = ?'));
    expect(member?.values[1]).toBe('drv_1');
    const fleetWhere = calls.filter((c) => c.text.includes("cs.billing_mode = 'account'"));
    expect(fleetWhere.length).toBeGreaterThanOrEqual(2);
    expect(fleetWhere[0]?.text).toContain(
      'NOT EXISTS (SELECT 1 FROM payment_records pr WHERE pr.session_id = cs.id)',
    );
    expect(fleetWhere[0]?.values).toEqual(['flt_a']);
  });

  it('counts today and running sessions, the month energy and spend in the company currency', async () => {
    const card = { ...NO_CARD_LIMITS, daily_session_limit: 3 };
    const { sql, calls } = makeSql([
      ['FROM driver_tokens', [[card]]],
      [USE_SQL, [use(0, 0, 0, 0)]],
    ]);
    await readUsageLimits(
      sql,
      { tokenId: 'dtk_1', fleetId: null, driverId: null },
      { excludeSessionId: 'ses_9' },
    );
    const q = useCalls(calls)[0];
    expect(q?.text).toContain("date_trunc('day'");
    expect(q?.text).toContain("date_trunc('month'");
    expect(q?.text).toMatch(/WHERE cs\.status = 'active' AND NOT \?\s*\) AS concurrent/);
    // A running session counts at its reserved ceiling, a finished one at its final cost.
    expect(q?.text).toContain('COALESCE(cs.cost_ceiling_cents');
    expect(q?.text).toContain('GREATEST(COALESCE(cs.final_cost_cents, 0), 0)');
    expect(q?.text).toContain('upper(cs.currency) = ?');
    expect(q?.values).toContain('EUR');
    expect(q?.values).toContain('Europe/Berlin');
    // The session being decided is left out.
    expect(q?.text).toContain('cs.id <> ?::text');
    expect(q?.values.filter((v) => v === 'ses_9')).toHaveLength(2);
  });

  it('leaves out the transaction of a resent start', async () => {
    const card = { ...NO_CARD_LIMITS, daily_session_limit: 3 };
    const { sql, calls } = makeSql([
      ['FROM driver_tokens', [[card]]],
      [USE_SQL, [use(0, 0, 0, 0)]],
    ]);
    await readUsageLimits(
      sql,
      { tokenId: 'dtk_1', fleetId: null, driverId: null },
      { excludeTransaction: { stationId: 'CS-1', transactionId: 'tx-7' } },
    );
    const q = useCalls(calls)[0];
    expect(q?.values).toContain('CS-1');
    expect(q?.values).toContain('tx-7');
    expect(q?.text).toContain('cs.transaction_id = ?::text');
  });
});

describe('spendLeftCents and energyLeftWh', () => {
  const base = { reached: null, alertPercent: 80, ceilingCents: null, energyLimitWh: null };

  it('is the smallest left of the pool and member limits, null without one', () => {
    expect(
      spendLeftCents({
        ...base,
        states: [
          { kind: 'pool_spend', scope: 'fleet', limit: 10_000, used: 7_000 },
          { kind: 'member_spend', scope: 'member', limit: 2_000, used: 500 },
          { kind: 'energy', scope: 'fleet', limit: 10, used: 9 },
        ],
      }),
    ).toBe(1_500);
    expect(
      spendLeftCents({
        ...base,
        states: [{ kind: 'energy', scope: 'fleet', limit: 10, used: 0 }],
      }),
    ).toBeNull();
  });

  it('is the smallest energy left of the card and fleet, null without one', () => {
    expect(
      energyLeftWh({
        ...base,
        states: [
          { kind: 'energy', scope: 'card', limit: 50_000, used: 49_000 },
          { kind: 'energy', scope: 'fleet', limit: 900_000, used: 0 },
        ],
      }),
    ).toBe(1_000);
    expect(energyLeftWh({ ...base, states: [] })).toBeNull();
  });
});

describe('checkUsageLimits', () => {
  it('opens no transaction and takes no lock when no limit applies', async () => {
    const { sql, calls, state } = makeSql([['FROM fleets', [[NO_FLEET_LIMITS]]]]);
    expect(
      await checkUsageLimits(sql, { tokenId: null, fleetId: 'flt_a', driverId: 'drv_1' }),
    ).toBeNull();
    expect(state.begins).toBe(0);
    expect(calls.some((c) => c.text.includes('FOR UPDATE'))).toBe(false);
    expect(calls.some((c) => c.text.includes('UPDATE charging_sessions'))).toBe(false);
  });

  it('stamps the usage slot of an unlimited start once, outside any transaction (I7)', async () => {
    const { sql, calls, state } = makeSql([['FROM fleets', [[NO_FLEET_LIMITS]]]]);
    expect(
      await checkUsageLimits(
        sql,
        { tokenId: null, fleetId: 'flt_a', driverId: 'drv_1' },
        { reserveForSessionId: 'ses_1' },
      ),
    ).toBeNull();
    expect(state.begins).toBe(0);
    const stamps = calls.filter((c) => c.text.includes('UPDATE charging_sessions'));
    expect(stamps).toHaveLength(1);
    expect(stamps[0]?.text).toContain('SET usage_slot_at = now()');
    expect(stamps[0]?.text).toContain('AND usage_slot_at IS NULL');
    expect(stamps[0]?.values).toEqual(['ses_1']);
  });

  it('leaves a start still waiting for its gate out of the daily and concurrent counts (I7)', async () => {
    const fleet = { ...NO_FLEET_LIMITS, daily_session_limit: 2, concurrent_session_limit: 2 };
    const { sql, calls } = makeSql([
      ['FROM fleets WHERE id = ?', [[fleet]]],
      [USE_SQL, [use(1, 1, 0, 0)]],
    ]);
    await checkUsageLimits(sql, { tokenId: null, fleetId: 'flt_a', driverId: null });
    const uses = useCalls(calls).length;
    expect(uses).toBeGreaterThan(0);
    // One pending-gate filter for the daily count and one for the concurrent
    // count of every use query, over the 10 minute window.
    // The pending-gate filter itself (the refused-start rule also reads the slot).
    const pending = calls.filter((c) =>
      c.text.includes("cs.status = 'active' AND cs.usage_slot_at IS NULL"),
    );
    expect(pending).toHaveLength(2 * uses);
    for (const c of pending) {
      expect(c.text).toContain("cs.status = 'active'");
      expect(c.values).toEqual([USAGE_PENDING_WINDOW_MS / 1000]);
    }
    expect(USAGE_PENDING_WINDOW_MS).toBe(600_000);
  });

  it('locks the billing fleet and the card fleet in id order before it reads', async () => {
    const card = { ...NO_CARD_LIMITS, fleet_id: 'flt_a', daily_session_limit: 5 };
    const fleet = { ...NO_FLEET_LIMITS, daily_session_limit: 50 };
    const { sql, calls, state } = makeSql([
      ['FROM driver_tokens', [[card]]],
      ['FROM fleets WHERE id = ?', [[fleet]]],
      [USE_SQL, [use(1, 0, 0, 0)]],
    ]);
    await checkUsageLimits(sql, { tokenId: 'dtk_1', fleetId: 'flt_b', driverId: null });
    expect(state.begins).toBe(1);
    const lockAt = calls.findIndex((c) => c.text.includes('FOR UPDATE'));
    expect(calls[lockAt]?.text).toContain('ORDER BY id FOR UPDATE');
    expect(calls[lockAt]?.values[0]).toEqual(['flt_a', 'flt_b']);
    // Every use count runs after the lock.
    const firstUse = calls.findIndex((c) => c.text.includes(USE_SQL));
    expect(firstUse).toBeGreaterThan(lockAt);
  });

  it('locks one fleet once when the card belongs to the billing fleet', async () => {
    const card = { ...NO_CARD_LIMITS, fleet_id: 'flt_a', daily_session_limit: 5 };
    const fleet = { ...NO_FLEET_LIMITS, daily_session_limit: 50 };
    const { sql, calls } = makeSql([
      ['FROM driver_tokens', [[card]]],
      ['FROM fleets WHERE id = ?', [[fleet]]],
      [USE_SQL, [use(1, 0, 0, 0)]],
    ]);
    await checkUsageLimits(sql, { tokenId: 'dtk_1', fleetId: 'flt_a', driverId: null });
    expect(calls.find((c) => c.text.includes('FOR UPDATE'))?.values[0]).toEqual(['flt_a']);
  });

  it('stamps the ceiling at the spend left and the energy limit, the session left out', async () => {
    const card = { ...NO_CARD_LIMITS, fleet_id: 'flt_a', monthly_energy_limit_kwh: 20 };
    const fleet = {
      ...NO_FLEET_LIMITS,
      monthly_spend_limit_cents: 10_000,
      member_monthly_spend_limit_cents: 3_000,
    };
    const { sql, calls } = makeSql([
      ['FROM driver_tokens', [[card]]],
      ['FROM fleets WHERE id = ?', [[fleet]]],
      // card, fleet, member
      [USE_SQL, [use(0, 0, 15_000, 0), use(0, 0, 0, 7_000), use(0, 0, 0, 1_000)]],
      ['UPDATE charging_sessions', [[{ cost_ceiling_cents: '500', energy_limit_wh: '5000' }]]],
    ]);
    const check = await checkUsageLimits(
      sql,
      { tokenId: 'dtk_1', fleetId: 'flt_a', driverId: 'drv_1' },
      { reserveForSessionId: 'ses_1' },
    );
    for (const c of useCalls(calls)) expect(c.values).toContain('ses_1');
    const update = calls.find((c) => c.text.includes('UPDATE charging_sessions'));
    expect(update?.text).toContain('LEAST(COALESCE(cost_ceiling_cents, ?::int)');
    expect(update?.text).toContain('LEAST(COALESCE(energy_limit_wh, ?::bigint), ?::bigint)');
    // The slot is taken in the same locked update (I7).
    expect(update?.text).toContain('usage_slot_at = COALESCE(usage_slot_at, now())');
    // Spend left: min(pool 3000, member 2000) = 2000; a session without a
    // ceiling gets one slice (500) at most; energy left 20000 - 15000.
    expect(update?.values).toEqual([2000, 500, 2000, 5000, 5000, 5000, 'ses_1']);
    expect(check?.ceilingCents).toBe(500);
    expect(check?.energyLimitWh).toBe(5000);
  });

  it('keeps the ceiling and energy limit when no spend or energy limit applies', async () => {
    const card = { ...NO_CARD_LIMITS, fleet_id: 'flt_a', daily_session_limit: 5 };
    const { sql, calls } = makeSql([
      ['FROM driver_tokens', [[card]]],
      [USE_SQL, [use(1, 0, 0, 0)]],
      ['UPDATE charging_sessions', [[{ cost_ceiling_cents: null, energy_limit_wh: null }]]],
    ]);
    const check = await checkUsageLimits(
      sql,
      { tokenId: 'dtk_1', fleetId: null, driverId: null },
      { reserveForSessionId: 'ses_1' },
    );
    const update = calls.find((c) => c.text.includes('UPDATE charging_sessions'));
    expect(update?.values).toEqual([null, 0, null, null, null, null, 'ses_1']);
    expect(check?.ceilingCents).toBeNull();
  });

  it('stamps nothing when a limit is reached', async () => {
    const fleet = { ...NO_FLEET_LIMITS, concurrent_session_limit: 2 };
    const { sql, calls } = makeSql([
      ['FROM fleets WHERE id = ?', [[fleet]]],
      [USE_SQL, [use(0, 2, 0, 0)]],
    ]);
    const check = await checkUsageLimits(
      sql,
      { tokenId: null, fleetId: 'flt_a', driverId: 'drv_1' },
      { reserveForSessionId: 'ses_1' },
    );
    expect(check?.reached?.kind).toBe('concurrent_sessions');
    expect(calls.some((c) => c.text.includes('UPDATE charging_sessions'))).toBe(false);
  });

  it('propagates a failed read so the gate runs again', async () => {
    const fleet = { ...NO_FLEET_LIMITS, daily_session_limit: 2 };
    const { sql } = makeSql([['FROM fleets WHERE id = ?', [[fleet]]]]);
    (sql as unknown as { begin: unknown }).begin = () => Promise.reject(new Error('db down'));
    await expect(
      checkUsageLimits(sql, { tokenId: null, fleetId: 'flt_a', driverId: null }),
    ).rejects.toThrow('db down');
  });
});

describe('sessionSpendLeftCents and usageSpendBindsSession', () => {
  const fleet = { ...NO_FLEET_LIMITS, monthly_spend_limit_cents: 10_000 };

  it('is null for a session without a billing fleet', async () => {
    const { sql } = makeSql([
      [
        'FROM charging_sessions WHERE id',
        [[{ token_id: 'dtk_1', billing_fleet_id: null, driver_id: null }]],
      ],
    ]);
    expect(await sessionSpendLeftCents(sql, 'ses_1')).toBeNull();
    expect(await usageSpendBindsSession(sql, 'ses_1', 100)).toBe(false);
  });

  it('is the pool spend left with the session left out', async () => {
    const { sql, calls } = makeSql([
      [
        'FROM charging_sessions WHERE id',
        [[{ token_id: null, billing_fleet_id: 'flt_a', driver_id: 'drv_1' }]],
      ],
      ['FROM fleets WHERE id = ?', [[fleet]]],
      [USE_SQL, [use(0, 0, 0, 9_000)]],
    ]);
    expect(await sessionSpendLeftCents(sql, 'ses_1')).toBe(1_000);
    expect(useCalls(calls)[0]?.values).toContain('ses_1');
  });

  it('binds the session when the spend left is not above its ceiling', async () => {
    const answers: Answer[] = [
      [
        'FROM charging_sessions WHERE id',
        [[{ token_id: null, billing_fleet_id: 'flt_a', driver_id: null }]],
      ],
      ['FROM fleets WHERE id = ?', [[fleet]]],
      [USE_SQL, [use(0, 0, 0, 9_000)]],
    ];
    expect(await usageSpendBindsSession(makeSql(answers).sql, 'ses_1', 1_000)).toBe(true);
    expect(await usageSpendBindsSession(makeSql(answers).sql, 'ses_1', 999)).toBe(false);
  });
});

describe('energyLimitReached', () => {
  it('is false for an unknown session', async () => {
    const { sql } = makeSql();
    expect(await energyLimitReached(sql, 'ses_x')).toBe(false);
  });

  it('is true once the month energy of the card reaches its limit', async () => {
    const card = { ...NO_CARD_LIMITS, monthly_energy_limit_kwh: 10 };
    const answers: Answer[] = [
      [
        'FROM charging_sessions WHERE id',
        [[{ token_id: 'dtk_1', billing_fleet_id: null, driver_id: 'drv_1' }]],
      ],
      ['FROM driver_tokens', [[card]]],
    ];
    const at = makeSql([...answers, [USE_SQL, [use(0, 1, 10_000, 0)]]]);
    expect(await energyLimitReached(at.sql, 'ses_1')).toBe(true);
    // The running session counts at its energy so far: no session left out.
    expect(useCalls(at.calls)[0]?.values.filter((v) => v === 'ses_1')).toHaveLength(0);
    const below = makeSql([...answers, [USE_SQL, [use(0, 1, 9_999, 0)]]]);
    expect(await energyLimitReached(below.sql, 'ses_1')).toBe(false);
  });

  it('ignores a reached spend or count limit and the member', async () => {
    const fleet = {
      ...NO_FLEET_LIMITS,
      monthly_energy_limit_kwh: 100,
      monthly_spend_limit_cents: 1000,
      daily_session_limit: 1,
      member_monthly_spend_limit_cents: 10,
    };
    const { sql, calls } = makeSql([
      [
        'FROM charging_sessions WHERE id',
        [[{ token_id: null, billing_fleet_id: 'flt_a', driver_id: 'drv_1' }]],
      ],
      ['FROM fleets WHERE id = ?', [[fleet]]],
      [USE_SQL, [use(5, 1, 50_000, 5_000)]],
    ]);
    expect(await energyLimitReached(sql, 'ses_1')).toBe(false);
    expect(calls.some((c) => c.text.includes('AND cs.driver_id = ?'))).toBe(false);
  });
});

describe('claimFleetUsageLimitNotice', () => {
  it('claims once per period with ON CONFLICT, by day for the daily limit', async () => {
    const { sql, calls } = makeSql([
      ['INSERT INTO fleet_usage_limit_notices', [[{ fleet_id: 'flt_a' }]]],
    ]);
    const claimed = await claimFleetUsageLimitNotice(sql, {
      fleetId: 'flt_a',
      subject: 'card:dtk_1',
      kind: 'daily_sessions',
      level: 'reached',
      limitValue: 3,
    });
    expect(claimed).toBe(true);
    expect(calls[0]?.text).toContain('ON CONFLICT DO NOTHING');
    expect(calls[0]?.values).toEqual([
      'flt_a',
      'card:dtk_1',
      'daily_sessions',
      'reached',
      'day',
      'Europe/Berlin',
      3,
    ]);
  });

  it('claims by month for the other limits and is false when already claimed', async () => {
    const { sql, calls } = makeSql([['INSERT INTO fleet_usage_limit_notices', [[]]]]);
    const claimed = await claimFleetUsageLimitNotice(sql, {
      fleetId: 'flt_a',
      subject: 'fleet',
      kind: 'pool_spend',
      level: 'warning',
      limitValue: 10_000,
    });
    expect(claimed).toBe(false);
    expect(calls[0]?.values[4]).toBe('month');
  });
});

describe('loadCardChargePlace', () => {
  it('is null for a card without a fleet, with the network scope or unknown', async () => {
    const { sql, calls } = makeSql();
    expect(await loadCardChargePlace(sql, 'dtk_1', 'sta_1')).toBeNull();
    expect(calls[0]?.text).toContain('dt.fleet_id IS NOT NULL');
    expect(calls[0]?.text).toContain("dt.charge_scope <> 'network'");
    expect(calls[0]?.values).toEqual(['sta_1', 'sta_1', 'dtk_1']);
  });

  it('decides the scope from the fleet station and site facts', async () => {
    const at = (row: Record<string, unknown>) =>
      loadCardChargePlace(makeSql([['FROM driver_tokens dt', [[row]]]]).sql, 'dtk_1', 'sta_1');
    expect(
      await at({ charge_scope: 'fleet_stations', fleet_station: true, in_sites: false }),
    ).toEqual({
      scope: 'fleet_stations',
      place: { fleetStation: true, inScopeSites: false },
      allowed: true,
    });
    expect(
      (await at({ charge_scope: 'fleet_stations', fleet_station: false, in_sites: true }))?.allowed,
    ).toBe(false);
    expect(
      (await at({ charge_scope: 'sites', fleet_station: false, in_sites: true }))?.allowed,
    ).toBe(true);
    expect(
      (await at({ charge_scope: 'sites', fleet_station: true, in_sites: false }))?.allowed,
    ).toBe(false);
    expect(
      (await at({ charge_scope: 'bogus', fleet_station: true, in_sites: true }))?.allowed,
    ).toBe(false);
  });
});
