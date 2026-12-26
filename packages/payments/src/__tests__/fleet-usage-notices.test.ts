// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  claim: vi.fn(),
  managers: vi.fn(),
  fleetEnabled: vi.fn(),
  currency: vi.fn(),
  dispatch: vi.fn(),
  answers: new Map<string, Record<string, unknown>[]>(),
  queries: [] as Array<{ text: string; values: unknown[] }>,
  order: [] as string[],
}));

vi.mock('@evtivity/database', () => ({
  client: (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
    const text = strings.join('?');
    h.queries.push({ text, values });
    const hit = [...h.answers].find(([k]) => text.includes(k));
    return Promise.resolve(hit?.[1] ?? []);
  },
  claimFleetUsageLimitNotice: h.claim,
  loadFleetManagerRecipients: h.managers,
  isFleetEnabled: h.fleetEnabled,
  getCompanyCurrency: h.currency,
}));
vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchSystemNotification: h.dispatch,
}));

import type { UsageLimitsCheck } from '@evtivity/database';
import type { UsageLimitState } from '@evtivity/lib/fleet-usage-limits';
import {
  dispatchTooLittleLeftNotice,
  dispatchUsageLimitNotices,
  FLEET_LIMIT_TOO_LITTLE_LEFT_EVENT,
  FLEET_USAGE_LIMIT_REACHED_EVENT,
  FLEET_USAGE_LIMIT_WARNING_EVENT,
} from '../fleet-usage-notices.js';

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
const deps = { templatesDirs: ['/t'] };

function check(states: UsageLimitState[]): UsageLimitsCheck {
  return { states, reached: null, alertPercent: 80, energyLimitWh: null };
}

const SUBJECT = {
  tokenId: 'dtk_1',
  fleetId: 'flt_bill',
  driverId: 'drv_1',
  cardFleetId: 'flt_card',
};

const operator = {
  id: 'usr_op',
  email: 'ops@example.com',
  phone: null,
  first_name: 'Ops',
  last_name: 'User',
  language: 'de',
  timezone: 'Europe/Berlin',
};
const manager = { userId: 'usr_mgr', email: 'mgr@example.com', language: 'es' };

beforeEach(() => {
  vi.clearAllMocks();
  h.queries = [];
  h.order = [];
  h.answers = new Map<string, Record<string, unknown>[]>([
    [
      'FROM fleets',
      [
        { id: 'flt_bill', name: 'Acme', usage_alert_percent: 80 },
        { id: 'flt_card', name: 'Cards Co', usage_alert_percent: 90 },
      ],
    ],
    ['FROM users u', [operator]],
    ['FROM driver_tokens', [{ label: 'Van 7' }]],
    ['FROM drivers', [{ first_name: 'Ana', last_name: 'Ruiz' }]],
  ]);
  h.claim.mockImplementation(() => {
    h.order.push('claim');
    return Promise.resolve(true);
  });
  h.dispatch.mockImplementation(() => {
    h.order.push('send');
    return Promise.resolve(undefined);
  });
  h.managers.mockResolvedValue([manager]);
  h.fleetEnabled.mockResolvedValue(true);
  h.currency.mockResolvedValue('EUR');
});

function sent(): Array<{ event: string; to: string; vars: Record<string, unknown> }> {
  return h.dispatch.mock.calls.map((c) => ({
    event: c[1] as string,
    to: (c[2] as { email: string }).email,
    vars: c[3] as Record<string, unknown>,
  }));
}

