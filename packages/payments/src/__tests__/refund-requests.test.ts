// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The request id of a refund: sent again it answers
// with the refund it made, whatever became of the first answer.

import { beforeEach, describe, expect, it, vi } from 'vitest';

interface RequestRow {
  requestId: string;
  paymentRecordId: number;
}

const h = vi.hoisted(() => ({
  records: new Map<number, Record<string, unknown>>(),
  requests: new Map<string, unknown>(),
  /** Runs before a request id is stored: another payment that uses it at the same time. */
  beforeClaim: null as (() => void) | null,
  creditPrepaidRefund: vi.fn(),
}));

vi.mock('drizzle-orm', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  eq: (_column: unknown, value: unknown) => value,
}));
vi.mock('@evtivity/database', () => {
  const tx = {
    select: () => ({
      from: () => ({
        where: (id: string) => Promise.resolve([h.requests.get(id)].filter((r) => r != null)),
      }),
    }),
    insert: () => ({
      values: (row: RequestRow) => ({
        onConflictDoNothing: () => ({
          returning: () => {
            h.beforeClaim?.();
            if (h.requests.has(row.requestId)) return Promise.resolve([]);
            h.requests.set(row.requestId, row);
            return Promise.resolve([row]);
          },
        }),
      }),
    }),
  };
  return {
    paymentRefundRequests: {},
    db: {
      transaction: async (run: (t: typeof tx) => Promise<unknown>) => {
        const before = [new Map(h.records), new Map(h.requests)] as const;
        try {
          return await run(tx);
        } catch (err) {
          [h.records, h.requests] = before;
          throw err;
        }
      },
    },
  };
});
vi.mock('../payment-records.js', async () => {
  const { db } = await import('@evtivity/database');
  const { paymentTransactionOf } = await import('./helpers/payment-tx.js');
  const { recordedRefunds } = await import('./helpers/refund-state.js');
  const ofSession = (id: string) =>
    [...h.records.values()].find((r) => r['sessionId'] === id) ?? null;
  return {
    inPaymentTransaction: paymentTransactionOf(db.transaction.bind(db) as never),
    lockRecord: (_tx: unknown, id: number) => Promise.resolve(h.records.get(id) ?? null),
    lockSessionRecord: (_tx: unknown, id: string) => Promise.resolve(ofSession(id)),
    findRecord: () => Promise.resolve(null),
    findSessionRecord: () => Promise.resolve(null),
    creditPrepaidRefund: h.creditPrepaidRefund,
    recordRefunds: (_tx: unknown, locked: PaymentRecord, report: never) => {
      const recorded = recordedRefunds(locked, report);
      h.records.set(locked.id, recorded.record);
      return Promise.resolve(recorded);
    },
  };
});

import { refundPaymentRecord } from '../refunds.js';
import {
  PaymentDeclinedError,
  PaymentProviderNotConfiguredError,
  PaymentProviderUnavailableError,
} from '../errors.js';
import type { PaymentContext } from '../context.js';
import type { PaymentRecord } from '../payment-records.js';

const ID = '6f0d1c1e-0000-4000-8000-000000000001';
const OTHER_ID = '6f0d1c1e-0000-4000-8000-000000000002';

function pay(id: number, over: Partial<PaymentRecord> = {}): void {
  h.records.set(id, {
    id,
    sessionId: `s${String(id)}`,
    driverId: 'd1',
    provider: 'stripe',
    providerPaymentId: `pi_${String(id)}`,
    paymentSource: 'web_portal',
    currency: 'EUR',
    preAuthAmountCents: 5000,
    capturedAmountCents: 3000,
    refundedAmountCents: 0,
    status: 'captured',
    metadata: null,
    chargeType: 'session',
    pendingOperation: null,
    providerRefunds: [],
    openCall: null,
    updatedAt: new Date(),
    ...over,
  });
}

/** What the provider holds: one refund per key, as Stripe and Adyen keep them. */
const booked = new Map<string, { refundId: string; amountCents: number }>();
let state: 'succeeded' | 'pending' = 'succeeded';
const refund = vi.fn((input: { idempotencyKey: string; amountCents: number }) => {
  const made = booked.get(input.idempotencyKey) ?? {
    refundId: `re_${String(booked.size + 1)}`,
    amountCents: input.amountCents,
  };
  booked.set(input.idempotencyKey, made);
  return Promise.resolve(
    state === 'pending' ? { state, operationRef: made.refundId } : { state, ...made },
  );
});
const provider: Record<string, unknown> = { id: 'stripe', refund };
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
let configured = true;
const ctx = {
  registry: {
    getPaymentProvider: () =>
      configured
        ? Promise.resolve(provider)
        : Promise.reject(new PaymentProviderNotConfiguredError('stripe')),
  },
  logger,
} as unknown as PaymentContext;

