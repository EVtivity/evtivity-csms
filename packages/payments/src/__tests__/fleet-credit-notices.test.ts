// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  claim: vi.fn(),
  contacts: vi.fn(),
  operators: [] as Record<string, unknown>[],
  queries: [] as string[],
  dispatchSystemNotification: vi.fn(),
  managers: vi.fn(),
  fleetEnabled: vi.fn(),
}));

vi.mock('@evtivity/database', () => ({
  client: (strings: TemplateStringsArray): Promise<unknown[]> => {
    h.queries.push(strings.join('?'));
    return Promise.resolve(h.operators);
  },
  claimFleetCreditLimitNotice: h.claim,
  loadFleetBillingContacts: h.contacts,
  loadFleetManagerRecipients: h.managers,
  isFleetEnabled: h.fleetEnabled,
}));
vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchSystemNotification: h.dispatchSystemNotification,
}));

import type { FleetCreditCheck } from '@evtivity/database';
import {
  dispatchFleetCreditLimitNotices,
  FLEET_CREDIT_LIMIT_REACHED_EVENT,
  FLEET_CREDIT_LIMIT_WARNING_EVENT,
  FLEET_MANAGER_CREDIT_LIMIT_REACHED_EVENT,
  FLEET_MANAGER_CREDIT_LIMIT_WARNING_EVENT,
} from '../fleet-credit-notices.js';

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
const deps = { templatesDirs: ['/t'] };

function check(level: FleetCreditCheck['level'], totalCents = 8000): FleetCreditCheck {
  return {
    fleetId: 'flt_1',
    fleetName: 'Acme',
    limitCents: 10_000,
    warningPercent: 80,
    exposure: {
      unbilledCents: totalCents,
      invoicedCents: 0,
      runningCents: 0,
      totalCents,
      currency: 'EUR',
    },
    level,
    remainingCents: Math.max(10_000 - totalCents, 0),
  };
}

const operator = {
  id: 'usr_1',
  email: 'ops@example.com',
  phone: null,
  first_name: 'Ops',
  last_name: 'User',
  language: 'de',
  timezone: 'Europe/Berlin',
};

beforeEach(() => {
  vi.clearAllMocks();
  h.claim.mockResolvedValue(true);
  h.contacts.mockResolvedValue({ emails: [], language: 'en' });
  h.operators = [operator];
  h.dispatchSystemNotification.mockResolvedValue(undefined);
  h.managers.mockResolvedValue([]);
  h.fleetEnabled.mockResolvedValue(true);
});

describe('dispatchFleetCreditLimitNotices', () => {
  it('sends nothing below the warning percent', async () => {
    expect(await dispatchFleetCreditLimitNotices(check('ok', 1000), deps, log)).toBeNull();
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('warns the billing contacts in the fleet invoice language once the claim is won', async () => {
    h.contacts.mockResolvedValue({ emails: ['billing@acme.example'], language: 'de' });
    expect(await dispatchFleetCreditLimitNotices(check('warning'), deps, log)).toBe('warning');
    expect(h.claim).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'warning');
    expect(h.dispatchSystemNotification).toHaveBeenCalledTimes(1);
    const [, eventType, recipient, variables, dirs] = h.dispatchSystemNotification.mock
      .calls[0] as [unknown, string, { email: string }, Record<string, unknown>, string[]];
    expect(eventType).toBe(FLEET_CREDIT_LIMIT_WARNING_EVENT);
    expect(recipient).toEqual({ email: 'billing@acme.example', language: 'de' });
    expect(h.contacts).toHaveBeenCalledWith(expect.anything(), 'flt_1');
    expect(variables).toMatchObject({
      fleetName: 'Acme',
      limitCents: 10_000,
      exposureCents: 8000,
      warningPercent: 80,
      currency: 'EUR',
    });
    expect(dirs).toEqual(['/t']);
  });

  it('names the share really used, not the warning level (browser test 2026-12-24, E8)', async () => {
    const usedAt = async (exposure: number, limitCents: number): Promise<unknown> => {
      h.dispatchSystemNotification.mockClear();
      await dispatchFleetCreditLimitNotices(
        { ...check('warning', exposure), limitCents },
        deps,
        log,
      );
      const call = h.dispatchSystemNotification.mock.calls[0] as unknown[];
      return (call[3] as Record<string, unknown>)['usedPercent'];
    };
    expect(await usedAt(541, 550)).toBe(98);
    expect(await usedAt(29, 100)).toBe(29);
    // Just below the limit never reads as all of it.
    expect(await usedAt(9999, 10_000)).toBe(99);
  });

  it('warns the fleet operators when the fleet has no billing contact', async () => {
    await dispatchFleetCreditLimitNotices(check('warning'), deps, log);
    const recipient = h.dispatchSystemNotification.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(recipient).toMatchObject({
      email: 'ops@example.com',
      language: 'de',
      timezone: 'Europe/Berlin',
      userId: 'usr_1',
    });
  });

  it('sends the reached notice to the contacts and the operators, each address once', async () => {
    h.contacts.mockResolvedValue({
      emails: ['billing@acme.example', 'OPS@example.com'],
      language: 'en',
    });
    expect(await dispatchFleetCreditLimitNotices(check('reached', 10_000), deps, log)).toBe(
      'reached',
    );
    expect(h.claim).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'reached');
    const emails = h.dispatchSystemNotification.mock.calls.map(
      (c) => (c[2] as { email: string }).email,
    );
    expect(emails).toEqual(['billing@acme.example', 'OPS@example.com']);
    expect(h.dispatchSystemNotification.mock.calls[0]?.[1]).toBe(FLEET_CREDIT_LIMIT_REACHED_EVENT);
  });

  it('sends nothing when the notice went out this month already', async () => {
    h.claim.mockResolvedValue(false);
    expect(await dispatchFleetCreditLimitNotices(check('reached', 10_000), deps, log)).toBeNull();
    expect(h.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('logs a missing recipient at warn', async () => {
    h.operators = [];
    expect(await dispatchFleetCreditLimitNotices(check('warning'), deps, log)).toBeNull();
    expect(log.warn).toHaveBeenCalledWith(
      { fleetId: 'flt_1', kind: 'warning' },
      'No recipient for the fleet credit limit notice',
    );
  });

  it('is fail-open', async () => {
    h.claim.mockRejectedValue(new Error('db down'));
    expect(await dispatchFleetCreditLimitNotices(check('reached', 10_000), deps, log)).toBeNull();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ fleetId: 'flt_1', kind: 'reached' }),
      'Fleet credit limit notice failed; continuing',
    );
  });

  // The API refuses fleet data to site-restricted users, so the
  // notices that carry it go to all-site operators only.
  it('reads the operator recipients among all-site users only', async () => {
    h.queries.length = 0;
    h.claim.mockResolvedValue(true);
    h.contacts.mockResolvedValue({ emails: [], language: null });
    await dispatchFleetCreditLimitNotices(check('reached', 10_000), deps, log);
    const recipients = h.queries.find((q) => q.includes('user_permissions'));
    expect(recipients).toContain('u.has_all_site_access');
  });
});