describe('dispatchUsageLimitNotices', () => {
  it('warns at the alert percent and names the fleet limit to managers and operators', async () => {
    await dispatchUsageLimitNotices(
      check([{ kind: 'pool_spend', scope: 'fleet', limit: 10_000, used: 8_000 }]),
      SUBJECT,
      deps,
      log,
    );
    expect(h.claim).toHaveBeenCalledWith(expect.anything(), {
      fleetId: 'flt_bill',
      subject: 'fleet',
      kind: 'pool_spend',
      level: 'warning',
      limitValue: 10_000,
    });
    const s = sent();
    expect(s.map((x) => x.to)).toEqual(['mgr@example.com', 'ops@example.com']);
    expect(s.every((x) => x.event === FLEET_USAGE_LIMIT_WARNING_EVENT)).toBe(true);
    // Each recipient in their language.
    expect(s[0]?.vars['limitLabel']).toBe('límite mensual de gasto');
    expect(s[1]?.vars['limitLabel']).toBe('Monatslimit für Ausgaben');
    expect(s[0]?.vars['fleetName']).toBe('Acme');
    expect(s[0]?.vars['warningPercent']).toBe(80);
    expect(h.managers).toHaveBeenCalledWith(expect.anything(), 'flt_bill');
  });

  it('does not warn below the alert percent', async () => {
    await dispatchUsageLimitNotices(
      check([{ kind: 'energy', scope: 'fleet', limit: 10_000, used: 7_999 }]),
      SUBJECT,
      deps,
      log,
    );
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('sends reached at the limit, and count limits only then', async () => {
    await dispatchUsageLimitNotices(
      check([
        { kind: 'daily_sessions', scope: 'fleet', limit: 10, used: 9 },
        { kind: 'concurrent_sessions', scope: 'fleet', limit: 3, used: 3 },
      ]),
      SUBJECT,
      deps,
      log,
    );
    expect(h.claim).toHaveBeenCalledTimes(1);
    expect(h.claim.mock.calls[0]?.[1]).toMatchObject({
      kind: 'concurrent_sessions',
      level: 'reached',
    });
    expect(sent().every((x) => x.event === FLEET_USAGE_LIMIT_REACHED_EVENT)).toBe(true);
  });

  it('names a card limit by the card fleet, its alert percent and the card label', async () => {
    await dispatchUsageLimitNotices(
      check([{ kind: 'energy', scope: 'card', limit: 50_000, used: 45_000 }]),
      SUBJECT,
      deps,
      log,
    );
    expect(h.claim.mock.calls[0]?.[1]).toMatchObject({
      fleetId: 'flt_card',
      subject: 'card:dtk_1',
      level: 'warning',
    });
    expect(h.managers).toHaveBeenCalledWith(expect.anything(), 'flt_card');
    const vars = sent()[0]?.vars ?? {};
    expect(vars['cardLabel']).toBe('Van 7');
    expect(vars['isCardLimit']).toBe(true);
    expect(vars['warningPercent']).toBe(90);
    expect(String(vars['limitFormatted'])).toContain('kWh');
  });

  it('names a member limit by the member and the billing fleet', async () => {
    await dispatchUsageLimitNotices(
      check([{ kind: 'member_spend', scope: 'member', limit: 1_000, used: 1_000 }]),
      SUBJECT,
      deps,
      log,
    );
    expect(h.claim.mock.calls[0]?.[1]).toMatchObject({
      fleetId: 'flt_bill',
      subject: 'member:drv_1',
      level: 'reached',
    });
    expect(sent()[0]?.vars['memberName']).toBe('Ana Ruiz');
  });

  it('takes the claim before the send and sends nothing for a taken claim', async () => {
    const states: UsageLimitState[] = [
      { kind: 'pool_spend', scope: 'fleet', limit: 100, used: 100 },
    ];
    await dispatchUsageLimitNotices(check(states), SUBJECT, deps, log);
    expect(h.order[0]).toBe('claim');
    expect(h.order.slice(1)).toEqual(['send', 'send']);

    vi.clearAllMocks();
    h.claim.mockResolvedValue(false);
    await dispatchUsageLimitNotices(check(states), SUBJECT, deps, log);
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('sends one notice per address when a manager is also an operator', async () => {
    h.managers.mockResolvedValue([{ ...manager, email: 'OPS@example.com' }]);
    await dispatchUsageLimitNotices(
      check([{ kind: 'pool_spend', scope: 'fleet', limit: 100, used: 100 }]),
      SUBJECT,
      deps,
      log,
    );
    expect(sent().map((x) => x.to)).toEqual(['OPS@example.com']);
  });

  it('reads operators with fleets:write and all-site access only', async () => {
    await dispatchUsageLimitNotices(
      check([{ kind: 'pool_spend', scope: 'fleet', limit: 100, used: 100 }]),
      SUBJECT,
      deps,
      log,
    );
    const q = h.queries.find((x) => x.text.includes('FROM users u'));
    expect(q?.text).toContain('u.has_all_site_access');
    expect(q?.values).toEqual(['fleets:write']);
  });

  it('sends nothing while Fleets is off', async () => {
    h.fleetEnabled.mockResolvedValue(false);
    await dispatchUsageLimitNotices(
      check([{ kind: 'pool_spend', scope: 'fleet', limit: 100, used: 100 }]),
      SUBJECT,
      deps,
      log,
    );
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('skips a member or card limit without its subject', async () => {
    await dispatchUsageLimitNotices(
      check([
        { kind: 'member_spend', scope: 'member', limit: 10, used: 10 },
        { kind: 'energy', scope: 'card', limit: 10, used: 10 },
      ]),
      { tokenId: null, fleetId: 'flt_bill', driverId: null, cardFleetId: null },
      deps,
      log,
    );
    expect(h.claim).not.toHaveBeenCalled();
  });

  it('is fail-open: a failed send is logged and the next limit still alerts', async () => {
    h.dispatch.mockRejectedValueOnce(new Error('smtp down'));
    await expect(
      dispatchUsageLimitNotices(
        check([
          { kind: 'pool_spend', scope: 'fleet', limit: 100, used: 100 },
          { kind: 'energy', scope: 'fleet', limit: 100, used: 100 },
        ]),
        SUBJECT,
        deps,
        log,
      ),
    ).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'pool_spend' }),
      'Fleet usage limit notice failed; continuing',
    );
    expect(h.claim).toHaveBeenCalledTimes(2);
  });

  it('is fail-open when the setting read fails', async () => {
    h.fleetEnabled.mockRejectedValue(new Error('db down'));
    await expect(
      dispatchUsageLimitNotices(
        check([{ kind: 'pool_spend', scope: 'fleet', limit: 100, used: 100 }]),
        SUBJECT,
        deps,
        log,
      ),
    ).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalled();
  });

  it('logs when the fleet has no recipient', async () => {
    h.managers.mockResolvedValue([]);
    h.answers.set('FROM users u', []);
    await dispatchUsageLimitNotices(
      check([{ kind: 'pool_spend', scope: 'fleet', limit: 100, used: 100 }]),
      SUBJECT,
      deps,
      log,
    );
    expect(h.dispatch).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ fleetId: 'flt_bill' }),
      'No recipient for the fleet usage limit notice',
    );
  });
});

