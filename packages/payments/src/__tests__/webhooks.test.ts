// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => {
  const inserts: Array<{ table: unknown; values: unknown; conflict: boolean }> = [];
  const insertResults: unknown[][] = [];
  const insert = vi.fn((table: unknown) => {
    const call = { table, values: undefined as unknown, conflict: false };
    inserts.push(call);
    const b = {
      values: (v: unknown) => {
        call.values = v;
        return b;
      },
      onConflictDoNothing: () => {
        call.conflict = true;
        return b;
      },
      returning: () => Promise.resolve(insertResults.shift() ?? [{ eventId: 'x' }]),
    };
    return b;
  });
  const updates: Array<{ set: unknown }> = [];
  const update = vi.fn(() => ({
    set: (v: unknown) => {
      updates.push({ set: v });
      return { where: () => Promise.resolve([]) };
    },
  }));
  // The rows a conflict reads back, and whether the event's lock is free.
  const selectResults: unknown[][] = [];
  const lock = { free: true, events: [] as string[] };
  const begin = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
    const lockTx = (_s: TemplateStringsArray, key: string) => {
      lock.events.push(`lock ${key}`);
      return Promise.resolve([{ locked: lock.free }]);
    };
    try {
      return await fn(lockTx);
    } finally {
      lock.events.push('unlock');
    }
  });
  return {
    inserts,
    insertResults,
    insert,
    updates,
    update,
    selectResults,
    lock,
    begin,
    deleteWhere: vi.fn(() => Promise.resolve()),
    findByPaymentId: vi.fn(),
    findByChargePaymentId: vi.fn(),
    lockRecord: vi.fn(),
    transaction: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({ tag: 'tx' })),
    markOpenPaymentFailed: vi.fn(),
    recordRefunds: vi.fn(),
    listRefunds: vi.fn(),
    refreshPayoutAccountById: vi.fn(),
    findRecord: vi.fn(),
    confirmOperation: vi.fn(),
    failPendingCapture: vi.fn(),
    markAuthorisationEnded: vi.fn(),
    markCaptured: vi.fn(),
    markHoldFailed: vi.fn(),
    correctFailedPayment: vi.fn(),
    findByOpenCallKey: vi.fn(),
    findChargeByKey: vi.fn(),
    markChargeCaptured: vi.fn(),
    markTopUpDeclined: vi.fn(),
    findByTopUpKey: vi.fn(),
    recordLateTopUp: vi.fn(),
    findByTakenKey: vi.fn(),
    noteTakenConfirmed: vi.fn(),
    noteTakenRefused: vi.fn(),
    markTopUpCharged: vi.fn(),
    attachGuestAuthorisation: vi.fn(),
    matchPendingAdjustment: vi.fn(),
    settleAdjustedHold: vi.fn(),
  };
});

vi.mock('@evtivity/database', () => ({
  client: { begin: h.begin, options: { max: 10 } },
  db: {
    insert: h.insert,
    update: h.update,
    select: () => ({
      from: () => ({ where: () => Promise.resolve(h.selectResults.shift() ?? []) }),
    }),
    delete: () => ({ where: h.deleteWhere }),
    transaction: h.transaction,
  },
  webhookEvents: {
    provider: 'we.provider',
    eventId: 'we.event_id',
    processedAt: 'we.processed_at',
  },
}));
vi.mock('drizzle-orm', () => ({
  and: (...args: unknown[]) => ({ op: 'and', args }),
  eq: (col: unknown, value: unknown) => ({ op: 'eq', col, value }),
}));
vi.mock('../payment-records.js', async () => ({
  inPaymentTransaction: (await import('./helpers/payment-tx.js')).paymentTransactionOf(
    h.transaction as never,
  ),
  findByPaymentId: h.findByPaymentId,
  isSessionOnInvoice: () => Promise.resolve(false),
  findByChargePaymentId: h.findByChargePaymentId,
  lockRecord: h.lockRecord,
  markOpenPaymentFailed: h.markOpenPaymentFailed,
  recordRefunds: h.recordRefunds,
  findRecord: h.findRecord,
  confirmOperation: h.confirmOperation,
  failPendingCapture: h.failPendingCapture,
  markAuthorisationEnded: h.markAuthorisationEnded,
  markCaptured: h.markCaptured,
  markHoldFailed: h.markHoldFailed,
  matchPendingAdjustment: h.matchPendingAdjustment,
  correctFailedPayment: h.correctFailedPayment,
  findByOpenCallKey: h.findByOpenCallKey,
  findChargeByKey: h.findChargeByKey,
  markChargeCaptured: h.markChargeCaptured,
  markTopUpDeclined: h.markTopUpDeclined,
  findByTopUpKey: h.findByTopUpKey,
  recordLateTopUp: h.recordLateTopUp,
  findByTakenKey: h.findByTakenKey,
  noteTakenConfirmed: h.noteTakenConfirmed,
  noteTakenRefused: h.noteTakenRefused,
  takenAnswers: (metadata: { taken?: unknown[] } | null) => metadata?.taken ?? [],
  markTopUpCharged: h.markTopUpCharged,
}));
vi.mock('../session-payments.js', () => ({ settleAdjustedHold: h.settleAdjustedHold }));
vi.mock('../guest-payments.js', () => ({
  GUEST_REFERENCE_PREFIX: 'guest_',
  attachGuestAuthorisation: h.attachGuestAuthorisation,
}));

vi.mock('../payout-accounts.js', () => ({
  refreshPayoutAccountById: h.refreshPayoutAccountById,
}));

import { WebhookEventBusyError, applyPaymentEvent, ingestPaymentWebhook } from '../webhooks.js';
import {
  PaymentProviderNotConfiguredError,
  WebhookNotConfiguredError,
  WebhookSignatureError,
} from '../errors.js';
import type { PaymentContext } from '../context.js';
import type { PaymentProviderRegistry } from '../registry.js';
import type { NormalizedPaymentEvent, WebhookAck } from '../types.js';
import type { PaymentRecord } from '../payment-records.js';
import { recordedRefunds } from './helpers/refund-state.js';

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const getPaymentProvider = vi.fn();
const verifyWebhook = vi.fn();
const ack: WebhookAck = { status: 200, contentType: 'application/json', body: '{}' };
const ctx: PaymentContext = {
  registry: { getPaymentProvider } as unknown as PaymentProviderRegistry,
  logger,
};

