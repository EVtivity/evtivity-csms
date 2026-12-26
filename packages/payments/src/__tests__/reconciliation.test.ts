// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => {
  const inserts: Array<{ table: unknown; values: Record<string, unknown> }> = [];
  return {
    inserts,
    unsettled: vi.fn(),
    db: {
      insert: vi.fn((table: unknown) => ({
        values: (values: Record<string, unknown>) => {
          inserts.push({ table, values });
          return Promise.resolve();
        },
      })),
    },
    recordsWithPayments: vi.fn(),
    recordsAwaitingConfirmation: vi.fn(),
    recordsRefundedSince: vi.fn(),
    readRefunds: vi.fn(),
    staleRebillCharges: vi.fn(),
    resumeStaleAdjustments: vi.fn(),
  };
});

vi.mock('@evtivity/database', () => ({
  db: m.db,
  paymentReconciliationRuns: { __table: 'payment_reconciliation_runs' },
}));

vi.mock('../session-settler.js', () => ({ findEndedSessions: m.unsettled }));

vi.mock('../session-payments.js', () => ({
  resumeStaleAdjustments: m.resumeStaleAdjustments,
}));

vi.mock('../refunds.js', () => ({ readRefunds: m.readRefunds }));

vi.mock('../payment-records.js', () => ({
  recordsWithPayments: m.recordsWithPayments,
  recordsAwaitingConfirmation: m.recordsAwaitingConfirmation,
  recordsRefundedSince: m.recordsRefundedSince,
  staleRebillCharges: m.staleRebillCharges,
  REBILL_RESUME_MAX_HOURS: 23,
  rebillRequestedAt: (record: { metadata: { rebill?: { requestedAt?: string } } | null }) =>
    record.metadata?.rebill?.requestedAt != null
      ? new Date(record.metadata.rebill.requestedAt)
      : null,
}));

import { reconcilePayments, runPaymentReconciliation } from '../reconciliation.js';
import { PaymentProviderNotConfiguredError } from '../errors.js';
import type { PaymentContext } from '../context.js';
import type { PaymentProviderRegistry } from '../registry.js';
import type { PaymentStatus, ProviderPaymentState } from '../types.js';

function fakeProvider(id: string, stateLookup = true) {
  return {
    id,
    capabilities: { stateLookup },
    getPaymentState: vi.fn<(paymentId: string) => Promise<ProviderPaymentState>>(),
  };
}

const stripe = fakeProvider('stripe');
const simulated = fakeProvider('simulated', false);
const registry = { getPaymentProvider: vi.fn() };
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const ctx: PaymentContext = {
  registry: registry as unknown as PaymentProviderRegistry,
  logger,
};

function state(
  providerStatus: string,
  acceptable: PaymentStatus[] | null,
  capturedCents: number | null = null,
): ProviderPaymentState {
  return {
    providerStatus,
    acceptableLocalStatuses: acceptable == null ? null : new Set(acceptable),
    capturedCents,
  };
}

function rec(id: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    status: 'captured',
    provider: 'stripe',
    providerPaymentId: `pi_${String(id)}`,
    providerCustomerId: 'cus_1',
    capturedAmountCents: 1000,
    refundedAmountCents: 0,
    preAuthAmountCents: null,
    metadata: null,
    ...overrides,
  };
}

beforeEach(() => {
  m.unsettled.mockResolvedValue([]);
  m.inserts.length = 0;
  m.recordsWithPayments.mockResolvedValue([]);
  m.recordsAwaitingConfirmation.mockResolvedValue([]);
  m.recordsRefundedSince.mockResolvedValue([]);
  m.staleRebillCharges.mockResolvedValue([]);
  m.resumeStaleAdjustments.mockResolvedValue({ resumed: 0, skipped: [] });
  registry.getPaymentProvider.mockImplementation((id: string) =>
    Promise.resolve(id === 'stripe' ? stripe : simulated),
  );
  stripe.getPaymentState.mockResolvedValue(state('succeeded', ['captured'], 1000));
});