const record = (id = 1) => h.records.get(id) as unknown as PaymentRecord;
const ask = (over: object = {}) =>
  refundPaymentRecord(
    { sessionId: 's1', amountCents: 1000, reason: 'Late', requestId: ID, ...over },
    ctx,
  );

beforeEach(() => {
  h.records.clear();
  h.requests.clear();
  h.beforeClaim = null;
  h.creditPrepaidRefund.mockReset().mockResolvedValue({ status: 'credited' });
  booked.clear();
  refund.mockClear();
  state = 'succeeded';
  configured = true;
  delete provider['listRefunds'];
  pay(1);
  pay(2);
});

describe('a refund that is sent again', () => {
  it('without a request id is a second refund: the open refund covers the provider only', async () => {
    const plain = { sessionId: 's1', amountCents: 1000 };
    await refundPaymentRecord(plain, ctx);
    const second = await refundPaymentRecord(plain, ctx);
    expect(second).toMatchObject({ status: 'refunded', refundedNowCents: 1000 });
    expect(second).not.toHaveProperty('repeated');
    expect(record().refundedAmountCents).toBe(2000);
    expect(h.requests.size).toBe(0);
  });

  it('with its request id answers with the first refund and makes no other', async () => {
    const first = await ask();
    expect(first).toMatchObject({ status: 'refunded', refundedNowCents: 1000 });
    expect(first).not.toHaveProperty('repeated');
    for (let i = 0; i < 3; i++) {
      expect(await ask()).toMatchObject({
        status: 'refunded',
        repeated: true,
        refundedNowCents: 0,
        refundStatus: 'succeeded',
        refunds: [{ refundId: 're_1', amountCents: 1000 }],
      });
    }
    expect(booked.size).toBe(1);
    expect(record().refundedAmountCents).toBe(1000);
  });

  it('answers a full refund again, also when nothing is left', async () => {
    const full = { amountCents: undefined };
    await ask(full);
    expect(record().status).toBe('refunded');
    expect(await ask(full)).toMatchObject({ status: 'refunded', repeated: true, full: true });
  });

  it('says that a refund still waits at the provider', async () => {
    state = 'pending';
    await ask();
    expect(await ask()).toMatchObject({
      status: 'refunded',
      repeated: true,
      refundStatus: 'pending',
      pendingCents: 1000,
    });
    expect(booked.size).toBe(1);
  });

  it('makes a second refund of the same amount with a new id', async () => {
    await ask();
    await ask({ requestId: OTHER_ID });
    expect(record().refundedAmountCents).toBe(2000);
    // Each id still answers with its own refund.
    expect(await ask()).toMatchObject({ refunds: [{ refundId: 're_1' }] });
    expect(await ask({ requestId: OTHER_ID })).toMatchObject({ refunds: [{ refundId: 're_2' }] });
    expect(booked.size).toBe(2);
  });

  it.each([
    ['another amount', { amountCents: 900 }],
    ['no amount', { amountCents: undefined }],
    ['another reason', { reason: 'Broken cable' }],
    ['no reason', { reason: undefined }],
    ['another payment', { sessionId: 's2' }],
  ])('refuses the id with %s and changes nothing', async (_name, over) => {
    await ask();
    const before = [record(1), record(2)];
    expect(await ask(over)).toEqual({ status: 'request_id_reused' });
    expect([record(1), record(2)]).toEqual(before);
    expect(booked.size).toBe(1);
  });

  it('undoes the refund when another payment took the id at the same time', async () => {
    h.beforeClaim = () => {
      h.requests.set(ID, { requestId: ID, paymentRecordId: 2 });
    };
    expect(await ask()).toEqual({ status: 'request_id_reused' });
    expect(record().openCall).toBeNull();
    expect(refund).not.toHaveBeenCalled();
  });
});