describe('dispatchTooLittleLeftNotice', () => {
  const refusal = { kind: 'fleet_credit' as const, limitCents: 5000, usedCents: 4900 };

  it('tells managers and operators once a month and limit what is left', async () => {
    await dispatchTooLittleLeftNotice(refusal, SUBJECT, deps, log);
    expect(h.claim).toHaveBeenCalledWith(expect.anything(), {
      fleetId: 'flt_bill',
      subject: 'fleet',
      kind: 'fleet_credit',
      level: 'too_low',
      limitValue: 5000,
    });
    const s = sent();
    expect(s.map((x) => [x.event, x.to])).toEqual([
      [FLEET_LIMIT_TOO_LITTLE_LEFT_EVENT, 'mgr@example.com'],
      [FLEET_LIMIT_TOO_LITTLE_LEFT_EVENT, 'ops@example.com'],
    ]);
    expect(s[1]?.vars).toMatchObject({
      limitLabel: 'Kreditlimit',
      leftFormatted: { cents: 100, currency: 'EUR' },
    });
    // The second time in the month.
    h.claim.mockResolvedValueOnce(false);
    await dispatchTooLittleLeftNotice(refusal, SUBJECT, deps, log);
    expect(sent()).toHaveLength(2);
  });

  it('names the RFID card of its fleet', async () => {
    await dispatchTooLittleLeftNotice({ ...refusal, kind: 'card_spend' }, SUBJECT, deps, log);
    expect(h.claim.mock.calls[0]?.[1]).toMatchObject({
      fleetId: 'flt_card',
      subject: 'card:dtk_1',
    });
    expect(sent()[0]?.vars).toMatchObject({ isCardLimit: true, cardLabel: 'Van 7' });
  });

  it('says nothing for a limit that is used up, with Fleets off, and never throws', async () => {
    await dispatchTooLittleLeftNotice({ ...refusal, usedCents: 5000 }, SUBJECT, deps, log);
    h.fleetEnabled.mockResolvedValueOnce(false);
    await dispatchTooLittleLeftNotice(refusal, SUBJECT, deps, log);
    expect(h.claim).not.toHaveBeenCalled();
    h.claim.mockRejectedValueOnce(new Error('db down'));
    await dispatchTooLittleLeftNotice(refusal, SUBJECT, deps, log);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(h.dispatch).not.toHaveBeenCalled();
  });
});