describe('reconcilePayments', () => {
  it('returns an empty result when no records have payments', async () => {
    const result = await reconcilePayments(ctx);

    expect(result).toEqual({ checked: 0, matched: 0, discrepancies: [], errors: [] });
    expect(m.recordsWithPayments).toHaveBeenCalledTimes(1);
    expect(m.recordsWithPayments).toHaveBeenCalledWith(expect.any(Date), 0, 200);
    expect(registry.getPaymentProvider).not.toHaveBeenCalled();
  });

  it('reads records of the lookback window', async () => {
    const before = Date.now();
    await reconcilePayments(ctx, 24);

    const since = m.recordsWithPayments.mock.calls[0]?.[0] as Date;
    expect(since.getTime()).toBeGreaterThanOrEqual(before - 24 * 3600_000);
    expect(since.getTime()).toBeLessThanOrEqual(Date.now() - 24 * 3600_000);
  });

  it('matches a record whose status and amount agree', async () => {
    m.recordsWithPayments.mockResolvedValueOnce([rec(1)]);

    const result = await reconcilePayments(ctx);

    expect(stripe.getPaymentState).toHaveBeenCalledWith('pi_1');
    expect(result).toEqual({ checked: 1, matched: 1, discrepancies: [], errors: [] });
  });

  it('reports a status the provider state does not accept', async () => {
    m.recordsWithPayments.mockResolvedValueOnce([rec(2, { status: 'pre_authorized' })]);
    stripe.getPaymentState.mockResolvedValue(
      state('succeeded', ['captured', 'partially_refunded', 'refunded'], 1000),
    );

    const result = await reconcilePayments(ctx);

    expect(result.matched).toBe(0);
    expect(result.discrepancies).toEqual([
      {
        paymentRecordId: 2,
        provider: 'stripe',
        providerPaymentId: 'pi_2',
        field: 'status',
        localValue: 'pre_authorized',
        providerValue: 'succeeded (acceptable local: captured|partially_refunded|refunded)',
      },
    ]);
  });

  it('skips the status check for a provider status without a mapping', async () => {
    m.recordsWithPayments.mockResolvedValueOnce([rec(3, { status: 'pending' })]);
    stripe.getPaymentState.mockResolvedValue(state('unknown_status', null, null));

    const result = await reconcilePayments(ctx);

    expect(result).toMatchObject({ checked: 1, matched: 1, discrepancies: [] });
  });

  it.each(['captured', 'partially_refunded', 'refunded'] as const)(
    'reports a captured amount difference on a %s record',
    async (status) => {
      m.recordsWithPayments.mockResolvedValueOnce([rec(4, { status, capturedAmountCents: 500 })]);
      stripe.getPaymentState.mockResolvedValue(state('succeeded', [status], 800));

      const result = await reconcilePayments(ctx);

      expect(result.discrepancies).toEqual([
        {
          paymentRecordId: 4,
          provider: 'stripe',
          providerPaymentId: 'pi_4',
          field: 'capturedAmountCents',
          localValue: '500',
          providerValue: '800',
        },
      ]);
      expect(result.matched).toBe(0);
    },
  );

  it('does not compare amounts of a record that is not captured', async () => {
    m.recordsWithPayments.mockResolvedValueOnce([
      rec(5, { status: 'pre_authorized', capturedAmountCents: 500 }),
    ]);
    stripe.getPaymentState.mockResolvedValue(state('requires_capture', ['pre_authorized'], 0));

    const result = await reconcilePayments(ctx);

    expect(result).toMatchObject({ checked: 1, matched: 1, discrepancies: [] });
  });

  it('does not compare amounts when either side is unknown', async () => {
    m.recordsWithPayments.mockResolvedValueOnce([
      rec(6, { capturedAmountCents: null }),
      rec(7, { capturedAmountCents: 500 }),
    ]);
    stripe.getPaymentState
      .mockResolvedValueOnce(state('succeeded', ['captured'], 800))
      .mockResolvedValueOnce(state('succeeded', ['captured'], null));

    const result = await reconcilePayments(ctx);

    expect(result).toMatchObject({ checked: 2, matched: 2, discrepancies: [] });
  });

  it('records a failed lookup as an error, not a discrepancy', async () => {
    m.recordsWithPayments.mockResolvedValueOnce([rec(8), rec(9)]);
    stripe.getPaymentState
      .mockRejectedValueOnce(new Error('rate limited'))
      .mockResolvedValueOnce(state('succeeded', ['captured'], 1000));

    const result = await reconcilePayments(ctx);

    expect(result).toEqual({
      checked: 2,
      matched: 1,
      discrepancies: [],
      errors: ['Failed to retrieve pi_8: rate limited'],
    });
    expect(logger.warn).toHaveBeenCalledWith(
      { paymentId: 'pi_8', error: 'rate limited' },
      'Failed to read the payment during reconciliation',
    );
  });

  it('uses a fallback message for a non-Error lookup failure', async () => {
    m.recordsWithPayments.mockResolvedValueOnce([rec(10)]);
    stripe.getPaymentState.mockRejectedValueOnce('weird');

    const result = await reconcilePayments(ctx);

    expect(result.errors).toEqual(['Failed to retrieve pi_10: Unknown error']);
  });

  it('adds one error for a provider that is not configured and skips its records', async () => {
    registry.getPaymentProvider.mockRejectedValue(new PaymentProviderNotConfiguredError('stripe'));
    m.recordsWithPayments.mockResolvedValueOnce([rec(11), rec(12), rec(13)]);

    const result = await reconcilePayments(ctx);

    expect(registry.getPaymentProvider).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      checked: 0,
      matched: 0,
      discrepancies: [],
      errors: ['Payment provider stripe not configured'],
    });
    expect(logger.warn).toHaveBeenCalledWith(
      { provider: 'stripe' },
      'Payment reconciliation skipped: provider not configured',
    );
  });

  it('rethrows an unexpected provider lookup error', async () => {
    registry.getPaymentProvider.mockRejectedValue(new Error('settings unreadable'));
    m.recordsWithPayments.mockResolvedValueOnce([rec(14)]);

    await expect(reconcilePayments(ctx)).rejects.toThrow('settings unreadable');
  });

  it('skips records of providers without a status lookup', async () => {
    m.recordsWithPayments.mockResolvedValueOnce([
      rec(15, { provider: 'simulated', providerPaymentId: 'pi_sim_15' }),
      rec(16),
    ]);

    const result = await reconcilePayments(ctx);

    expect(registry.getPaymentProvider).toHaveBeenCalledWith('simulated');
    expect(stripe.getPaymentState).toHaveBeenCalledTimes(1);
    expect(stripe.getPaymentState).toHaveBeenCalledWith('pi_16');
    expect(result).toMatchObject({ checked: 1, matched: 1 });
  });

  it('skips a provider that declares a state lookup but has no getPaymentState', async () => {
    registry.getPaymentProvider.mockResolvedValue({
      id: 'stripe',
      capabilities: { stateLookup: true },
    });
    m.recordsWithPayments.mockResolvedValueOnce([rec(17)]);

    const result = await reconcilePayments(ctx);

    expect(result).toMatchObject({ checked: 0, matched: 0 });
  });

  it('records a record without a provider as an error', async () => {
    m.recordsWithPayments.mockResolvedValueOnce([rec(18, { provider: null })]);

    const result = await reconcilePayments(ctx);

    expect(registry.getPaymentProvider).not.toHaveBeenCalled();
    expect(result).toEqual({
      checked: 1,
      matched: 0,
      discrepancies: [],
      errors: ['Failed to retrieve pi_18: Payment record has no provider'],
    });
  });

  describe('per charge (hold plus top-ups, F14)', () => {
    // Hold pi_20 of 2000 captured 2000, top-up pi_top of 600: captured 2600.
    const withTopUp = (overrides: Record<string, unknown> = {}): Record<string, unknown> =>
      rec(20, {
        capturedAmountCents: 2600,
        preAuthAmountCents: 2000,
        metadata: { topUps: [{ paymentId: 'pi_top', amountCents: 600, refundedCents: 0 }] },
        ...overrides,
      });

    it('matches a hold plus top-up record whose charges agree', async () => {
      m.recordsWithPayments.mockResolvedValueOnce([withTopUp()]);
      stripe.getPaymentState
        .mockResolvedValueOnce(state('succeeded', ['captured'], 2000))
        .mockResolvedValueOnce(state('succeeded', ['captured'], 600));

      const result = await reconcilePayments(ctx);

      expect(stripe.getPaymentState.mock.calls).toEqual([['pi_20'], ['pi_top']]);
      expect(result).toEqual({ checked: 1, matched: 1, discrepancies: [], errors: [] });
    });

    it('reports a top-up whose captured amount differs, with the top-up id', async () => {
      m.recordsWithPayments.mockResolvedValueOnce([withTopUp()]);
      stripe.getPaymentState
        .mockResolvedValueOnce(state('succeeded', ['captured'], 2000))
        .mockResolvedValueOnce(state('succeeded', ['captured'], 500));

      const result = await reconcilePayments(ctx);

      expect(result.matched).toBe(0);
      expect(result.discrepancies).toEqual([
        {
          paymentRecordId: 20,
          provider: 'stripe',
          providerPaymentId: 'pi_top',
          field: 'capturedAmountCents',
          localValue: '600',
          providerValue: '500',
        },
      ]);
    });

    it('checks the record status against the hold only', async () => {
      m.recordsWithPayments.mockResolvedValueOnce([withTopUp({ status: 'partially_refunded' })]);
      stripe.getPaymentState
        .mockResolvedValueOnce(state('succeeded', ['partially_refunded'], 2000))
        .mockResolvedValueOnce(state('succeeded', ['captured'], 600));

      const result = await reconcilePayments(ctx);

      expect(result).toMatchObject({ checked: 1, matched: 1, discrepancies: [] });
    });

    it('records a failed top-up lookup as an error with the top-up id', async () => {
      m.recordsWithPayments.mockResolvedValueOnce([withTopUp()]);
      stripe.getPaymentState
        .mockResolvedValueOnce(state('succeeded', ['captured'], 2000))
        .mockRejectedValueOnce(new Error('rate limited'));

      const result = await reconcilePayments(ctx);

      expect(result).toEqual({
        checked: 1,
        matched: 0,
        discrepancies: [],
        errors: ['Failed to retrieve pi_top: rate limited'],
      });
    });
  });

  it('pages through full batches after the last id and stops on a short batch', async () => {
    const full = Array.from({ length: 200 }, (_, i) => rec(i + 1));
    m.recordsWithPayments.mockResolvedValueOnce(full).mockResolvedValueOnce([rec(201)]);

    const result = await reconcilePayments(ctx);

    expect(m.recordsWithPayments).toHaveBeenCalledTimes(2);
    expect(m.recordsWithPayments.mock.calls[1]?.[1]).toBe(200);
    expect(result).toMatchObject({ checked: 201, matched: 201 });
    expect(registry.getPaymentProvider).toHaveBeenCalledTimes(1);
  });

  it('stops on an empty batch after a full one', async () => {
    const full = Array.from({ length: 200 }, (_, i) => rec(i + 1));
    m.recordsWithPayments.mockResolvedValueOnce(full).mockResolvedValueOnce([]);

    const result = await reconcilePayments(ctx);

    expect(m.recordsWithPayments).toHaveBeenCalledTimes(2);
    expect(result.checked).toBe(200);
    expect(logger.info).toHaveBeenCalledWith(
      { checked: 200, matched: 200, discrepancies: 0, errors: 0 },
      'Payment reconciliation completed',
    );
  });
});