const at = new Date('2026-10-01T00:00:00Z');

/** A refund Adyen names. */
function refunded(
  overrides: Partial<Extract<NormalizedPaymentEvent, { type: 'payment.refunded' }>> = {},
): NormalizedPaymentEvent {
  return {
    type: 'payment.refunded',
    eventId: 'evt_r',
    paymentId: 'pi_1',
    occurredAt: at,
    refundId: 'MOD1',
    amountCents: 1000,
    ...overrides,
  };
}

/** The signal of Stripe that the refunds of a payment changed. */
const refundsChanged: NormalizedPaymentEvent = {
  type: 'payment.refunds_changed',
  eventId: 'evt_s',
  paymentId: 'pi_1',
  occurredAt: at,
};
const listed = (refundId: string, amountCents: number, state = 'succeeded', key = null) => ({
  refundId,
  amountCents,
  state,
  key,
  createdAt: at,
});

/** The record as the last event left it. */
let saved: PaymentRecord | null = null;

beforeEach(() => {
  h.inserts.length = 0;
  h.insertResults.length = 0;
  h.updates.length = 0;
  h.selectResults.length = 0;
  h.lock.free = true;
  h.lock.events.length = 0;
  getPaymentProvider.mockResolvedValue({
    id: 'stripe',
    verifyWebhook,
    webhookAck: () => ack,
    listRefunds: h.listRefunds,
  });
  verifyWebhook.mockReturnValue([]);
  h.listRefunds.mockResolvedValue([]);
  h.findByPaymentId.mockResolvedValue({
    id: 5,
    status: 'captured',
    capturedAmountCents: 3000,
    refundedAmountCents: 0,
    providerPaymentId: 'pi_1',
    metadata: null,
    openCall: null,
    updatedAt: at,
    providerRefunds: [],
  });
  // The refund reads the record again under its lock.
  h.lockRecord.mockImplementation(() => h.findByPaymentId() as unknown);
  h.correctFailedPayment.mockResolvedValue(null);
  h.findByOpenCallKey.mockResolvedValue(null);
  h.findByTopUpKey.mockResolvedValue(null);
  h.findChargeByKey.mockResolvedValue(null);
  // A record without top-ups is found by its own payment, as before.
  h.findByChargePaymentId.mockImplementation(
    (provider: string, id: string) => h.findByPaymentId(provider, id) as unknown,
  );
  h.markOpenPaymentFailed.mockResolvedValue(true);
  saved = null;
  h.recordRefunds.mockImplementation(
    (_tx: unknown, locked: PaymentRecord, report: Parameters<typeof recordedRefunds>[1]) => {
      const recorded = recordedRefunds(locked, report);
      saved = recorded.record;
      return Promise.resolve(recorded);
    },
  );
  h.findRecord.mockImplementation((id: number) => Promise.resolve({ id, status: 'changed' }));
});