describe('fleet manager credit limit notices', () => {
  const manager = {
    userId: 'usr_fm',
    email: 'manager@fleet.example',
    phone: undefined,
    firstName: 'Fleet',
    lastName: 'Manager',
    language: 'zh',
    timezone: 'Asia/Seoul',
  };

  function eventsTo(email: string): unknown[] {
    return h.dispatchSystemNotification.mock.calls
      .filter((call) => (call[2] as { email: string }).email === email)
      .map((call) => call[1]);
  }

  it('tells the fleet users of the warning and of the reached limit with the same claim', async () => {
    h.contacts.mockResolvedValue({ emails: ['billing@fleet.example'], language: 'en' });
    h.managers.mockResolvedValue([manager]);
    expect(await dispatchFleetCreditLimitNotices(check('warning'), deps, log)).toBe('warning');
    expect(eventsTo('manager@fleet.example')).toEqual([FLEET_MANAGER_CREDIT_LIMIT_WARNING_EVENT]);
    expect(h.managers).toHaveBeenCalledWith(expect.anything(), 'flt_1');
    const call = h.dispatchSystemNotification.mock.calls.find(
      (c) => (c[2] as { email: string }).email === 'manager@fleet.example',
    );
    expect(call?.[2]).toMatchObject({ userId: 'usr_fm', language: 'zh', timezone: 'Asia/Seoul' });
    expect(call?.[3]).toMatchObject({ fleetName: 'Acme', warningPercent: 80 });

    h.dispatchSystemNotification.mockClear();
    expect(await dispatchFleetCreditLimitNotices(check('reached', 10_000), deps, log)).toBe(
      'reached',
    );
    expect(eventsTo('manager@fleet.example')).toEqual([FLEET_MANAGER_CREDIT_LIMIT_REACHED_EVENT]);
    expect(h.claim).toHaveBeenCalledTimes(2);
  });

  it('sends a fleet user nothing more when the claim of the month was taken', async () => {
    h.claim.mockResolvedValue(false);
    h.managers.mockResolvedValue([manager]);
    expect(await dispatchFleetCreditLimitNotices(check('warning'), deps, log)).toBeNull();
    expect(h.managers).not.toHaveBeenCalled();
    expect(h.dispatchSystemNotification).not.toHaveBeenCalled();
  });

  it('gives an address that got the notice as a billing contact no second one', async () => {
    h.contacts.mockResolvedValue({ emails: ['Manager@Fleet.example'], language: 'en' });
    h.managers.mockResolvedValue([manager]);
    await dispatchFleetCreditLimitNotices(check('warning'), deps, log);
    expect(h.dispatchSystemNotification).toHaveBeenCalledTimes(1);
    expect(h.dispatchSystemNotification.mock.calls[0]?.[1]).toBe(FLEET_CREDIT_LIMIT_WARNING_EVENT);
  });

  it('tells no fleet user while Fleets is off, and keeps the operator notice on a failure', async () => {
    h.managers.mockResolvedValue([manager]);
    h.fleetEnabled.mockResolvedValue(false);
    await dispatchFleetCreditLimitNotices(check('reached', 10_000), deps, log);
    expect(eventsTo('manager@fleet.example')).toEqual([]);
    expect(eventsTo('ops@example.com')).toEqual([FLEET_CREDIT_LIMIT_REACHED_EVENT]);

    h.fleetEnabled.mockResolvedValue(true);
    h.managers.mockRejectedValue(new Error('db down'));
    expect(await dispatchFleetCreditLimitNotices(check('reached', 10_000), deps, log)).toBe(
      'reached',
    );
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ fleetId: 'flt_1', kind: 'reached' }),
      'Fleet manager credit limit notice failed; continuing',
    );
  });
});