describe('reconcilePayments: refunds of the last weeks', () => {
  const refund = (refundId: string, state = 'succeeded') => ({
    refundId,
    paymentId: 'pi_1',
    amountCents: 400,
    state,
  });

  it('reads them again, and leaves one the bank returned to the settlement job', async () => {
    m.recordsRefundedSince.mockResolvedValue([
      rec(1, { providerRefunds: [refund('re_1'), refund('re_2')] }),
      rec(2, { providerRefunds: [refund('re_3')] }),
    ]);
    m.readRefunds.mockResolvedValueOnce({
      changes: [{ from: 'succeeded', entry: refund('re_1', 'failed') }],
    });
    m.readRefunds.mockRejectedValueOnce(new Error('timeout'));
    const result = await reconcilePayments(ctx);
    expect(m.recordsRefundedSince.mock.calls[0]?.[0]).toBe('stripe');
    expect(m.readRefunds).toHaveBeenNthCalledWith(1, 1, ['pi_1'], stripe, ctx);
    expect(result.discrepancies).toEqual([]);
    expect(result.errors).toEqual(['Failed to read the refunds of payment 2: timeout']);
  });

  it('reads nothing without the provider', async () => {
    m.recordsRefundedSince.mockResolvedValue([rec(1, { providerRefunds: [refund('re_1')] })]);
    registry.getPaymentProvider.mockRejectedValue(new PaymentProviderNotConfiguredError('stripe'));
    m.readRefunds.mockClear();
    await reconcilePayments(ctx);
    expect(m.readRefunds).not.toHaveBeenCalled();
  });
});