describe('ingestPaymentWebhook', () => {
  it('throws WebhookNotConfiguredError when the provider is not configured', async () => {
    getPaymentProvider.mockRejectedValue(new PaymentProviderNotConfiguredError('adyen'));
    await expect(ingestPaymentWebhook('adyen', '{}', {}, ctx)).rejects.toBeInstanceOf(
      WebhookNotConfiguredError,
    );
  });

  it('propagates other provider lookup errors', async () => {
    getPaymentProvider.mockRejectedValue(new Error('db down'));
    await expect(ingestPaymentWebhook('stripe', '{}', {}, ctx)).rejects.toThrow('db down');
  });

  it('propagates signature errors and records nothing', async () => {
    verifyWebhook.mockImplementation(() => {
      throw new WebhookSignatureError('invalid', 'bad signature');
    });
    await expect(
      ingestPaymentWebhook('stripe', 'raw', { 'stripe-signature': 's' }, ctx),
    ).rejects.toBeInstanceOf(WebhookSignatureError);
    expect(h.insert).not.toHaveBeenCalled();
  });

  it('forgets the event id and rethrows when applying fails', async () => {
    verifyWebhook.mockReturnValue([
      refunded({ eventId: 'evt_9' }),
      refunded({ eventId: 'evt_10' }),
    ]);
    h.recordRefunds.mockRejectedValue(new Error('db timeout'));
    await expect(ingestPaymentWebhook('stripe', 'raw', {}, ctx)).rejects.toThrow('db timeout');
    expect(h.deleteWhere).toHaveBeenCalledOnce();
    expect(h.deleteWhere).toHaveBeenCalledWith({
      op: 'and',
      args: [
        { op: 'eq', col: 'we.provider', value: 'stripe' },
        { op: 'eq', col: 'we.event_id', value: 'evt_9' },
      ],
    });
    expect(h.inserts).toHaveLength(1);
  });

  it('dedupes on event id, applies first-seen events and returns the ack', async () => {
    verifyWebhook.mockReturnValue([
      {
        type: 'payment.failed',
        eventId: 'evt_1',
        paymentId: 'pi_1',
        occurredAt: at,
        reason: 'declined',
        providerType: 'payment_intent.payment_failed',
      },
      { type: 'ignored', eventId: 'evt_2', providerType: 'customer.created', occurredAt: at },
      refunded({ eventId: 'evt_3' }),
    ]);
    h.insertResults.push([{ eventId: 'evt_1' }], [], [{ eventId: 'evt_3' }]);
    // evt_2 was applied before.
    h.selectResults.push([{ processedAt: new Date() }]);
    const headers = { 'stripe-signature': 'sig' };

    const result = await ingestPaymentWebhook('stripe', 'raw', headers, ctx);

    expect(verifyWebhook).toHaveBeenCalledWith('raw', headers);
    expect(result).toEqual({
      ack,
      applied: 2,
      duplicates: 1,
      notices: [
        { kind: 'record_changed', record: { id: 5, status: 'changed' } },
        { kind: 'refund_succeeded', record: saved, amountCents: 1000 },
      ],
    });
    expect(h.inserts.map((c) => c.values)).toEqual([
      {
        provider: 'stripe',
        eventId: 'evt_1',
        eventType: 'payment_intent.payment_failed',
        processedAt: null,
      },
      { provider: 'stripe', eventId: 'evt_2', eventType: 'customer.created', processedAt: null },
      { provider: 'stripe', eventId: 'evt_3', eventType: 'payment.refunded', processedAt: null },
    ]);
    expect(h.inserts.every((c) => c.conflict)).toBe(true);
    expect(h.markOpenPaymentFailed).toHaveBeenCalledOnce();
    expect(h.recordRefunds).toHaveBeenCalledOnce();
    expect(h.deleteWhere).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      { eventId: 'evt_2' },
      'Duplicate webhook event, skipping',
    );
  });

  describe('the apply under the event lock', () => {
    const failed = {
      type: 'payment.failed',
      eventId: 'evt_x',
      paymentId: 'pi_1',
      occurredAt: at,
      reason: 'declined',
      providerType: 'payment_intent.payment_failed',
    };

    it('applies an unprocessed event whose lock is free (a crashed apply), then marks it processed', async () => {
      verifyWebhook.mockReturnValue([failed]);
      h.insertResults.push([]);
      h.selectResults.push([{ processedAt: null }]);
      h.findByPaymentId.mockResolvedValue({ id: 5, status: 'pre_authorized' });
      h.markOpenPaymentFailed.mockResolvedValue({ id: 5, status: 'failed' });

      const result = await ingestPaymentWebhook('stripe', 'raw', {}, ctx);

      expect(result).toMatchObject({ applied: 1, duplicates: 0 });
      expect(logger.warn).toHaveBeenCalledWith(
        { provider: 'stripe', eventId: 'evt_x' },
        'Webhook event whose earlier apply never finished, applying it again',
      );
      expect(h.updates.at(-1)?.set).toMatchObject({ processedAt: expect.any(Date) });
      expect(h.lock.events).toEqual(['lock payment-webhook:stripe:evt_x', 'unlock']);
    });

    it('never applies an event whose lock another apply holds (a slow apply)', async () => {
      verifyWebhook.mockReturnValue([failed]);
      h.lock.free = false;

      await expect(ingestPaymentWebhook('stripe', 'raw', {}, ctx)).rejects.toBeInstanceOf(
        WebhookEventBusyError,
      );
      expect(h.inserts).toHaveLength(0);
      expect(h.markOpenPaymentFailed).not.toHaveBeenCalled();
      expect(h.deleteWhere).not.toHaveBeenCalled();
    });

    it('skips a processed event as a duplicate', async () => {
      verifyWebhook.mockReturnValue([failed]);
      h.insertResults.push([]);
      h.selectResults.push([{ processedAt: new Date() }]);

      const result = await ingestPaymentWebhook('stripe', 'raw', {}, ctx);

      expect(result).toMatchObject({ applied: 0, duplicates: 1 });
      expect(h.markOpenPaymentFailed).not.toHaveBeenCalled();
    });

    it('forgets the event inside its lock when the apply fails', async () => {
      verifyWebhook.mockReturnValue([failed]);
      h.findByPaymentId.mockRejectedValue(new Error('db down'));

      await expect(ingestPaymentWebhook('stripe', 'raw', {}, ctx)).rejects.toThrow('db down');
      expect(h.deleteWhere).toHaveBeenCalledOnce();
      expect(h.lock.events.at(-1)).toBe('unlock');
    });
  });

  it('applies the events as the provider webhook actor, whatever the caller actor', async () => {
    verifyWebhook.mockReturnValue([
      {
        type: 'payment.failed',
        eventId: 'evt_1',
        paymentId: 'pi_1',
        occurredAt: at,
        reason: 'declined',
        providerType: 'payment_intent.payment_failed',
      },
    ]);
    h.insertResults.push([{ eventId: 'evt_1' }]);
    await ingestPaymentWebhook(
      'stripe',
      'raw',
      {},
      {
        ...ctx,
        actor: { actor: 'operator', actorUserId: 'u1' },
      },
    );
    expect(h.markOpenPaymentFailed).toHaveBeenCalledWith(
      5,
      expect.any(String),
      expect.any(String),
      expect.objectContaining({
        logger,
        actor: { actor: 'system', actorLabel: 'payment-webhook:stripe' },
      }),
    );
  });
});