describe('a refund the provider did not answer', () => {
  it('is asked again with the same key, once made', async () => {
    refund.mockRejectedValueOnce(new PaymentProviderUnavailableError('timeout'));
    expect(await ask()).toMatchObject({ status: 'provider_unavailable' });
    const again = await ask();
    // The first one that tells of the refund: nobody was told before.
    expect(again).toMatchObject({ status: 'refunded', refundedNowCents: 1000 });
    expect(again).not.toHaveProperty('repeated');
    const [first, second] = refund.mock.calls.map(([input]) => input.idempotencyKey);
    expect(second).toBe(first);
    expect(await ask()).toMatchObject({ repeated: true });
    expect(record().refundedAmountCents).toBe(1000);
  });

  it('binds another id that takes the open refund over to the same refund', async () => {
    refund.mockRejectedValueOnce(new PaymentProviderUnavailableError('timeout'));
    await ask();
    await ask({ requestId: OTHER_ID });
    expect(await ask({ requestId: OTHER_ID })).toMatchObject({ repeated: true });
    expect(await ask()).toMatchObject({ repeated: true });
    expect(booked.size).toBe(1);
  });

  it('is never made again when nobody can say whether it was made', async () => {
    refund.mockRejectedValueOnce(new PaymentProviderUnavailableError('timeout'));
    await ask();
    const open = record().openCall;
    h.records.set(1, { ...record(), openCall: { ...open, stoppedAt: '2026-12-29T00:00:00Z' } });
    refund.mockClear();
    expect(await ask()).toMatchObject({ status: 'provider_unavailable', refundedCents: 0 });
    expect(refund).not.toHaveBeenCalled();
    expect(record().refundedAmountCents).toBe(0);
  });

  it('is read at a provider that lists its refunds', async () => {
    refund.mockRejectedValueOnce(new PaymentProviderUnavailableError('timeout'));
    await ask();
    const open = record().openCall;
    h.records.set(1, { ...record(), openCall: { ...open, stoppedAt: '2026-12-29T00:00:00Z' } });
    refund.mockClear();
    provider['listRefunds'] = () =>
      Promise.resolve([
        { refundId: 're_9', amountCents: 1000, state: 'succeeded', key: open?.key },
      ]);
    expect(await ask()).toMatchObject({ status: 'refunded', refunds: [{ refundId: 're_9' }] });
    expect(refund).not.toHaveBeenCalled();
    expect(record().refundedAmountCents).toBe(1000);
  });
});

describe('a refund a webhook recorded before the repeat', () => {
  it.each([undefined, ID])('is not told a second time (request id %s)', async (requestId) => {
    // Adyen makes the refund, its answer is lost, and its event names no key of ours.
    refund.mockRejectedValueOnce(new PaymentProviderUnavailableError('timeout'));
    await ask({ requestId });
    h.records.set(1, {
      ...record(),
      refundedAmountCents: 1000,
      status: 'partially_refunded',
      providerRefunds: [
        {
          refundId: 're_1',
          paymentId: 'pi_1',
          amountCents: 1000,
          state: 'succeeded',
          requestedAt: '2026-12-29T00:00:00Z',
        },
      ],
    });
    state = 'pending';
    expect(await ask({ requestId })).toMatchObject({
      status: 'refunded',
      repeated: true,
      refundedNowCents: 0,
      refundStatus: 'succeeded',
      refunds: [{ refundId: 're_1', amountCents: 1000 }],
    });
    expect(record().refundedAmountCents).toBe(1000);
  });
});

describe('a refund over two charges whose second part got no answer', () => {
  const all = { amountCents: 3000 };
  beforeEach(async () => {
    pay(1, {
      preAuthAmountCents: 1000,
      metadata: { topUps: [{ paymentId: 'pi_top', amountCents: 2000, refundedCents: 0 }] },
    });
    refund
      .mockResolvedValueOnce({ state: 'succeeded', refundId: 're_hold', amountCents: 1000 })
      .mockRejectedValueOnce(new PaymentProviderUnavailableError('timeout'));
    expect(await ask(all)).toMatchObject({ status: 'provider_unavailable', refundedCents: 1000 });
  });

  it('still names the first part when there is no answer again', async () => {
    refund.mockRejectedValueOnce(new PaymentProviderUnavailableError('timeout'));
    expect(await ask(all)).toMatchObject({ status: 'provider_unavailable', refundedCents: 1000 });
    refund.mockRejectedValueOnce(new PaymentDeclinedError('no'));
    expect(await ask(all)).toMatchObject({ status: 'provider_refused', refundedCents: 1000 });
  });

  it('names both parts once the second one is made', async () => {
    expect(await ask(all)).toMatchObject({
      status: 'refunded',
      refundedNowCents: 2000,
      refunds: [{ refundId: 're_hold', amountCents: 1000 }, { amountCents: 2000 }],
    });
  });

  it('names the first part when nobody can answer for the second', async () => {
    const open = record().openCall;
    h.records.set(1, { ...record(), openCall: { ...open, stoppedAt: '2026-12-29T00:00:00Z' } });
    expect(await ask(all)).toMatchObject({ status: 'provider_unavailable', refundedCents: 1000 });
  });
});