describe('reconcilePayments: pending confirmations (async providers)', () => {
  const hours = (h: number): Date => new Date(Date.now() - h * 3600_000);

  it('asks for operations and refunds older than 24 hours', async () => {
    await reconcilePayments(ctx);
    expect(m.recordsAwaitingConfirmation).toHaveBeenCalledWith(
      expect.any(Date),
      expect.any(Date),
      500,
    );
    const [olderThan, since] = m.recordsAwaitingConfirmation.mock.calls[0] as [Date, Date];
    expect(Date.now() - olderThan.getTime()).toBeGreaterThanOrEqual(24 * 3600_000 - 1000);
    expect(Date.now() - since.getTime()).toBeGreaterThanOrEqual(90 * 86_400_000 - 1000);
  });

  it('reports an unconfirmed capture and an unconfirmed refund as pending_confirmation', async () => {
    m.recordsAwaitingConfirmation.mockResolvedValueOnce([
      rec(7, {
        provider: 'adyen',
        providerPaymentId: 'PSP7',
        pendingOperation: 'capture',
        pendingOperationRef: 'CAP7',
        pendingOperationAt: hours(30),
        providerRefunds: [
          {
            refundId: 'RF7',
            paymentId: 'TOP7',
            amountCents: 300,
            state: 'pending',
            requestedAt: hours(26).toISOString(),
          },
          {
            refundId: 'RF8',
            paymentId: 'PSP7',
            amountCents: 100,
            state: 'pending',
            requestedAt: hours(1).toISOString(),
          },
          {
            refundId: 'RF9',
            paymentId: 'PSP7',
            amountCents: 100,
            state: 'succeeded',
            requestedAt: hours(48).toISOString(),
          },
        ],
      }),
    ]);
    const result = await reconcilePayments(ctx);
    expect(result.discrepancies).toEqual([
      expect.objectContaining({
        paymentRecordId: 7,
        provider: 'adyen',
        providerPaymentId: 'PSP7',
        field: 'pendingOperation',
        localValue: expect.stringMatching(/^capture CAP7 requested /) as unknown,
        providerValue: 'not confirmed by webhook',
        kind: 'pending_confirmation',
      }),
      expect.objectContaining({
        paymentRecordId: 7,
        providerPaymentId: 'TOP7',
        field: 'providerRefunds',
        localValue: expect.stringMatching(/^refund RF7 of 300 requested /) as unknown,
        kind: 'pending_confirmation',
      }),
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ paymentRecordId: 7, field: 'pendingOperation' }),
      'Payment operation not confirmed by the provider for 24 hours; check its webhook log',
    );
  });

  it('leaves a mismatch discrepancy without a kind (stored runs keep their shape)', async () => {
    m.recordsWithPayments.mockResolvedValueOnce([rec(1, { status: 'pre_authorized' })]);
    const result = await reconcilePayments(ctx);
    expect(result.discrepancies[0]).not.toHaveProperty('kind');
  });
});