describe('applyPaymentEvent', () => {
  describe('payment.failed', () => {
    const failed = (reason: string | null, providerType?: string): NormalizedPaymentEvent => ({
      type: 'payment.failed',
      eventId: 'evt_f',
      paymentId: 'pi_1',
      occurredAt: at,
      reason,
      ...(providerType != null ? { providerType } : {}),
    });

    it('marks an open payment failed with a labelled reason', async () => {
      await applyPaymentEvent('stripe', failed('card_declined'), ctx);
      expect(h.findByPaymentId).toHaveBeenCalledWith('stripe', 'pi_1');
      expect(h.markOpenPaymentFailed).toHaveBeenCalledWith(
        5,
        'Stripe webhook: card_declined',
        expect.any(String),
        ctx,
      );
      expect(logger.info).toHaveBeenCalledWith(
        { paymentId: 'pi_1', reason: 'card_declined' },
        'Payment marked as failed via webhook',
      );
    });

    it('cuts the provider reason to 480 characters', async () => {
      await applyPaymentEvent('adyen', failed('r'.repeat(600)), ctx);
      expect(h.markOpenPaymentFailed).toHaveBeenCalledWith(
        5,
        `Adyen webhook: ${'r'.repeat(480)}`,
        expect.any(String),
        ctx,
      );
    });

    it('falls back to the provider event type, then the normalized type', async () => {
      await applyPaymentEvent('stripe', failed(null, 'payment_intent.payment_failed'), ctx);
      expect(h.markOpenPaymentFailed).toHaveBeenLastCalledWith(
        5,
        'Stripe webhook: payment_intent.payment_failed',
        expect.any(String),
        ctx,
      );
      await applyPaymentEvent('custom', failed(null), ctx);
      expect(h.markOpenPaymentFailed).toHaveBeenLastCalledWith(
        5,
        'custom webhook: payment.failed',
        expect.any(String),
        ctx,
      );
    });

    it('leaves a terminal record alone and logs it', async () => {
      h.markOpenPaymentFailed.mockResolvedValue(false);
      await applyPaymentEvent('simulated', failed('x'), ctx);
      expect(h.markOpenPaymentFailed).toHaveBeenCalledWith(
        5,
        'Simulated webhook: x',
        expect.any(String),
        ctx,
      );
      expect(logger.info).toHaveBeenCalledWith(
        { paymentId: 'pi_1', status: 'captured' },
        'Payment failure webhook ignored: record is in a terminal state',
      );
    });

    it('tells of a refusal of what was recorded as taken, found by its key', async () => {
      const record = { id: 5, status: 'captured', metadata: { taken: [{}] } };
      h.findByPaymentId.mockResolvedValue(null);
      h.findByChargePaymentId.mockResolvedValueOnce(null);
      h.findByTakenKey.mockResolvedValueOnce(record);
      h.noteTakenRefused.mockResolvedValueOnce(record);
      const event = { ...failed('no'), merchantReference: 'topup_PSP1' };
      expect(await applyPaymentEvent('adyen', event, ctx)).toEqual({
        kind: 'taken_refused',
        record,
      });
      const report = { of: 'charge', paymentId: 'pi_1', key: 'topup_PSP1' };
      expect(h.noteTakenRefused).toHaveBeenCalledWith(5, report, 'no');
    });

    it('does nothing for an unknown payment', async () => {
      h.findByPaymentId.mockResolvedValue(null);
      await applyPaymentEvent('stripe', failed('x'), ctx);
      expect(h.markOpenPaymentFailed).not.toHaveBeenCalled();
    });
  });

  describe('payment.refunds_changed', () => {
    it('reads the refunds at the provider and merges them, whatever the event says', async () => {
      h.listRefunds.mockResolvedValue([listed('re_1', 1000), listed('re_2', 400, 'pending')]);
      // Made in the dashboard: nobody asked for it, so nobody is told.
      expect(await applyPaymentEvent('stripe', refundsChanged, ctx)).toEqual([]);
      expect(h.listRefunds).toHaveBeenCalledWith('pi_1');
      expect(h.lockRecord).toHaveBeenCalledWith({ tag: 'tx' }, 5);
      expect(saved).toMatchObject({ status: 'partially_refunded', refundedAmountCents: 1000 });
      expect(h.recordRefunds.mock.calls[0]?.[2]).toMatchObject({ allOf: ['pi_1'] });
    });

    it('tells of our own refund and of one that failed later', async () => {
      h.listRefunds.mockResolvedValue([listed('re_1', 1000, 'succeeded', 'k1' as never)]);
      expect(await applyPaymentEvent('stripe', refundsChanged, ctx)).toMatchObject([
        { kind: 'refund_succeeded', amountCents: 1000 },
      ]);
      h.findByPaymentId.mockResolvedValue(saved);
      h.listRefunds.mockResolvedValue([listed('re_1', 1000, 'failed', 'k1' as never)]);
      expect(await applyPaymentEvent('stripe', refundsChanged, ctx)).toMatchObject([
        { kind: 'refund_failed', amountCents: 1000 },
      ]);
      expect(saved).toMatchObject({ status: 'captured', refundedAmountCents: 0 });
    });

    it('changes nothing without an answer, and the provider delivers the event again', async () => {
      h.listRefunds.mockRejectedValue(new Error('timeout'));
      verifyWebhook.mockReturnValue([refundsChanged]);
      h.insertResults.push([{ eventId: 'evt_s' }]);
      await expect(ingestPaymentWebhook('stripe', 'raw', {}, ctx)).rejects.toThrow('timeout');
      expect(h.recordRefunds).not.toHaveBeenCalled();
      expect(h.deleteWhere).toHaveBeenCalledOnce();
    });

    it('does nothing for an unknown payment, a gone record or a provider that cannot be asked', async () => {
      h.findByPaymentId.mockResolvedValueOnce(null);
      expect(await applyPaymentEvent('stripe', refundsChanged, ctx)).toBeNull();
      expect(h.listRefunds).not.toHaveBeenCalled();
      h.lockRecord.mockResolvedValueOnce(null);
      expect(await applyPaymentEvent('stripe', refundsChanged, ctx)).toBeNull();
      getPaymentProvider.mockResolvedValue({ id: 'adyen' });
      expect(await applyPaymentEvent('adyen', refundsChanged, ctx)).toBeNull();
      expect(h.recordRefunds).not.toHaveBeenCalled();
    });
  });

  describe('payment.refunded', () => {
    it('merges the refund it names, once', async () => {
      const event = refunded({ refundId: 're_1', operationRef: 'OP1', amountCents: 500 });
      expect(await applyPaymentEvent('adyen', event, ctx)).toMatchObject([
        { kind: 'refund_succeeded', amountCents: 500 },
      ]);
      expect(saved).toMatchObject({
        status: 'partially_refunded',
        refundedAmountCents: 500,
        providerRefunds: [{ refundId: 'OP1', paymentId: 'pi_1', state: 'succeeded' }],
      });
      h.findByPaymentId.mockResolvedValue(saved);
      expect(await applyPaymentEvent('adyen', event, ctx)).toBeNull();
      expect(saved?.refundedAmountCents).toBe(500);
    });

    it('does nothing for an unknown payment or a gone record', async () => {
      h.findByPaymentId.mockResolvedValueOnce(null);
      expect(await applyPaymentEvent('adyen', refunded(), ctx)).toBeNull();
      h.lockRecord.mockResolvedValueOnce(null);
      expect(await applyPaymentEvent('adyen', refunded(), ctx)).toBeNull();
      expect(h.recordRefunds).not.toHaveBeenCalled();
    });
  });

  it('warns on a dispute', async () => {
    await applyPaymentEvent(
      'stripe',
      {
        type: 'payment.disputed',
        eventId: 'evt_d',
        paymentId: 'pi_1',
        occurredAt: at,
        disputeId: 'dp_1',
        reason: 'fraudulent',
      },
      ctx,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      { paymentId: 'pi_1', disputeId: 'dp_1', reason: 'fraudulent' },
      'Payment dispute created',
    );
  });

  it('logs an ignored event at debug', async () => {
    await applyPaymentEvent(
      'stripe',
      { type: 'ignored', eventId: 'evt_i', providerType: 'customer.updated', occurredAt: at },
      ctx,
    );
    expect(logger.debug).toHaveBeenCalledWith(
      { type: 'customer.updated' },
      'Unhandled webhook event type',
    );
    expect(h.findByPaymentId).not.toHaveBeenCalled();
  });

  const payoutEvent = {
    type: 'payout_account.updated' as const,
    eventId: 'evt_a',
    accountId: 'acct_1',
    occurredAt: at,
    providerType: 'account.updated',
  };

  it('refreshes the payout account from the provider, never from the payload', async () => {
    h.refreshPayoutAccountById.mockResolvedValueOnce(2);
    await applyPaymentEvent('stripe', payoutEvent, ctx);
    expect(h.refreshPayoutAccountById).toHaveBeenCalledWith('acct_1', ctx);
    expect(logger.info).toHaveBeenCalledWith(
      { accountId: 'acct_1', updated: 2 },
      'Payout account status refreshed',
    );
    expect(h.findByPaymentId).not.toHaveBeenCalled();
    expect(h.findByChargePaymentId).not.toHaveBeenCalled();
  });

  it('logs an account no site uses at info', async () => {
    h.refreshPayoutAccountById.mockResolvedValueOnce(0);
    await applyPaymentEvent('stripe', payoutEvent, ctx);
    expect(logger.info).toHaveBeenCalledWith(
      { accountId: 'acct_1' },
      'Payout account event for an account no site uses',
    );
  });

  it('throws when the account cannot be read, so the provider retries', async () => {
    h.refreshPayoutAccountById.mockRejectedValueOnce(new Error('Stripe down'));
    await expect(applyPaymentEvent('stripe', payoutEvent, ctx)).rejects.toThrow('Stripe down');
  });
});