describe('a provider that is not set up any more', () => {
  it('answers a repeat and a new request, and keeps the stopped refund', async () => {
    refund.mockRejectedValueOnce(new PaymentProviderUnavailableError('timeout'));
    await ask();
    const open = { ...record().openCall, stoppedAt: '2026-12-29T00:00:00Z' };
    h.records.set(1, { ...record(), openCall: open });
    configured = false;
    const answer = { status: 'not_configured', providerId: 'stripe' };
    expect(await ask()).toEqual(answer);
    expect(await ask({ requestId: undefined })).toEqual(answer);
    expect(record().openCall).toEqual(open);
  });

  it('leaves the id of a refund that never began free', async () => {
    configured = false;
    expect(await ask()).toMatchObject({ status: 'not_configured' });
    expect(h.requests.size).toBe(0);
  });
});

describe('a refund that was refused', () => {
  it('because the provider never made it leaves its key to nobody', async () => {
    refund.mockRejectedValueOnce(new PaymentProviderUnavailableError('timeout'));
    await ask();
    // Past the time the provider keeps the key, and its list does not name the refund.
    const open = { ...record().openCall, requestedAt: '2026-01-01T00:00:00Z' };
    h.records.set(1, { ...record(), openCall: open });
    provider['listRefunds'] = () => Promise.resolve([]);
    booked.clear();
    expect(await ask()).toMatchObject({ status: 'provider_refused' });
    expect(await ask({ requestId: OTHER_ID })).toMatchObject({ status: 'refunded' });
    // The old id never answers with the refund of the newer one.
    expect(await ask()).toMatchObject({ status: 'provider_refused', refundedCents: 0 });
  });

  it('by the provider stays refused for its id, and a new id asks again', async () => {
    refund.mockRejectedValueOnce(new PaymentDeclinedError('no'));
    expect(await ask()).toMatchObject({ status: 'provider_refused', refundedCents: 0 });
    refund.mockClear();
    expect(await ask()).toMatchObject({ status: 'provider_refused', refundedCents: 0 });
    expect(refund).not.toHaveBeenCalled();
    expect(await ask({ requestId: OTHER_ID })).toMatchObject({ status: 'refunded' });
  });

  it('after an earlier part says again what was refunded', async () => {
    pay(1, {
      preAuthAmountCents: 1000,
      metadata: { topUps: [{ paymentId: 'pi_top', amountCents: 2000, refundedCents: 0 }] },
    });
    const all = { amountCents: 3000 };
    refund
      .mockResolvedValueOnce({ state: 'succeeded', refundId: 're_1', amountCents: 1000 })
      .mockRejectedValueOnce(new PaymentDeclinedError('no'));
    const partly = { status: 'provider_refused', refundedCents: 1000 };
    expect(await ask(all)).toMatchObject(partly);
    refund.mockClear();
    expect(await ask(all)).toMatchObject(partly);
    expect(refund).not.toHaveBeenCalled();
  });

  it('after it was accepted is not made again', async () => {
    state = 'pending';
    await ask();
    const [entry] = record().providerRefunds;
    h.records.set(1, { ...record(), providerRefunds: [{ ...entry, state: 'failed' }] });
    expect(await ask()).toMatchObject({ status: 'provider_refused', refundedCents: 0 });
    expect(booked.size).toBe(1);
  });

  it('by EVtivity leaves the id free', async () => {
    expect(await ask({ amountCents: 9000 })).toMatchObject({ status: 'exceeds_remaining' });
    expect(h.requests.size).toBe(0);
    expect(await ask()).toMatchObject({ status: 'refunded' });
  });
});

describe('a refund to the balance of an RFID card', () => {
  beforeEach(() => {
    pay(1, { paymentSource: 'prepaid', provider: null, providerPaymentId: null });
  });

  it('is credited once for its id', async () => {
    expect(await ask()).toMatchObject({ status: 'refunded', refundedNowCents: 1000 });
    expect(await ask()).toMatchObject({ status: 'refunded', repeated: true, refundedNowCents: 0 });
    expect(h.creditPrepaidRefund).toHaveBeenCalledTimes(1);
    expect(record().refundedAmountCents).toBe(1000);
  });

  it('keeps the id for the answer about an RFID card that cannot be used', async () => {
    const card = { idToken: 'A1', state: 'expired' };
    h.creditPrepaidRefund.mockResolvedValueOnce({ status: 'prepaid_card_unusable', card });
    expect(await ask()).toMatchObject({ status: 'prepaid_card_unusable' });
    expect(await ask({ acceptUnusableCard: true })).toMatchObject({
      status: 'refunded',
      refundedNowCents: 1000,
    });
    expect(h.creditPrepaidRefund).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      { amountCents: 1000, acceptUnusableCard: true },
      expect.anything(),
    );
  });
});
