// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  users: [] as Array<Record<string, unknown>>,
  payments: [] as Array<Record<string, unknown>>,
  fail: false,
  queries: [] as string[],
  dispatch: vi.fn(),
}));
vi.mock('@evtivity/database', () => ({
  client: (first: unknown) => {
    if (!Array.isArray(first) || !('raw' in first)) return first;
    const text = (first as string[]).join('?');
    m.queries.push(text);
    if (m.fail) return Promise.reject(new Error('db down'));
    return Promise.resolve(text.includes('FROM users') ? m.users : m.payments);
  },
}));
vi.mock('@evtivity/lib', () => ({
  dispatchSystemNotification: m.dispatch,
}));
vi.mock('../payment-settlement.js', () => ({
  isAttentionEmpty: (a: Record<string, unknown[] | number>) =>
    Object.values(a).every((list) => typeof list === 'number' || list.length === 0),
}));

import { notifyPaymentAttention } from '../payment-attention-notice.js';

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const deps = { templatesDirs: ['/t'], csmsUrl: 'https://csms.test/', logger };
const NONE = {
  unknown: [],
  left: [],
  failed: [],
  found: [],
  invoiced: [],
  returned: [],
  terminals: [],
  differences: 0,
};
const USER = { id: 'u1', email: 'op@x.test', phone: null, language: 'de', timezone: 'UTC' };

beforeEach(() => {
  vi.clearAllMocks();
  m.users = [USER];
  m.payments = [
    { id: 3, session_id: 's1', reservation_id: null, cost_cents: 900, currency: 'EUR' },
    { id: 4, session_id: null, reservation_id: null, cost_cents: null, currency: 'EUR' },
  ];
  m.fail = false;
  m.queries.length = 0;
});

describe('notifyPaymentAttention', () => {
  it('sends nothing when there is nothing to tell', async () => {
    expect(await notifyPaymentAttention(NONE, deps)).toBe(0);
    expect(m.queries).toHaveLength(0);
  });

  it('names the payments to every operator who manages all payments', async () => {
    expect(await notifyPaymentAttention({ ...NONE, unknown: [3, 4], differences: 2 }, deps)).toBe(
      1,
    );
    expect(m.queries[0]).toContain('u.has_all_site_access');
    expect(m.dispatch).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'operator.PaymentsNeedAttention',
      expect.objectContaining({ email: 'op@x.test', language: 'de', userId: 'u1' }),
      {
        totalCount: 4,
        unknownCount: 2,
        unknownPayments: '3 (s1, 9.00 EUR) https://csms.test/sessions/s1?tab=payment; 4',
        leftCount: 0,
        leftPayments: '',
        failedCount: 0,
        failedPayments: '',
        foundCount: 0,
        foundPayments: '',
        invoicedCount: 0,
        invoicedPayments: '',
        returnedCount: 0,
        returnedRefunds: '',
        differenceCount: 2,
        paymentsUrl: 'https://csms.test/payments?needsAttention=true',
      },
      ['/t'],
    );
  });

  it('names each refund that came back with its own amount', async () => {
    const returned = [
      { paymentRecordId: 3, amountCents: 1500 },
      { paymentRecordId: 3, amountCents: 200 },
    ];
    m.payments = [{ id: 3, session_id: null, reservation_id: 'r1', currency: 'EUR' }];
    expect(await notifyPaymentAttention({ ...NONE, returned }, deps)).toBe(1);
    expect(m.dispatch.mock.calls[0]?.[3]).toMatchObject({
      returnedCount: 2,
      returnedRefunds:
        '3 (r1, 15.00 EUR) https://csms.test/reservations/r1; 3 (r1, 2.00 EUR) https://csms.test/reservations/r1',
    });
  });

  it('names captures at payment terminals with the payments without an answer', async () => {
    const terminals = [
      { transactionId: 'ptx_1', sessionId: 's9', amountCents: 5000, currency: 'EUR' },
      { transactionId: 'ptx_2', sessionId: null, amountCents: 100, currency: 'EUR' },
    ];
    await notifyPaymentAttention({ ...NONE, unknown: [4], terminals }, deps);
    expect(m.dispatch.mock.calls[0]?.[3]).toMatchObject({
      totalCount: 3,
      unknownCount: 3,
      unknownPayments: expect.stringMatching(
        /; ptx_1 \(s9, 50\.00 EUR\) https:\/\/csms\.test\/sessions\/s9\?tab=payment; ptx_2 \(1\.00 EUR\)$/,
      ),
    });
  });

  it('cuts a long list', async () => {
    const ids = Array.from({ length: 25 }, (_, i) => i + 1);
    await notifyPaymentAttention({ ...NONE, failed: ids }, deps);
    const variables = m.dispatch.mock.calls[0]?.[3] as Record<string, unknown>;
    expect(variables['failedCount']).toBe(25);
    expect(variables['failedPayments']).toMatch(/; \.\.\.$/);
  });

  it('warns without a recipient and never throws', async () => {
    m.users = [];
    expect(await notifyPaymentAttention({ ...NONE, differences: 1 }, deps)).toBe(0);
    m.fail = true;
    expect(await notifyPaymentAttention({ ...NONE, differences: 1 }, deps)).toBe(0);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});