describe('applyPaymentEvent: authorisation adjustment (P10 Part D)', () => {
  const hold = {
    id: 9,
    status: 'pre_authorized',
    providerPaymentId: 'PSP1',
    pendingOperation: 'adjust',
    pendingOperationRef: 'ADJ1',
  };
  const adjusted = (
    overrides: Partial<Extract<NormalizedPaymentEvent, { type: 'payment.adjusted' }>> = {},
  ): NormalizedPaymentEvent => ({
    type: 'payment.adjusted',
    eventId: 'AUTHORISATION_ADJUSTMENT:ADJ1:true',
    paymentId: 'PSP1',
    operationRef: 'ADJ1',
    occurredAt: at,
    authorizedCents: 7000,
    success: true,
    ...overrides,
  });

  beforeEach(() => {
    h.findByChargePaymentId.mockResolvedValue(hold);
    h.matchPendingAdjustment.mockResolvedValue(hold);
    h.findRecord.mockResolvedValue({ ...hold, status: 'captured' });
    h.settleAdjustedHold.mockResolvedValue({
      mode: 'card',
      status: 'captured',
      paymentRecordId: 9,
      driverId: 'd1',
      capturedCents: 7000,
      shortfallCents: 0,
      recorded: true,
    });
  });

  it('settles the hold at the adjusted amount and tells the driver', async () => {
    const notice = await applyPaymentEvent('adyen', adjusted(), ctx);
    expect(h.matchPendingAdjustment).toHaveBeenCalledWith(9, 'ADJ1');
    expect(h.settleAdjustedHold).toHaveBeenCalledWith(
      hold,
      { success: true, authorizedCents: 7000 },
      ctx,
    );
    expect(notice).toEqual({
      kind: 'session_paid',
      record: { ...hold, status: 'captured' },
      amountCents: 7000,
    });
    expect(logger.info).toHaveBeenCalledWith(
      { paymentRecordId: 9, authorizedCents: 7000, operationRef: 'ADJ1' },
      'Authorisation adjusted via webhook; capturing the final cost',
    );
  });

  it('falls back to the hold and a top-up when the adjustment was refused', async () => {
    await applyPaymentEvent('adyen', adjusted({ success: false, authorizedCents: 0 }), ctx);
    expect(h.settleAdjustedHold).toHaveBeenCalledWith(
      hold,
      { success: false, authorizedCents: 0 },
      ctx,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      { paymentRecordId: 9, operationRef: 'ADJ1' },
      'Authorisation adjustment refused; capturing the hold and charging the rest as a top-up',
    );
  });

  it('reports a failed capture to the driver', async () => {
    h.settleAdjustedHold.mockResolvedValue({
      mode: 'card',
      status: 'failed',
      paymentRecordId: 9,
      driverId: 'd1',
      reason: 'Refused',
    });
    h.findRecord.mockResolvedValue({ ...hold, status: 'failed' });
    expect(await applyPaymentEvent('adyen', adjusted(), ctx)).toEqual({
      kind: 'capture_failed',
      record: { ...hold, status: 'failed' },
      reason: 'Refused',
    });
  });

  it('refreshes the operator UI for an unconfirmed capture, a cancel or a pending adjustment', async () => {
    for (const outcome of [
      { mode: 'card', status: 'unconfirmed', paymentRecordId: 9, driverId: 'd1' },
      { mode: 'card', status: 'cancelled', paymentRecordId: 9 },
      { mode: 'card', status: 'adjusting', paymentRecordId: 9, driverId: 'd1' },
    ]) {
      h.settleAdjustedHold.mockResolvedValueOnce(outcome);
      expect(await applyPaymentEvent('adyen', adjusted(), ctx)).toMatchObject({
        kind: 'record_changed',
      });
    }
  });

  it('returns nothing when the settlement had nothing to settle or the record is gone', async () => {
    h.settleAdjustedHold.mockResolvedValueOnce({ mode: 'none' });
    expect(await applyPaymentEvent('adyen', adjusted(), ctx)).toBeNull();
    h.findRecord.mockResolvedValueOnce(null);
    expect(await applyPaymentEvent('adyen', adjusted(), ctx)).toBeNull();
  });

  it('ignores an event for an unknown payment', async () => {
    h.findByChargePaymentId.mockResolvedValue(null);
    expect(await applyPaymentEvent('adyen', adjusted(), ctx)).toBeNull();
    expect(h.matchPendingAdjustment).not.toHaveBeenCalled();
  });

  it('ignores an adjustment that is not pending, foreign or without a reference', async () => {
    h.matchPendingAdjustment.mockResolvedValue(null);
    expect(await applyPaymentEvent('adyen', adjusted(), ctx)).toBeNull();
    expect(logger.info).toHaveBeenCalledWith(
      { paymentRecordId: 9, status: 'pre_authorized', operationRef: 'ADJ1' },
      'Adjustment webhook ignored: no matching pending adjustment',
    );
    h.matchPendingAdjustment.mockClear();
    const withoutRef = adjusted() as Extract<NormalizedPaymentEvent, { type: 'payment.adjusted' }>;
    delete withoutRef.operationRef;
    expect(await applyPaymentEvent('adyen', withoutRef, ctx)).toBeNull();
    // A top-up payment of the record is not the hold.
    expect(await applyPaymentEvent('adyen', adjusted({ paymentId: 'TOPUP1' }), ctx)).toBeNull();
    expect(h.matchPendingAdjustment).not.toHaveBeenCalled();
    expect(h.settleAdjustedHold).not.toHaveBeenCalled();
  });
});