describe('reconcilePayments: re-bill charges without an answer', () => {
  it('reports each pending re-bill charge older than the key retention, warn per record', async () => {
    const requestedAt = new Date(Date.now() - 30 * 3_600_000).toISOString();
    m.staleRebillCharges.mockResolvedValueOnce([
      rec(5, {
        status: 'pending',
        providerPaymentId: null,
        sessionId: 'ses_1',
        metadata: { rebill: { requestedAt } },
      }),
    ]);
    const result = await reconcilePayments(ctx);
    expect(m.staleRebillCharges).toHaveBeenCalledWith(500);
    expect(result.discrepancies).toEqual([
      {
        paymentRecordId: 5,
        provider: 'stripe',
        providerPaymentId: '',
        field: 'status',
        localValue: `pending re-bill of session ses_1 requested ${requestedAt}`,
        providerValue: 'unknown: check the provider for a payment with the key rebill_ses_1',
        kind: 'rebill_pending',
      },
    ]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ paymentRecordId: 5, sessionId: 'ses_1' }),
      'Session re-bill charge without an answer for 23 hours; check the provider',
    );
  });
});

describe('reconcilePayments: stale adjustment claims', () => {
  it('re-drives stale claims and reports the ones it could not', async () => {
    m.resumeStaleAdjustments.mockResolvedValue({
      resumed: 1,
      skipped: [{ paymentRecordId: 7, reason: 'no session final cost to adjust the hold to' }],
    });
    const result = await reconcilePayments(ctx);
    expect(m.resumeStaleAdjustments).toHaveBeenCalledWith(ctx);
    expect(result.errors).toEqual([
      'Stale adjustment of payment record 7 not resumed: no session final cost to adjust the hold to',
    ]);
  });

  it('keeps going when the stale claim lookup fails', async () => {
    m.resumeStaleAdjustments.mockRejectedValue(new Error('db down'));
    const result = await reconcilePayments(ctx);
    expect(result.errors).toEqual(['Stale adjustment lookup failed: db down']);
    expect(m.recordsAwaitingConfirmation).toHaveBeenCalled();
  });
});