describe('applyPaymentEvent: async provider confirmations (P10a)', () => {
  const base = { eventId: 'evt_x', paymentId: 'PSP1', operationRef: 'MOD1', occurredAt: at };
  const hold = {
    id: 9,
    status: 'pre_authorized',
    providerPaymentId: 'PSP1',
    pendingOperationRef: null,
    refundedAmountCents: 0,
  };
  const captured = {
    ...hold,
    status: 'captured',
    pendingOperation: 'capture',
    pendingOperationRef: 'MOD1',
  };
  const cancelHold = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    h.findByChargePaymentId.mockResolvedValue(captured);
    h.findRecord.mockImplementation((id: number) => Promise.resolve({ id, status: 'changed' }));
    h.confirmOperation.mockResolvedValue(false);
    h.failPendingCapture.mockResolvedValue(null);
    h.markAuthorisationEnded.mockResolvedValue(false);
    h.markCaptured.mockResolvedValue(false);
    h.markHoldFailed.mockResolvedValue(false);
    cancelHold.mockResolvedValue({ state: 'pending', operationRef: 'CANCELREF' });
    getPaymentProvider.mockResolvedValue({ id: 'adyen', cancelHold });
  });

  describe('payment.captured', () => {
    const event: NormalizedPaymentEvent = { ...base, type: 'payment.captured', amountCents: 4000 };

    it('applies nothing for an amount in another currency than the record', async () => {
      h.findByChargePaymentId.mockResolvedValue({ ...hold, currency: 'EUR' });
      h.confirmOperation.mockClear();
      h.markCaptured.mockClear();
      const notice = await applyPaymentEvent('adyen', { ...event, currency: 'USD' }, ctx);
      expect(notice).toBeNull();
      expect(h.confirmOperation).not.toHaveBeenCalled();
      expect(h.markCaptured).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ recordCurrency: 'EUR', eventCurrency: 'USD' }),
        'Payment webhook amount is in another currency than the record; event not applied',
      );
    });

    it('confirms the pending capture with the same reference', async () => {
      h.confirmOperation.mockResolvedValue(true);
      const notice = await applyPaymentEvent('adyen', event, ctx);
      expect(h.findByChargePaymentId).toHaveBeenCalledWith('adyen', 'PSP1');
      expect(h.confirmOperation).toHaveBeenCalledWith(9, 'capture', 'MOD1');
      expect(notice).toEqual({ kind: 'capture_confirmed', record: { id: 9, status: 'changed' } });
    });

    it('captures an open hold when the confirmation arrives before the capture was recorded', async () => {
      h.findByChargePaymentId.mockResolvedValue(hold);
      h.markCaptured.mockResolvedValue(true);
      const notice = await applyPaymentEvent('adyen', event, ctx);
      expect(h.markCaptured).toHaveBeenCalledWith(
        9,
        { capturedCents: 4000, failureReason: null, confirmedRef: 'MOD1' },
        ctx,
      );
      expect(notice).toMatchObject({ kind: 'capture_confirmed' });
    });

    it('ignores a capture of a failed record (a CAPTURE after CAPTURE_FAILED does not revive it)', async () => {
      h.findByChargePaymentId.mockResolvedValue({ ...captured, status: 'failed' });
      expect(await applyPaymentEvent('adyen', event, ctx)).toBeNull();
      expect(h.markCaptured).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        { paymentRecordId: 9, status: 'failed', operationRef: 'MOD1' },
        'Capture webhook ignored: no matching pending capture',
      );
    });

    it.each(['failed', 'cancelled'])('corrects a payment that is wrongly %s', async (status) => {
      h.findByChargePaymentId.mockResolvedValue({ ...captured, status });
      h.correctFailedPayment.mockResolvedValue({ id: 9, status: 'captured' });
      expect(await applyPaymentEvent('adyen', event, ctx)).toMatchObject({
        kind: 'capture_confirmed',
      });
      // The writer refuses the reference of a capture that failed.
      expect(h.correctFailedPayment).toHaveBeenCalledWith(
        9,
        { capturedCents: 4000, operationRef: 'MOD1', fromStatus: status },
        ctx,
      );
    });

    it('does nothing for a payment without a record', async () => {
      h.findByChargePaymentId.mockResolvedValue(null);
      expect(await applyPaymentEvent('adyen', event, ctx)).toBeNull();
      expect(h.confirmOperation).not.toHaveBeenCalled();
    });
  });

  describe('payment.capture_failed', () => {
    const event: NormalizedPaymentEvent = {
      ...base,
      type: 'payment.capture_failed',
      reason: 'Insufficient balance',
    };

    it('fails the capture with the matching reference and returns the notice', async () => {
      const failed = { ...captured, status: 'failed' };
      h.failPendingCapture.mockResolvedValue(failed);
      const notice = await applyPaymentEvent('adyen', event, ctx);
      expect(h.failPendingCapture).toHaveBeenCalledWith(
        9,
        'MOD1',
        'Adyen capture failed: Insufficient balance',
        ctx,
      );
      expect(notice).toEqual({
        kind: 'capture_failed',
        record: failed,
        reason: 'Insufficient balance',
      });
    });

    it('fails an open hold when the failure arrives before the capture was recorded', async () => {
      h.findByChargePaymentId.mockResolvedValue(hold);
      h.markHoldFailed.mockResolvedValue(true);
      h.findRecord.mockResolvedValue({ id: 9, status: 'failed' });
      const notice = await applyPaymentEvent('adyen', event, ctx);
      expect(h.markHoldFailed).toHaveBeenCalledWith(
        9,
        'Adyen capture failed: Insufficient balance',
        ctx,
        'MOD1',
      );
      expect(notice).toMatchObject({ kind: 'capture_failed', record: { status: 'failed' } });
    });

    it('fails a capture that was confirmed while the failure was applied', async () => {
      h.findByChargePaymentId.mockResolvedValueOnce(hold).mockResolvedValueOnce(captured);
      h.markHoldFailed.mockResolvedValueOnce(false);
      h.failPendingCapture.mockResolvedValueOnce(null).mockResolvedValueOnce({
        id: 9,
        status: 'failed',
      });
      expect(await applyPaymentEvent('adyen', event, ctx)).toMatchObject({
        kind: 'capture_failed',
        record: { status: 'failed' },
      });
    });

    it('logs an error for a failure it cannot apply (foreign reference or refunded record)', async () => {
      h.findByChargePaymentId.mockResolvedValue({ ...captured, refundedAmountCents: 500 });
      expect(await applyPaymentEvent('adyen', event, ctx)).toBeNull();
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ paymentRecordId: 9, refundedAmountCents: 500 }),
        'Capture failure webhook not applied: no matching capture of an unrefunded record',
      );
    });

    it('tells of a failed capture that is not the recorded one', async () => {
      const answered = { ...captured, metadata: { taken: [{}] } };
      h.findByChargePaymentId.mockResolvedValue(answered);
      h.noteTakenRefused.mockResolvedValueOnce(answered);
      expect(await applyPaymentEvent('adyen', event, ctx)).toMatchObject({ kind: 'taken_refused' });
      const report = { of: 'capture', paymentId: event.paymentId, ref: 'MOD1' };
      expect(h.noteTakenRefused).toHaveBeenCalledWith(9, report, 'Insufficient balance');
    });

    it('uses a reason without a provider reason', async () => {
      await applyPaymentEvent('adyen', { ...event, reason: null }, ctx);
      expect(h.failPendingCapture).toHaveBeenCalledWith(9, 'MOD1', 'Adyen capture failed', ctx);
    });
  });

  describe('payment.cancelled and payment.cancel_failed', () => {
    const cancelled: NormalizedPaymentEvent = { ...base, type: 'payment.cancelled' };

    it('confirms the pending cancel with the same reference', async () => {
      h.findByChargePaymentId.mockResolvedValue({ ...hold, status: 'cancelled' });
      h.confirmOperation.mockResolvedValue(true);
      expect(await applyPaymentEvent('adyen', cancelled, ctx)).toMatchObject({
        kind: 'record_changed',
      });
      expect(h.confirmOperation).toHaveBeenCalledWith(9, 'cancel', 'MOD1');
      expect(h.markAuthorisationEnded).not.toHaveBeenCalled();
    });

    it('ends an open hold the provider let expire, without a confirmation lookup', async () => {
      h.findByChargePaymentId.mockResolvedValue(hold);
      h.markAuthorisationEnded.mockResolvedValue(true);
      await applyPaymentEvent('adyen', { ...cancelled, expired: true }, ctx);
      expect(h.confirmOperation).not.toHaveBeenCalled();
      expect(h.markAuthorisationEnded).toHaveBeenCalledWith(9, 'Adyen authorisation expired', ctx);
    });

    it('ends an open hold cancelled outside EVtivity', async () => {
      h.findByChargePaymentId.mockResolvedValue(hold);
      h.markAuthorisationEnded.mockResolvedValue(true);
      await applyPaymentEvent('adyen', cancelled, ctx);
      expect(h.markAuthorisationEnded).toHaveBeenCalledWith(
        9,
        'Adyen cancelled the authorisation',
        ctx,
      );
    });

    it('ignores the cancellation of a top-up payment of the record', async () => {
      h.findByChargePaymentId.mockResolvedValue({ ...captured, providerPaymentId: 'OTHER' });
      expect(await applyPaymentEvent('adyen', cancelled, ctx)).toBeNull();
      expect(h.markAuthorisationEnded).not.toHaveBeenCalled();
    });

    it('clears a failed pending cancel and logs it at error', async () => {
      h.confirmOperation.mockResolvedValue(true);
      const notice = await applyPaymentEvent(
        'adyen',
        { ...base, type: 'payment.cancel_failed', reason: 'Already captured' },
        ctx,
      );
      expect(h.confirmOperation).toHaveBeenCalledWith(9, 'cancel', 'MOD1');
      expect(notice).toMatchObject({ kind: 'record_changed' });
      expect(logger.error).toHaveBeenCalledWith(
        { paymentRecordId: 9, operationRef: 'MOD1', reason: 'Already captured' },
        'Cancel of the hold failed at the provider; the authorisation stays until it expires',
      );
    });

    it('ignores a cancel failure without a matching pending cancel', async () => {
      expect(
        await applyPaymentEvent(
          'adyen',
          { ...base, type: 'payment.cancel_failed', reason: null },
          ctx,
        ),
      ).toBeNull();
    });
  });

  describe('payment.refund_failed and refunds a record cannot take', () => {
    const failed: NormalizedPaymentEvent = {
      ...base,
      type: 'payment.refund_failed',
      refundId: 'MOD1',
      amountCents: 700,
      reason: 'Refund rejected',
    };

    it('lists the failed refund and tells of it once', async () => {
      expect(await applyPaymentEvent('adyen', failed, ctx)).toMatchObject([
        { kind: 'refund_failed', amountCents: 700, reason: 'Refund rejected' },
      ]);
      expect(saved).toMatchObject({
        refundedAmountCents: 0,
        providerRefunds: [{ refundId: 'MOD1', state: 'failed' }],
      });
      // An older event of the same refund changes nothing.
      h.findByPaymentId.mockResolvedValue(saved);
      const late = refunded({ paymentId: base.paymentId, refundId: 'MOD1', amountCents: 700 });
      expect(await applyPaymentEvent('adyen', late, ctx)).toBeNull();
    });

    it('logs an error for a refund of a payment that was not captured', async () => {
      const record = (await h.findByPaymentId()) as object;
      h.findByPaymentId.mockResolvedValue({ ...record, status: 'failed' });
      expect(
        await applyPaymentEvent('adyen', refunded({ paymentId: base.paymentId }), ctx),
      ).toBeNull();
      expect(saved).toMatchObject({ status: 'failed', refundedAmountCents: 0 });
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ refundId: 'MOD1', status: 'failed' }),
        'Refund confirmed by the provider for a record that cannot take it; check the payment',
      );
    });
  });

  describe('payment.authorized (orphan guest authorisations, O4)', () => {
    const authorised = (merchantReference: string): NormalizedPaymentEvent => ({
      eventId: 'evt_auth',
      type: 'payment.authorized',
      paymentId: 'PSPAUTH',
      amountCents: 5000,
      merchantReference,
      occurredAt: at,
    });

    beforeEach(() => {
      h.findByChargePaymentId.mockResolvedValue(null);
    });

    it('ignores an authorisation of a recorded payment', async () => {
      h.findByChargePaymentId.mockResolvedValue(hold);
      expect(await applyPaymentEvent('adyen', authorised('guest_tok'), ctx)).toBeNull();
      expect(h.attachGuestAuthorisation).not.toHaveBeenCalled();
    });

    it('attaches the authorisation to a waiting guest session', async () => {
      h.attachGuestAuthorisation.mockResolvedValue('attached');
      await applyPaymentEvent('adyen', authorised('guest_tok'), ctx);
      expect(h.attachGuestAuthorisation).toHaveBeenCalledWith({
        provider: 'adyen',
        sessionToken: 'tok',
        paymentId: 'PSPAUTH',
      });
      expect(cancelHold).not.toHaveBeenCalled();
    });

    it.each(['already_attached', 'missing'])('leaves a %s session alone', async (outcome) => {
      h.attachGuestAuthorisation.mockResolvedValue(outcome);
      await applyPaymentEvent('adyen', authorised('guest_tok'), ctx);
      expect(cancelHold).not.toHaveBeenCalled();
    });

    it('cancels an orphan authorisation with the cancel key of its payment', async () => {
      h.attachGuestAuthorisation.mockResolvedValue('orphan');
      await applyPaymentEvent('adyen', authorised('guest_tok'), ctx);
      expect(getPaymentProvider).toHaveBeenCalledWith('adyen');
      expect(cancelHold).toHaveBeenCalledWith({
        paymentId: 'PSPAUTH',
        merchantReference: 'guest_tok',
        idempotencyKey: 'cancel_PSPAUTH',
      });
    });

    it('fails open when the orphan cancel fails', async () => {
      h.attachGuestAuthorisation.mockResolvedValue('orphan');
      cancelHold.mockRejectedValue(new Error('Adyen down'));
      await expect(applyPaymentEvent('adyen', authorised('guest_tok'), ctx)).resolves.toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ sessionToken: 'tok', paymentId: 'PSPAUTH' }),
        'Failed to cancel an orphan guest authorisation; it expires by itself',
      );
    });

    describe('a charge whose answer was lost, named by its key', () => {
      const topUp = (triedAt: string) => ({
        id: 9,
        provider: 'adyen',
        capturedAmountCents: 5000,
        openCall: {
          operation: 'top_up',
          key: 'topup_PSP1',
          triedAt,
          requestedAt: triedAt,
          request: {
            capturedCents: 5000,
            finalCostCents: 7000,
            askedBy: 'settlement',
            actorUserId: null,
          },
        },
      });

      it.each([
        ['tells the driver', '2026-10-01T00:00:00.000Z', 'session_paid'],
        ['leaves it to the process that is asking', new Date().toISOString(), 'record_changed'],
      ])('records an open top-up and %s', async (_name, triedAt, kind) => {
        h.findByOpenCallKey.mockResolvedValue(topUp(triedAt));
        h.markTopUpCharged.mockResolvedValue({ id: 9, capturedAmountCents: 7000 });
        const notice = await applyPaymentEvent('adyen', authorised('topup_PSP1'), ctx);
        expect(h.findByOpenCallKey).toHaveBeenCalledWith('adyen', 'topup_PSP1');
        expect(h.markTopUpCharged).toHaveBeenCalledWith(
          9,
          expect.objectContaining({ key: 'topup_PSP1', capturedCents: 7000 }),
          ctx,
        );
        expect(notice).toMatchObject({ kind });
      });

      it('records a refused open top-up, so the daily retry goes on', async () => {
        h.findByPaymentId.mockResolvedValue(null);
        h.findByOpenCallKey.mockResolvedValue(topUp('2026-10-01T00:00:00.000Z'));
        h.markTopUpDeclined.mockResolvedValue({ id: 9 });
        const event = {
          ...base,
          type: 'payment.failed' as const,
          reason: 'Refused',
          merchantReference: 'topup_PSP1',
        };
        expect(await applyPaymentEvent('adyen', event, ctx)).toMatchObject({
          kind: 'record_changed',
        });
        expect(h.markTopUpDeclined).toHaveBeenCalledWith(
          9,
          'topup_PSP1',
          'Top-up declined: Refused; shortfall 2000c',
        );
      });

      it.each([
        ['pending', 1, 0],
        ['failed', 0, 1],
      ])('records a fee that is %s', async (status, pending, corrected) => {
        h.findChargeByKey.mockResolvedValue({ id: 12, status });
        h.markChargeCaptured.mockResolvedValue(true);
        h.correctFailedPayment.mockResolvedValue({ id: 12 });
        const notice = await applyPaymentEvent('adyen', authorised('no-show-fee-r1'), ctx);
        expect(h.markChargeCaptured).toHaveBeenCalledTimes(pending);
        expect(h.correctFailedPayment).toHaveBeenCalledTimes(corrected);
        expect(notice).toMatchObject({ kind: 'record_changed' });
      });
    });

    it.each(['sess_s1', 'method_setup_d1_a1', 'topup_42'])(
      'leaves a %s authorisation to the request that made it',
      async (reference) => {
        await applyPaymentEvent('adyen', authorised(reference), ctx);
        expect(h.attachGuestAuthorisation).not.toHaveBeenCalled();
        expect(cancelHold).not.toHaveBeenCalled();
      },
    );
  });

  it('returns a dispute notice for a recorded payment', async () => {
    const notice = await applyPaymentEvent(
      'adyen',
      {
        eventId: 'evt_d',
        type: 'payment.disputed',
        paymentId: 'PSP1',
        disputeId: 'CB1',
        reason: 'fraud',
        occurredAt: at,
      },
      ctx,
    );
    expect(notice).toEqual({
      kind: 'disputed',
      record: captured,
      disputeId: 'CB1',
      reason: 'fraud',
    });
  });
});