describe('runPaymentReconciliation', () => {
  it('stores a clean run with errors as null', async () => {
    m.recordsWithPayments.mockResolvedValueOnce([rec(1)]);

    const result = await runPaymentReconciliation(ctx);

    expect(result).toMatchObject({ checked: 1, matched: 1 });
    expect(m.inserts).toEqual([
      {
        table: { __table: 'payment_reconciliation_runs' },
        values: {
          checkedCount: 1,
          matchedCount: 1,
          discrepancyCount: 0,
          errorCount: 0,
          discrepancies: [],
          errors: null,
        },
      },
    ]);
  });

  it('stores discrepancies and errors', async () => {
    m.recordsWithPayments.mockResolvedValueOnce([rec(1, { status: 'pre_authorized' }), rec(2)]);
    stripe.getPaymentState
      .mockResolvedValueOnce(state('succeeded', ['captured'], 1000))
      .mockRejectedValueOnce(new Error('timeout'));

    await runPaymentReconciliation(ctx);

    expect(m.inserts[0]?.values).toMatchObject({
      checkedCount: 2,
      matchedCount: 0,
      discrepancyCount: 1,
      errorCount: 1,
      discrepancies: [expect.objectContaining({ paymentRecordId: 1, field: 'status' })],
      errors: ['Failed to retrieve pi_2: timeout'],
    });
  });
});

describe('reconcilePayments: ended sessions nobody collected', () => {
  beforeEach(() => {
    m.unsettled.mockResolvedValue([]);
    m.recordsWithPayments.mockResolvedValue([]);
    m.recordsAwaitingConfirmation.mockResolvedValue([]);
    m.staleRebillCharges.mockResolvedValue([]);
    m.resumeStaleAdjustments.mockResolvedValue({ resumed: 0, skipped: [] });
  });

  it('reports each with its session and cost', async () => {
    m.unsettled.mockResolvedValue([
      {
        settler: 'nobody',
        sessionId: 's1',
        paymentRecordId: 4,
        provider: 'stripe',
        providerPaymentId: 'pi_4',
        finalCostCents: 900,
      },
      {
        settler: 'waiting',
        sessionId: 's2',
        paymentRecordId: null,
        provider: null,
        providerPaymentId: null,
        finalCostCents: null,
      },
    ]);
    const { discrepancies } = await reconcilePayments(ctx);
    expect(discrepancies).toEqual([
      expect.objectContaining({
        kind: 'unsettled_session',
        paymentRecordId: 4,
        providerPaymentId: 'pi_4',
        localValue: 'session s1, final cost 900',
      }),
      expect.objectContaining({
        kind: 'unsettled_session',
        provider: 'prepaid',
        localValue: 'session s2, final cost not known',
      }),
    ]);
  });

  it('asks a provider for ten payments at a time', async () => {
    let running = 0;
    let most = 0;
    const provider = fakeProvider('stripe');
    provider.getPaymentState.mockImplementation(async () => {
      running++;
      most = Math.max(most, running);
      await Promise.resolve();
      running--;
      return { providerStatus: 'x', acceptableLocalStatuses: null, capturedCents: null };
    });
    registry.getPaymentProvider.mockResolvedValue(provider);
    m.recordsWithPayments.mockResolvedValueOnce(Array.from({ length: 25 }, (_, i) => rec(i + 1)));
    expect((await reconcilePayments(ctx)).checked).toBe(25);
    expect(most).toBe(10);
  });
});
