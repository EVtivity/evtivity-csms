// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

interface Call {
  kind: 'insert' | 'update' | 'select';
  fields?: unknown;
  table?: unknown;
  values?: Record<string, unknown>;
  set?: Record<string, unknown>;
  where?: unknown;
  conflict?: unknown;
  returning?: unknown;
  lock?: string;
  join?: unknown[];
  orderBy?: unknown;
  limit?: number;
}

const h = vi.hoisted(() => {
  const calls: Call[] = [];
  const results: unknown[][] = [];

  function builder(kind: Call['kind'], table?: unknown): Record<string, unknown> {
    const call: Call = { kind, table };
    calls.push(call);
    const b: Record<string, unknown> = {
      from: (t: unknown) => {
        call.table = t;
        return b;
      },
      values: (v: Record<string, unknown>) => {
        call.values = v;
        return b;
      },
      set: (v: Record<string, unknown>) => {
        call.set = v;
        return b;
      },
      where: (w: unknown) => {
        call.where = w;
        return b;
      },
      onConflictDoNothing: (o: unknown) => {
        call.conflict = o;
        return b;
      },
      returning: (r?: unknown) => {
        call.returning = r ?? 'all';
        return b;
      },
      innerJoin: (...j: unknown[]) => {
        call.join = j;
        return b;
      },
      for: (mode: string) => {
        call.lock = mode;
        return b;
      },
      orderBy: (o: unknown) => {
        call.orderBy = o;
        return b;
      },
      limit: (n: number) => {
        call.limit = n;
        return b;
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(results.shift() ?? []).then(resolve, reject),
    };
    return b;
  }

  const db = {
    insert: (table: unknown) => builder('insert', table),
    update: (table: unknown) => builder('update', table),
    select: (fields?: unknown) => {
      const b = builder('select');
      const call = calls[calls.length - 1];
      if (call != null) call.fields = fields;
      return b;
    },
  };
  const transaction = vi.fn((fn: (tx: typeof db) => Promise<unknown>) => fn(db));
  return {
    calls,
    results,
    db,
    builder,
    transaction,
    writeAudit: vi.fn(),
    getCompanyCurrency: vi.fn(),
  };
});

vi.mock('@evtivity/database', () => ({
  db: { ...h.db, transaction: h.transaction },
  chargingSessions: {
    id: 'cs.id',
    driverId: 'cs.driver_id',
    tokenId: 'cs.token_id',
    finalCostCents: 'cs.final_cost_cents',
    currency: 'cs.currency',
    status: 'cs.status',
    stoppedReason: 'cs.stopped_reason',
    rebillStatus: 'cs.rebill_status',
  },
  SESSION_END_FAILED_REASON: 'EndRequestFailed',
  drivers: { id: 'd.id', isActive: 'd.is_active', erasedAt: 'd.erased_at' },
  driverTokens: {
    id: 't.id',
    driverId: 't.driver_id',
    prepaidBalanceCents: 't.prepaid_balance_cents',
  },
  tokenAuditLog: { name: 'token_audit_log' },
  paymentAuditLog: { name: 'payment_audit_log' },
  writeAudit: h.writeAudit,
  getCompanyCurrency: h.getCompanyCurrency,
  paymentRecords: {
    id: 'pr.id',
    sessionId: 'pr.session_id',
    status: 'pr.status',
    refundedAmountCents: 'pr.refunded_amount_cents',
    metadata: 'pr.metadata',
    reservationId: 'pr.reservation_id',
    chargeType: 'pr.charge_type',
    provider: 'pr.provider',
    providerPaymentId: 'pr.provider_payment_id',
    createdAt: 'pr.created_at',
    pendingOperation: 'pr.pending_operation',
    pendingOperationRef: 'pr.pending_operation_ref',
    pendingOperationAt: 'pr.pending_operation_at',
    providerRefunds: 'pr.provider_refunds',
    openCall: 'pr.open_call',
    capturedAmountCents: 'pr.captured_amount_cents',
    operatorTold: 'pr.operator_told',
    invoiceId: 'pr.invoice_id',
  },
}));

vi.mock('drizzle-orm', () => ({
  and: (...args: unknown[]) => ({ op: 'and', args }),
  eq: (col: unknown, value: unknown) => ({ op: 'eq', col, value }),
  inArray: (col: unknown, values: unknown) => ({ op: 'inArray', col, values }),
  isNull: (col: unknown) => ({ op: 'isNull', col }),
  isNotNull: (col: unknown) => ({ op: 'isNotNull', col }),
  lte: (col: unknown, value: unknown) => ({ op: 'lte', col, value }),
  or: (...args: unknown[]) => ({ op: 'or', args }),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    op: 'sql',
    text: strings.join('?'),
    values,
  }),
}));

import {
  claimFeeRecordsForInvoice,
  releaseInvoiceFeeRecords,
  claimRebillRecord,
  isStaleRebillCharge,
  REBILL_RESUME_MAX_HOURS,
  rebillChargeRequest,
  clearPendingAdjustment,
  isRebillRecord,
  claimTold,
  confirmOperation,
  correctFailedPayment,
  markAdjustmentPending,
  reclaimStaleAdjustment,
  matchPendingAdjustment,
  setAdjustmentRef,
  failPendingCapture,
  markAuthorisationEnded,
  recordsAwaitingConfirmation,
  countRefunds,
  inPaymentTransaction,
  recordRefunds,
  recordTerminalCapture,
  recordsRefundedSince,
  findByChargePaymentId,
  findByPaymentId,
  findRecord,
  findReservationCharge,
  findSessionHold,
  findSessionRecord,
  lockRecord,
  lockSessionRecord,
  markCancelled,
  markCaptured,
  markChargeCaptured,
  markChargeFailed,
  markHoldFailed,
  markOpenPaymentFailed,
  markShortfallReason,
  markTopUpCharged,
  markTopUpDeclined,
  openPaymentCall,
  reopenFailedHold,
  recordFailedHold,
  recordGuestHold,
  HoldDriverInactiveError,
  recordHold,
  recordPendingCharge,
  reservationFeeRequest,
  recordsWithPayments,
  recordTerminalSettlement,
  terminalSettlementOutcome,
  settlePrepaidSession,
} from '../payment-records.js';

function last(): Call {
  const call = h.calls[h.calls.length - 1];
  if (call == null) throw new Error('no db call recorded');
  return call;
}

function guard(id: number, statuses: string[]): unknown {
  return {
    op: 'and',
    args: [
      { op: 'eq', col: 'pr.id', value: id },
      { op: 'inArray', col: 'pr.status', values: statuses },
    ],
  };
}

const LONG = 'x'.repeat(600);

const AUDIT = {
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  actor: { actor: 'operator' as const, actorUserId: 'u1' },
};
/** The context of a write inside an open transaction whose notes nobody reads here. */
const IN_TX = { ...AUDIT, notes: [] };

beforeEach(() => {
  h.calls.length = 0;
  h.results.length = 0;
});

describe('inserts', () => {
  const hold = {
    sessionId: 's1',
    driverId: 'd1',
    sitePaymentConfigId: 3,
    provider: 'stripe',
    paymentId: 'pi_1',
    customerId: 'cus_1',
    methodId: 'pm_1',
    source: 'web_portal' as const,
    currency: 'EUR',
    preAuthAmountCents: 5000,
  };

  it('recordHold refuses and inserts nothing for a driver deactivated or erased meanwhile (PP-L1)', async () => {
    h.results.push([]);
    await expect(recordHold(hold, AUDIT)).rejects.toBeInstanceOf(HoldDriverInactiveError);
    const lock = h.calls.find((c) => c.kind === 'select');
    expect(lock?.lock).toBe('key share');
    expect(h.calls.some((c) => c.kind === 'insert')).toBe(false);
  });

  it('recordHold inserts a pre_authorized record unique per session', async () => {
    h.results.push([{ id: 'd1' }]);
    h.results.push([{ id: 7 }]);
    expect(await recordHold(hold, AUDIT)).toBe(7);
    const call = last();
    expect(call.kind).toBe('insert');
    expect(call.values).toEqual({
      sessionId: 's1',
      driverId: 'd1',
      sitePaymentConfigId: 3,
      provider: 'stripe',
      providerPaymentId: 'pi_1',
      providerCustomerId: 'cus_1',
      providerPaymentMethodId: 'pm_1',
      paymentSource: 'web_portal',
      currency: 'EUR',
      preAuthAmountCents: 5000,
      status: 'pre_authorized',
      // Set when the session had ended already (274-payment-watch).
      metadata: expect.objectContaining({ op: 'sql' }) as unknown,
    });
    expect(call.conflict).toEqual({ target: 'pr.session_id' });
    expect(call.returning).toEqual({ id: 'pr.id' });
  });

  it('recordHold returns null on conflict', async () => {
    h.results.push([{ id: 'd1' }], []);
    expect(await recordHold(hold, AUDIT)).toBeNull();
  });

  it('recordFailedHold stores a failed record with the reason cut to 500 characters', async () => {
    h.results.push([{ id: 8 }]);
    const id = await recordFailedHold(
      {
        sessionId: 's1',
        driverId: null,
        sitePaymentConfigId: null,
        provider: 'stripe',
        customerId: null,
        methodId: null,
        source: 'guest',
        currency: 'USD',
        preAuthAmountCents: null,
        reason: LONG,
      },
      AUDIT,
    );
    expect(id).toBe(8);
    const call = last();
    expect(call.values?.['status']).toBe('failed');
    expect(call.values?.['failureReason']).toBe('x'.repeat(500));
    expect(call.values).not.toHaveProperty('providerPaymentId');
    expect(call.values).toMatchObject({
      provider: 'stripe',
      providerCustomerId: null,
    });
    expect(call.conflict).toEqual({ target: 'pr.session_id' });
  });

  it('recordFailedHold returns null on conflict', async () => {
    h.results.push([]);
    expect(
      await recordFailedHold(
        {
          sessionId: 's1',
          driverId: null,
          sitePaymentConfigId: null,
          provider: 'stripe',
          customerId: null,
          methodId: null,
          source: 'guest',
          currency: 'USD',
          preAuthAmountCents: null,
          reason: 'declined',
        },
        AUDIT,
      ),
    ).toBeNull();
  });

  it('recordGuestHold inserts a guest hold without a driver', async () => {
    h.results.push([{ id: 9 }]);
    expect(
      await recordGuestHold(
        {
          sessionId: 's2',
          sitePaymentConfigId: 1,
          provider: 'stripe',
          paymentId: 'pi_g',
          currency: 'USD',
          preAuthAmountCents: 2000,
        },
        AUDIT,
      ),
    ).toBe(9);
    const call = last();
    expect(call.values).toEqual({
      sessionId: 's2',
      driverId: null,
      sitePaymentConfigId: 1,
      provider: 'stripe',
      providerPaymentId: 'pi_g',
      paymentSource: 'guest',
      currency: 'USD',
      preAuthAmountCents: 2000,
      status: 'pre_authorized',
    });
    expect(call.conflict).toEqual({ target: 'pr.session_id' });

    h.results.push([]);
    expect(
      await recordGuestHold(
        {
          sessionId: 's2',
          sitePaymentConfigId: null,
          provider: 'stripe',
          paymentId: 'pi_g',
          currency: 'USD',
          preAuthAmountCents: null,
        },
        AUDIT,
      ),
    ).toBeNull();
  });

  it('recordPendingCharge is unique per reservation and fee type', async () => {
    const input = {
      chargeType: 'reservation_no_show' as const,
      reservationId: 'r1',
      driverId: 'd1',
      sitePaymentConfigId: null,
      provider: 'simulated',
      customerId: 'cus_sim_1',
      methodId: 'pm_sim_1',
      currency: 'USD',
      taxRate: 0.19,
      feeRequest: { grossCents: 595, platformFeePercent: 10, payoutAccountId: null },
    };
    h.results.push([{ id: 11 }]);
    expect(await recordPendingCharge(input, AUDIT)).toBe(11);
    const call = last();
    expect(call.values).toEqual({
      chargeType: 'reservation_no_show',
      reservationId: 'r1',
      driverId: 'd1',
      sitePaymentConfigId: null,
      provider: 'simulated',
      providerCustomerId: 'cus_sim_1',
      providerPaymentMethodId: 'pm_sim_1',
      paymentSource: 'operator',
      currency: 'USD',
      taxRate: '0.19',
      status: 'pending',
      // TC-RES-15: the stored request a resume sends again with the same key.
      metadata: { feeRequest: { grossCents: 595, platformFeePercent: 10, payoutAccountId: null } },
    });
    expect(call.conflict).toEqual({
      target: ['pr.reservation_id', 'pr.charge_type'],
      where: { op: 'sql', text: '? IS NOT NULL', values: ['pr.reservation_id'] },
    });

    h.results.push([]);
    expect(await recordPendingCharge(input, AUDIT)).toBeNull();
  });
});

describe('reads', () => {
  it('findSessionRecord, findRecord, findByPaymentId return the row or null', async () => {
    h.results.push([{ id: 1 }]);
    expect(await findSessionRecord('s1')).toEqual({ id: 1 });
    expect(last().where).toEqual({ op: 'eq', col: 'pr.session_id', value: 's1' });
    expect(last().limit).toBe(1);
    expect(await findSessionRecord('s1')).toBeNull();

    h.results.push([{ id: 2 }]);
    expect(await findRecord(2)).toEqual({ id: 2 });
    expect(last().where).toEqual({ op: 'eq', col: 'pr.id', value: 2 });
    expect(await findRecord(2)).toBeNull();

    h.results.push([{ id: 3 }]);
    expect(await findByPaymentId('stripe', 'pi_3')).toEqual({ id: 3 });
    expect(last().where).toEqual({
      op: 'and',
      args: [
        { op: 'eq', col: 'pr.provider', value: 'stripe' },
        { op: 'eq', col: 'pr.provider_payment_id', value: 'pi_3' },
      ],
    });
    expect(await findByPaymentId('stripe', 'pi_3')).toBeNull();
  });

  it('findSessionHold reads only a pre_authorized record', async () => {
    h.results.push([{ id: 4 }]);
    expect(await findSessionHold('s1')).toEqual({ id: 4 });
    expect(last().where).toEqual({
      op: 'and',
      args: [
        { op: 'eq', col: 'pr.session_id', value: 's1' },
        { op: 'eq', col: 'pr.status', value: 'pre_authorized' },
      ],
    });
    expect(await findSessionHold('s1')).toBeNull();
  });

  it('findReservationCharge reads by reservation and charge type', async () => {
    h.results.push([{ id: 5 }]);
    expect(await findReservationCharge('r1', 'reservation_cancellation')).toBe(5);
    expect(last().where).toEqual({
      op: 'and',
      args: [
        { op: 'eq', col: 'pr.reservation_id', value: 'r1' },
        { op: 'eq', col: 'pr.charge_type', value: 'reservation_cancellation' },
      ],
    });
    expect(await findReservationCharge('r1', 'reservation_cancellation')).toBeNull();
  });

  it('lockRecord selects a record by id for update on the given transaction', async () => {
    const tx = { select: () => h.builder('select') };
    h.results.push([{ id: 7 }]);
    expect(await lockRecord(tx as never, 7)).toEqual({ id: 7 });
    expect(last()).toMatchObject({ lock: 'update', where: { op: 'eq', col: 'pr.id', value: 7 } });
    expect(await lockRecord(tx as never, 7)).toBeNull();
  });

  it('findByChargePaymentId finds the own payment first, else a listed top-up', async () => {
    h.results.push([{ id: 3 }]);
    expect(await findByChargePaymentId('stripe', 'pi_3')).toEqual({ id: 3 });
    expect(h.calls.filter((c) => c.kind === 'select')).toHaveLength(1);

    h.calls.length = 0;
    h.results.push([], [{ id: 4 }]);
    expect(await findByChargePaymentId('stripe', 'pi_top')).toEqual({ id: 4 });
    const where = last().where as {
      op: string;
      args: Array<{
        op: string;
        col?: unknown;
        value?: unknown;
        text?: string;
        values?: unknown[];
      }>;
    };
    expect(where.op).toBe('and');
    expect(where.args[0]).toEqual({ op: 'eq', col: 'pr.provider', value: 'stripe' });
    expect(where.args[1]?.text).toContain("-> 'topUps' @>");
    expect(where.args[1]?.values).toContain(JSON.stringify([{ paymentId: 'pi_top' }]));
    expect(where.args).toHaveLength(2);
    expect(last().limit).toBe(1);

    h.results.push([], []);
    expect(await findByChargePaymentId('stripe', 'pi_none')).toBeNull();
  });

  it('findByChargePaymentId never matches a payment of another provider', async () => {
    await findByChargePaymentId('adyen', 'pi_1');
    const [own, topUp] = h.calls.filter((c) => c.kind === 'select');
    expect(own?.where).toEqual({
      op: 'and',
      args: [
        { op: 'eq', col: 'pr.provider', value: 'adyen' },
        { op: 'eq', col: 'pr.provider_payment_id', value: 'pi_1' },
      ],
    });
    expect((topUp?.where as { args: unknown[] }).args[0]).toEqual({
      op: 'eq',
      col: 'pr.provider',
      value: 'adyen',
    });
  });

  it('lockSessionRecord selects for update on the given transaction', async () => {
    const tx = { select: () => h.builder('select') };
    h.results.push([{ id: 6 }]);
    expect(await lockSessionRecord(tx as never, 's1')).toEqual({ id: 6 });
    expect(last().lock).toBe('update');
    expect(last().where).toEqual({ op: 'eq', col: 'pr.session_id', value: 's1' });
    expect(await lockSessionRecord(tx as never, 's1')).toBeNull();
  });

  it('recordsWithPayments pages records with a payment id after an id', async () => {
    const since = new Date('2026-01-01T00:00:00Z');
    h.results.push([{ id: 10 }, { id: 11 }]);
    expect(await recordsWithPayments(since, 9, 50)).toEqual([{ id: 10 }, { id: 11 }]);
    const call = last();
    expect(call.limit).toBe(50);
    expect(call.orderBy).toBe('pr.id');
    expect(call.where).toEqual({
      op: 'and',
      args: [
        { op: 'sql', text: '? >= ?', values: ['pr.created_at', since] },
        { op: 'sql', text: '? IS NOT NULL', values: ['pr.provider_payment_id'] },
        { op: 'sql', text: '? > ?', values: ['pr.id', 9] },
      ],
    });
  });
});

describe('status updates are guarded by their from-states', () => {
  it('markCaptured moves only pre_authorized and leaves what the open capture says', async () => {
    h.results.push([{ id: 1, refunds: [], failureReason: null, openCall: null }]);
    expect(await markCaptured(1, { capturedCents: 1200, failureReason: null }, AUDIT)).toBe(true);
    const call = last();
    expect(call.set).toMatchObject({ status: 'captured', capturedAmountCents: 1200 });
    // The top-up of the open capture becomes the open call in the same
    // statement, so a capture is always recorded before its top-up is asked.
    const next = call.set?.['openCall'] as { text: string; values: unknown[] };
    expect(next.text).toContain("-> 'next'");
    expect(next.values).toContain(1200);
    expect((call.set?.['failureReason'] as { text: string }).text).toContain("'failureReason'");
    expect((call.set?.['preAuthAmountCents'] as { text: string }).text).toContain(
      "'authorizedCents'",
    );
    expect(call.set?.['updatedAt']).toBeInstanceOf(Date);
    expect(call.where).toEqual(guard(1, ['pre_authorized']));

    h.results.push([]);
    expect(await markCaptured(1, { capturedCents: 1200, failureReason: null }, AUDIT)).toBe(false);
  });

  it('markCaptured keeps the reference of a capture the webhook confirmed', async () => {
    h.results.push([{ id: 1, refunds: [], failureReason: null }]);
    await markCaptured(
      1,
      { capturedCents: 1200, failureReason: 'why', confirmedRef: 'CAP1' },
      AUDIT,
    );
    expect(last().set).toMatchObject({
      failureReason: 'why',
      pendingOperation: null,
      pendingOperationRef: 'CAP1',
    });
  });

  it('markCancelled moves only pre_authorized', async () => {
    h.results.push([{ id: 2 }]);
    expect(await markCancelled(2, {}, AUDIT)).toBe(true);
    expect(last().set).toMatchObject({ status: 'cancelled', capturedAmountCents: 0 });
    expect(last().where).toEqual(guard(2, ['pre_authorized']));
    expect(await markCancelled(2, {}, AUDIT)).toBe(false);
  });

  it('markHoldFailed moves only pre_authorized and cuts the reason', async () => {
    h.results.push([{ id: 3 }]);
    expect(await markHoldFailed(3, LONG, AUDIT)).toBe(true);
    expect(last().set).toMatchObject({ status: 'failed', failureReason: 'x'.repeat(500) });
    expect(last().where).toEqual(guard(3, ['pre_authorized']));
    expect(await markHoldFailed(3, 'r', AUDIT)).toBe(false);
  });

  it('markChargeCaptured moves only pending', async () => {
    h.results.push([{ id: 4 }]);
    const charge = { provider: 'stripe', paymentId: 'pi_4', amountCents: 900 };
    expect(await markChargeCaptured(4, charge, AUDIT)).toBe(true);
    expect(last().set).toMatchObject({
      status: 'captured',
      provider: 'stripe',
      providerPaymentId: 'pi_4',
      capturedAmountCents: 900,
    });
    expect(last().where).toEqual(guard(4, ['pending']));
    expect(await markChargeCaptured(4, charge, AUDIT)).toBe(false);
  });

  it('markChargeFailed moves only pending and cuts the reason', async () => {
    h.results.push([{ id: 5 }]);
    expect(await markChargeFailed(5, LONG, AUDIT)).toBe(true);
    expect(last().set).toMatchObject({ status: 'failed', failureReason: 'x'.repeat(500) });
    expect(last().where).toEqual(guard(5, ['pending']));
    expect(await markChargeFailed(5, 'r', AUDIT)).toBe(false);
  });

  it('markOpenPaymentFailed moves only pending or pre_authorized', async () => {
    h.results.push([{ id: 6 }]);
    expect(await markOpenPaymentFailed(6, LONG, 'pending', AUDIT)).toBe(true);
    expect(last().set).toMatchObject({ status: 'failed', failureReason: 'x'.repeat(500) });
    expect(last().where).toEqual(guard(6, ['pending', 'pre_authorized']));
    expect(await markOpenPaymentFailed(6, 'r', 'pending', AUDIT)).toBe(false);
  });

  const byKey = (id: number, ...args: unknown[]) => ({
    op: 'and',
    args: [
      { op: 'eq', col: 'pr.id', value: id },
      ...args,
      { op: 'sql', text: "? ->> 'key' = ?", values: ['pr.open_call', 'topup_1'] },
    ],
  });
  const CHARGED = {
    key: 'topup_1',
    capturedCents: 6000,
    actorUserId: 'u1',
    actionReason: 'Shortfall retried',
    topUp: { paymentId: 'pi_retry', amountCents: 1000 },
    previousCapturedCents: 5000,
  };

  it('markTopUpCharged records the open top-up, whatever a refund did to the status', async () => {
    h.results.push([{ id: 9 }]);
    expect(await markTopUpCharged(9, CHARGED, AUDIT)).toEqual({ id: 9 });
    const metadata = last().set?.['metadata'] as { text: string; values: unknown[] };
    expect(metadata.text).toContain("'{topUps}'");
    expect(metadata.text).toContain('@> jsonb_build_array');
    expect(metadata.values).toContain(
      JSON.stringify({ paymentId: 'pi_retry', amountCents: 1000, refundedCents: 0 }),
    );
    expect(last().set).toMatchObject({
      openCall: null,
      lastActorUserId: 'u1',
      lastActionReason: 'Shortfall retried',
    });
    expect(last().where).toEqual(
      byKey(9, {
        op: 'inArray',
        col: 'pr.status',
        // `failed`: the capture of the hold failed later, and the top-up was taken.
        values: ['captured', 'partially_refunded', 'refunded', 'failed'],
      }),
    );
    expect(
      await markTopUpCharged(9, { ...CHARGED, actorUserId: null, actionReason: null }, AUDIT),
    ).toBeNull();
    expect(last().set).not.toHaveProperty('lastActorUserId');
    expect(last().set).not.toHaveProperty('lastActionReason');
  });

  it('markTopUpDeclined counts the refused try and clears the open top-up', async () => {
    h.results.push([{ id: 10 }]);
    expect(await markTopUpDeclined(10, 'topup_1', LONG)).toEqual({ id: 10 });
    expect(last().set).toMatchObject({ failureReason: LONG.slice(0, 500), openCall: null });
    expect((last().set?.['metadata'] as { text: string }).text).toContain("'{topUpTries}'");
    expect(last().where).toEqual(byKey(10));
    expect(await markTopUpDeclined(10, 'topup_1', 'r')).toBeNull();
  });

  it('openPaymentCall stores a call only while none is open and the record is unchanged', async () => {
    const call = { operation: 'check' as const, key: 'k', requestedAt: '', triedAt: '' };
    const read = {
      id: 9,
      sessionId: 'ses_1',
      status: 'captured' as const,
      capturedAmountCents: 5000,
      refundedAmountCents: 0,
    };
    h.results.push([{ id: 9 }]);
    expect(await openPaymentCall(read, call)).toEqual({ id: 9 });
    expect(last().set).toMatchObject({ openCall: call });
    expect(last().where).toEqual({
      op: 'and',
      args: [
        { op: 'eq', col: 'pr.id', value: 9 },
        { op: 'eq', col: 'pr.status', value: 'captured' },
        { op: 'isNull', col: 'pr.open_call' },
        {
          op: 'sql',
          text: '? IS NOT DISTINCT FROM ?',
          values: ['pr.captured_amount_cents', 5000],
        },
        { op: 'eq', col: 'pr.refunded_amount_cents', value: 0 },
      ],
    });
    // Another process was first.
    expect(await openPaymentCall(read, call)).toBeNull();
  });

  it('claimTold returns a payment once for each state', async () => {
    h.results.push([{ id: 2 }], []);
    const items = [
      { paymentRecordId: 2, state: 'call:k:1' },
      { paymentRecordId: 3, state: 'fee' },
    ];
    expect(await claimTold(items)).toEqual([2]);
    expect(last().set).toEqual({ operatorTold: 'fee' });
    expect(last().where).toEqual({
      op: 'and',
      args: [
        { op: 'eq', col: 'pr.id', value: 3 },
        { op: 'sql', text: '? IS DISTINCT FROM ?', values: ['pr.operator_told', 'fee'] },
      ],
    });
  });

  it('markShortfallReason updates only a captured record without an open call', async () => {
    h.results.push([{ id: 10 }]);
    expect(await markShortfallReason(10, LONG)).toBe(true);
    expect(last().where).toEqual({
      op: 'and',
      args: [
        { op: 'eq', col: 'pr.id', value: 10 },
        { op: 'eq', col: 'pr.status', value: 'captured' },
        { op: 'isNull', col: 'pr.open_call' },
      ],
    });
    expect(await markShortfallReason(10, 'r')).toBe(false);
  });
});

describe('recordTerminalSettlement', () => {
  const input = { sessionId: 's1', driverId: 'd1', currency: 'EUR', capturedCents: 1500 };

  it('inserts a captured terminal record unique per session', async () => {
    h.results.push([{ id: 1 }]);
    expect(await recordTerminalSettlement(input, AUDIT)).toBe('recorded');
    const call = last();
    expect(call.values).toEqual({
      sessionId: 's1',
      driverId: 'd1',
      paymentSource: 'ocpp_terminal',
      currency: 'EUR',
      capturedAmountCents: 1500,
      status: 'captured',
    });
    expect(call.conflict).toEqual({ target: 'pr.session_id' });
  });

  const own = {
    paymentSource: 'ocpp_terminal',
    status: 'captured',
    capturedAmountCents: 1500,
    metadata: { pspRef: 'psp-1' },
  };
  it.each([
    ['this settlement', own, 'repeated'],
    ['an online card hold', { ...own, paymentSource: 'web_portal', metadata: null }, 'duplicate'],
    ['another reference', { ...own, metadata: { pspRef: 'psp-2' } }, 'duplicate'],
    ['another amount', { ...own, capturedAmountCents: 1 }, 'duplicate'],
    ['another outcome', { ...own, status: 'failed' }, 'duplicate'],
  ] as const)('a session that holds %s is told apart', async (_name, stored, result) => {
    h.results.push([], [stored]);
    expect(await recordTerminalSettlement({ ...input, pspRef: 'psp-1' }, AUDIT)).toBe(result);
  });

  it('stores the reference the station sent', async () => {
    h.results.push([{ id: 1 }]);
    await recordTerminalSettlement({ ...input, pspRef: 'psp-1' }, AUDIT);
    expect(h.calls.find((c) => c.values != null)?.values).toMatchObject({
      metadata: { pspRef: 'psp-1' },
    });
  });

  it('stores a Settled status as captured', async () => {
    h.results.push([{ id: 2 }]);
    await recordTerminalSettlement({ ...input, status: 'Settled' }, AUDIT);
    expect(last().values).toMatchObject({ status: 'captured', capturedAmountCents: 1500 });
  });

  it.each(['Rejected', 'Failed'] as const)(
    'stores a %s status as failed with nothing captured (C22)',
    async (status) => {
      h.results.push([{ id: 3 }]);
      await recordTerminalSettlement({ ...input, status, statusInfo: 'Card declined' }, AUDIT);
      expect(h.calls.find((c) => c.values?.paymentSource === 'ocpp_terminal')?.values).toEqual({
        sessionId: 's1',
        driverId: 'd1',
        paymentSource: 'ocpp_terminal',
        currency: 'EUR',
        capturedAmountCents: 0,
        status: 'failed',
        failureReason: 'Card declined',
      });
    },
  );

  it('stores a Canceled status as cancelled and names the status without a statusInfo', async () => {
    h.results.push([{ id: 4 }]);
    await recordTerminalSettlement({ ...input, status: 'Canceled' }, AUDIT);
    expect(h.calls.find((c) => c.values?.paymentSource === 'ocpp_terminal')?.values).toMatchObject({
      status: 'cancelled',
      capturedAmountCents: 0,
      failureReason: 'NotifySettlement Canceled',
    });
  });
});

describe('terminalSettlementOutcome', () => {
  it('captures only Settled or a missing status', () => {
    expect(terminalSettlementOutcome('Settled')).toBe('captured');
    expect(terminalSettlementOutcome(undefined)).toBe('captured');
    expect(terminalSettlementOutcome('Rejected')).toBe('failed');
    expect(terminalSettlementOutcome('Failed')).toBe('failed');
    expect(terminalSettlementOutcome('Canceled')).toBe('cancelled');
  });
});

const ON_NO_INVOICE = [{ invoiceId: null }];

describe('settlePrepaidSession', () => {
  const ROW = {
    tokenId: 't1',
    tokenDriverId: 'd_token',
    balanceCents: 5000,
    driverId: 'd1',
    finalCostCents: 1200,
    currency: 'EUR',
  };
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  beforeEach(() => {
    h.getCompanyCurrency.mockResolvedValue('EUR');
    h.writeAudit.mockResolvedValue(undefined);
  });

  it.each([[[]], [[{ ...ROW, balanceCents: null }]]])(
    'returns null without a prepaid token balance (%j)',
    async (rows) => {
      h.results.push(rows);
      expect(await settlePrepaidSession('s1', { logger })).toBeNull();
      expect(h.transaction).not.toHaveBeenCalled();
    },
  );

  it.each([[null], [0], [-5]])('returns null for a cost of %s', async (finalCostCents) => {
    h.results.push([{ ...ROW, finalCostCents }]);
    expect(await settlePrepaidSession('s1', AUDIT)).toBeNull();
    expect(h.getCompanyCurrency).not.toHaveBeenCalled();
  });

  it('returns null with a warn for a currency other than the company currency', async () => {
    h.results.push([{ ...ROW, currency: 'USD' }]);
    expect(await settlePrepaidSession('s1', { logger })).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      { sessionId: 's1', sessionCurrency: 'USD', companyCurrency: 'EUR' },
      'Prepaid session billed in another currency than the company currency; balance not debited',
    );
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('returns null for another currency without a logger', async () => {
    h.results.push([{ ...ROW, currency: 'USD' }]);
    expect(await settlePrepaidSession('s1', AUDIT)).toBeNull();
  });

  it('records the prepaid payment, debits the balance and audits it', async () => {
    h.results.push([ROW], ON_NO_INVOICE, [{ id: 9 }], [{ balanceCents: 3800 }]);
    expect(await settlePrepaidSession('s1', { logger })).toEqual({
      tokenId: 't1',
      debitedCents: 1200,
      balanceCents: 3800,
    });
    const [select, lock, insert, update] = h.calls;
    // The invoice locks the session too, so one of the two sees the other.
    expect(lock?.lock).toBe('share');
    expect(select?.join).toEqual([
      { id: 't.id', driverId: 't.driver_id', prepaidBalanceCents: 't.prepaid_balance_cents' },
      { op: 'eq', col: 't.id', value: 'cs.token_id' },
    ]);
    expect(select?.where).toEqual({ op: 'eq', col: 'cs.id', value: 's1' });
    expect(insert?.values).toEqual({
      sessionId: 's1',
      driverId: 'd1',
      paymentSource: 'prepaid',
      currency: 'EUR',
      capturedAmountCents: 1200,
      status: 'captured',
      metadata: { tokenId: 't1' },
    });
    expect(insert?.conflict).toEqual({ target: 'pr.session_id' });
    expect(update?.set?.['prepaidBalanceCents']).toEqual({
      op: 'sql',
      text: '? - ?',
      values: ['t.prepaid_balance_cents', 1200],
    });
    expect(update?.where).toEqual({
      op: 'and',
      args: [
        { op: 'eq', col: 't.id', value: 't1' },
        { op: 'isNotNull', col: 't.prepaid_balance_cents' },
        // Only the balance of the session's own driver.
        { op: 'sql', text: '? IS NOT DISTINCT FROM ?::text', values: ['t.driver_id', 'd1'] },
      ],
    });
    expect(h.transaction).toHaveBeenCalledOnce();

    expect(h.writeAudit).toHaveBeenCalledTimes(2);
    expect(h.writeAudit.mock.calls[0]?.[0]).toEqual({
      table: { name: 'payment_audit_log' },
      idColumn: 'payment_id',
    });
    expect(h.writeAudit.mock.calls[0]?.[1]).toEqual({
      entityId: '9',
      entityIdSnapshot: '9',
      action: 'captured',
      actor: 'system',
      actorLabel: 'payments',
      before: null,
      after: {
        status: 'captured',
        sessionId: 's1',
        paymentSource: 'prepaid',
        capturedAmountCents: 1200,
        currency: 'EUR',
        tokenId: 't1',
      },
      notes: null,
    });
    const [target, entry, executor, adapter] = h.writeAudit.mock.calls[1] as [
      unknown,
      unknown,
      unknown,
      { warn: (obj: unknown, msg?: string) => void },
    ];
    expect(target).toEqual({ table: { name: 'token_audit_log' }, idColumn: 'token_id' });
    expect(entry).toEqual({
      entityId: 't1',
      entityIdSnapshot: 't1',
      action: 'updated',
      actor: 'system',
      actorLabel: 'prepaid_debit',
      before: { prepaidBalanceCents: 5000 },
      after: { prepaidBalanceCents: 3800 },
      notes: 'Prepaid debit of 1200 for session s1',
    });
    expect(executor).toMatchObject({ insert: h.db.insert });

    adapter.warn({ err: 'x' }, 'audit failed');
    expect(logger.warn).toHaveBeenLastCalledWith({ err: 'x' }, 'audit failed');
    adapter.warn('plain');
    expect(logger.warn).toHaveBeenLastCalledWith({ detail: 'plain' }, undefined);
    adapter.warn(null, 'null obj');
    expect(logger.warn).toHaveBeenLastCalledWith({ detail: null }, 'null obj');
  });

  it('debits a card and session without a driver, and audits with the caller actor', async () => {
    h.results.push(
      [{ ...ROW, driverId: null }],
      ON_NO_INVOICE,
      [{ id: 9 }],
      [{ balanceCents: -200 }],
    );
    expect(await settlePrepaidSession('s1', AUDIT)).toEqual({
      tokenId: 't1',
      debitedCents: 1200,
      balanceCents: -200,
    });
    expect(h.calls[2]?.values?.['driverId']).toBeNull();
    expect(h.writeAudit.mock.calls[0]?.[1]).toMatchObject({
      action: 'captured',
      actor: 'operator',
      actorUserId: 'u1',
    });
  });

  it('returns null without a debit when the conflicting record cannot be read', async () => {
    h.results.push([ROW], ON_NO_INVOICE, []);
    expect(await settlePrepaidSession('s1', { logger })).toBeNull();
    expect(h.calls.filter((c) => c.kind === 'update')).toHaveLength(0);
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  it('reports the debit already recorded without debiting again', async () => {
    // A rerun after a lost connection: the first run committed the debit.
    h.results.push(
      [ROW],
      ON_NO_INVOICE,
      [],
      [{ capturedCents: 1200, source: 'prepaid', status: 'captured' }],
      [{ balanceCents: 3800 }],
    );
    expect(await settlePrepaidSession('s1', { logger })).toEqual({
      tokenId: 't1',
      debitedCents: 1200,
      balanceCents: 3800,
      repeated: true,
    });
    expect(h.calls.filter((c) => c.kind === 'update')).toHaveLength(0);
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  it('debits nothing for a session an invoice took meanwhile', async () => {
    h.results.push([ROW], [{ invoiceId: 'inv_1' }], []);
    expect(await settlePrepaidSession('s1', { logger })).toBeNull();
    expect(h.calls.filter((c) => c.kind !== 'select')).toHaveLength(0);
  });

  it('returns null when the session was settled another way', async () => {
    h.results.push(
      [ROW],
      ON_NO_INVOICE,
      [],
      [{ capturedCents: 1200, source: 'card', status: 'captured' }],
    );
    expect(await settlePrepaidSession('s1', { logger })).toBeNull();
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  it.each([['refunded'], ['partially_refunded']])(
    'returns null for a recorded debit that was %s',
    async (status) => {
      h.results.push(
        [ROW],
        ON_NO_INVOICE,
        [],
        [{ capturedCents: 1200, source: 'prepaid', status }],
      );
      expect(await settlePrepaidSession('s1', { logger })).toBeNull();
    },
  );

  it.each([[[]], [[{ balanceCents: null }]]])(
    'returns null when the balance update returns nothing (%j)',
    async (updated) => {
      h.results.push([ROW], ON_NO_INVOICE, [{ id: 9 }], updated);
      expect(await settlePrepaidSession('s1', { logger })).toBeNull();
      expect(h.writeAudit).not.toHaveBeenCalled();
    },
  );
});

describe('authorisation adjustment (P10 Part D)', () => {
  const hold = {
    sessionId: 's1',
    driverId: 'd1',
    sitePaymentConfigId: null,
    provider: 'adyen',
    paymentId: 'PSP1',
    customerId: 'shopper_1',
    methodId: 'TOKEN1',
    source: 'web_portal' as const,
    currency: 'EUR',
    preAuthAmountCents: 5000,
  };

  it('recordHold stores the provider state of the hold', async () => {
    h.results.push([{ id: 7 }]);
    await recordHold({ ...hold, providerState: { adjustAuthorisationData: 'BLOB' } }, AUDIT);
    expect(last().values).toMatchObject({ providerState: { adjustAuthorisationData: 'BLOB' } });
    h.results.push([{ id: 8 }]);
    await recordHold({ ...hold, providerState: null }, AUDIT);
    expect(last().values).not.toHaveProperty('providerState');
  });

  it('markAdjustmentPending claims only an open hold without a pending operation', async () => {
    h.results.push([{ id: 1 }]);
    expect(await markAdjustmentPending(1)).toBe(true);
    const call = last();
    expect(call.set).toMatchObject({ pendingOperation: 'adjust', pendingOperationRef: null });
    expect(call.set?.['pendingOperationAt']).toBeInstanceOf(Date);
    const where = call.where as { args: unknown[] };
    expect(where.args.slice(0, 2)).toEqual([
      { op: 'eq', col: 'pr.id', value: 1 },
      { op: 'inArray', col: 'pr.status', values: ['pre_authorized'] },
    ]);
    expect((where.args[2] as { text: string }).text).toBe('? IS NULL');
    expect(await markAdjustmentPending(1)).toBe(false);
  });

  it('reclaimStaleAdjustment takes over only an old unreferenced claim on an open hold', async () => {
    const olderThan = new Date('2026-10-07T11:00:00Z');
    h.results.push([{ id: 1, pendingOperation: 'adjust' }]);
    expect(await reclaimStaleAdjustment(1, olderThan)).toEqual({
      id: 1,
      pendingOperation: 'adjust',
    });
    const call = last();
    expect(call.set?.['pendingOperationAt']).toBeInstanceOf(Date);
    const where = call.where as { args: unknown[] };
    expect(where.args.slice(0, 3)).toEqual([
      { op: 'eq', col: 'pr.id', value: 1 },
      { op: 'inArray', col: 'pr.status', values: ['pre_authorized'] },
      { op: 'eq', col: 'pr.pending_operation', value: 'adjust' },
    ]);
    expect((where.args[3] as { text: string }).text).toBe('? IS NULL');
    expect(where.args[4]).toMatchObject({ text: '? < ?' });
    expect((where.args[4] as { values: unknown[] }).values[1]).toBe(olderThan);
    // Nothing to take (a concurrent re-drive took it, or a webhook stored the reference).
    h.results.push([]);
    expect(await reclaimStaleAdjustment(1, olderThan)).toBeNull();
  });

  it('setAdjustmentRef stores the reference of an unreferenced pending adjustment', async () => {
    h.results.push([{ id: 2 }]);
    expect(await setAdjustmentRef(2, 'ADJ1')).toBe(true);
    const call = last();
    expect(call.set).toMatchObject({ pendingOperationRef: 'ADJ1' });
    const where = call.where as { args: unknown[] };
    expect(where.args.slice(0, 3)).toEqual([
      { op: 'eq', col: 'pr.id', value: 2 },
      { op: 'inArray', col: 'pr.status', values: ['pre_authorized'] },
      { op: 'eq', col: 'pr.pending_operation', value: 'adjust' },
    ]);
    expect((where.args[3] as { text: string }).text).toBe('? IS NULL');
    expect(await setAdjustmentRef(2, 'ADJ1')).toBe(false);
  });

  it('matchPendingAdjustment returns the open hold whose adjustment has this reference or none yet', async () => {
    h.results.push([{ id: 3, pendingOperationRef: 'ADJ1' }]);
    expect(await matchPendingAdjustment(3, 'ADJ1')).toEqual({ id: 3, pendingOperationRef: 'ADJ1' });
    const call = last();
    expect(call.set).toMatchObject({ pendingOperationRef: 'ADJ1' });
    expect(call.returning).toBe('all');
    const where = call.where as { args: unknown[] };
    expect(where.args.slice(0, 3)).toEqual([
      { op: 'eq', col: 'pr.id', value: 3 },
      { op: 'inArray', col: 'pr.status', values: ['pre_authorized'] },
      { op: 'eq', col: 'pr.pending_operation', value: 'adjust' },
    ]);
    const ref = where.args[3] as { text: string; values: unknown[] };
    expect(ref.text).toBe('(? IS NULL OR ? = ?)');
    expect(ref.values).toContain('ADJ1');
    expect(await matchPendingAdjustment(3, 'OTHER')).toBeNull();
  });

  it('clearPendingAdjustment ends only the pending adjustment of an open hold', async () => {
    h.results.push([{ id: 4 }]);
    expect(await clearPendingAdjustment(4)).toBe(true);
    expect(last().set).toMatchObject({
      pendingOperation: null,
      pendingOperationRef: null,
      pendingOperationAt: null,
    });
    expect(last().where).toEqual({
      op: 'and',
      args: [
        { op: 'eq', col: 'pr.id', value: 4 },
        { op: 'inArray', col: 'pr.status', values: ['pre_authorized'] },
        { op: 'eq', col: 'pr.pending_operation', value: 'adjust' },
      ],
    });
    expect(await clearPendingAdjustment(4)).toBe(false);
  });

  it('every move out of the hold ends a pending adjustment', async () => {
    const cleared = { pendingOperation: null, pendingOperationRef: null, pendingOperationAt: null };
    h.results.push([{ id: 5, refunds: [] }], [{ id: 5 }], [{ id: 5 }], [{ id: 5 }], [{ id: 5 }]);
    await markCaptured(5, { capturedCents: 7000, failureReason: null }, AUDIT);
    expect(last().set).toMatchObject(cleared);
    await markCancelled(5, {}, AUDIT);
    expect(last().set).toMatchObject(cleared);
    await markHoldFailed(5, 'capture refused', AUDIT);
    expect(last().set).toMatchObject(cleared);
    await markOpenPaymentFailed(5, 'refused', 'pre_authorized', AUDIT);
    expect(last().set).toMatchObject(cleared);
    await markAuthorisationEnded(5, 'expired', AUDIT);
    expect(last().set).toMatchObject(cleared);
  });
});

describe('async operations (P10a)', () => {
  const entry = (
    refundId: string,
    state: 'pending' | 'succeeded' | 'failed',
    paymentId = 'PSP1',
    amountCents = 500,
  ): Record<string, unknown> => ({
    refundId,
    paymentId,
    amountCents,
    state,
    requestedAt: '2026-10-03T10:00:00.000Z',
  });

  function locked(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 9,
      status: 'captured',
      providerPaymentId: 'PSP1',
      capturedAmountCents: 2000,
      refundedAmountCents: 0,
      metadata: null,
      providerRefunds: [entry('RF1', 'pending')],
      ...overrides,
    };
  }

  it('markCaptured with a pending reference records the pending capture', async () => {
    h.results.push([{ id: 1, refunds: [] }]);
    await markCaptured(1, { capturedCents: 1200, failureReason: null, pendingRef: 'CAP1' }, AUDIT);
    expect(last().set).toMatchObject({
      status: 'captured',
      pendingOperation: 'capture',
      pendingOperationRef: 'CAP1',
    });
    expect(last().set?.['pendingOperationAt']).toBeInstanceOf(Date);
    expect(last().where).toEqual(guard(1, ['pre_authorized']));
  });

  it('markCancelled with a pending reference records the pending cancel', async () => {
    h.results.push([{ id: 2 }]);
    await markCancelled(2, { pendingRef: 'CXL1' }, AUDIT);
    expect(last().set).toMatchObject({
      status: 'cancelled',
      pendingOperation: 'cancel',
      pendingOperationRef: 'CXL1',
    });
    h.results.push([{ id: 2 }]);
    await markCancelled(2, {}, AUDIT);
    expect(last().set).toMatchObject({
      pendingOperation: null,
      pendingOperationRef: null,
      pendingOperationAt: null,
    });
  });

  it('confirmOperation clears only the operation with the same reference and keeps the reference', async () => {
    h.results.push([{ id: 3 }]);
    expect(await confirmOperation(3, 'capture', 'CAP1')).toBe(true);
    expect(last().set).toMatchObject({ pendingOperation: null, pendingOperationAt: null });
    expect(last().set).not.toHaveProperty('pendingOperationRef');
    expect(last().where).toEqual({
      op: 'and',
      args: [
        { op: 'eq', col: 'pr.id', value: 3 },
        { op: 'eq', col: 'pr.pending_operation', value: 'capture' },
        { op: 'eq', col: 'pr.pending_operation_ref', value: 'CAP1' },
      ],
    });
    expect(await confirmOperation(3, 'cancel', 'OTHER')).toBe(false);
  });

  describe('failPendingCapture', () => {
    const TOP = { paymentId: 'TOP1', amountCents: 600, refundedCents: 0 };
    const REFUND = { refundId: 'R1', amountCents: 100, state: 'succeeded' };
    const record = (more: Record<string, unknown> = {}) => ({
      id: 4,
      status: 'captured',
      providerPaymentId: 'PSP1',
      pendingOperation: 'capture',
      pendingOperationRef: 'CAP1',
      capturedAmountCents: 1200,
      refundedAmountCents: 0,
      providerRefunds: [],
      metadata: null,
      ...more,
    });

    it.each([
      ['the hold alone', {}, { status: 'failed' }],
      [
        'the hold beside a top-up',
        { capturedAmountCents: 1800, metadata: { topUps: [TOP] } },
        { status: 'captured', capturedAmountCents: 600 },
      ],
      [
        'the hold beside a refunded top-up',
        {
          capturedAmountCents: 1800,
          refundedAmountCents: 600,
          status: 'partially_refunded',
          metadata: { topUps: [{ ...TOP, refundedCents: 600 }] },
          providerRefunds: [{ ...REFUND, amountCents: 600, paymentId: 'TOP1' }],
        },
        { status: 'refunded', capturedAmountCents: 600 },
      ],
    ])('takes off %s', async (_, more, expected) => {
      h.results.push([record(more)], [{ id: 4, status: expected.status }]);
      expect(await failPendingCapture(4, 'CAP1', LONG, AUDIT)).toMatchObject({ id: 4 });
      const { set } = last();
      expect(set).toMatchObject({
        ...expected,
        pendingOperation: null,
        pendingOperationRef: 'CAP1',
      });
      expect((set?.['failureReason'] as string).length).toBe(500);
    });

    it.each([
      ['another capture', { pendingOperationRef: 'CAP2' }],
      ['another operation', { pendingOperation: 'adjust' }],
      ['a refunded hold', { refundedAmountCents: 100 }],
      [
        'a hold with a refund of its own',
        { refundedAmountCents: 100, providerRefunds: [{ ...REFUND, paymentId: 'PSP1' }] },
      ],
      ['a hold that is off already', { capturedAmountCents: 600, metadata: { topUps: [TOP] } }],
      ['a failed payment', { status: 'failed' }],
    ])('leaves %s', async (_, more) => {
      h.results.push([record(more)]);
      expect(await failPendingCapture(4, 'CAP1', 'x', AUDIT)).toBeNull();
      expect(h.calls.filter((c) => c.kind === 'update')).toHaveLength(0);
    });
  });

  it('markAuthorisationEnded cancels an open hold with the reason', async () => {
    h.results.push([{ id: 5 }]);
    expect(await markAuthorisationEnded(5, 'Adyen authorisation expired', AUDIT)).toBe(true);
    expect(last().set).toMatchObject({
      status: 'cancelled',
      capturedAmountCents: 0,
      lastActionReason: 'Adyen authorisation expired',
    });
    expect(last().where).toEqual(guard(5, ['pre_authorized']));
  });

  it('markAuthorisationEnded clears a pending cancel of a record already cancelled', async () => {
    h.results.push([], [{ id: 5 }]);
    expect(await markAuthorisationEnded(5, 'expired', AUDIT)).toBe(true);
    expect(last().set).toMatchObject({ pendingOperation: null, pendingOperationAt: null });
    expect(last().where).toEqual({
      op: 'and',
      args: [
        { op: 'eq', col: 'pr.id', value: 5 },
        { op: 'eq', col: 'pr.pending_operation', value: 'cancel' },
      ],
    });
    h.results.push([], []);
    expect(await markAuthorisationEnded(5, 'expired', AUDIT)).toBe(false);
  });

  describe('recordRefunds', () => {
    const tx = { update: (table: unknown) => h.builder('update', table) } as never;
    const row = (overrides: Record<string, unknown> = {}) => ({
      ...locked(),
      openCall: null,
      currency: 'EUR',
      updatedAt: new Date('2026-10-01T00:00:00Z'),
      ...overrides,
    });
    const settled = { refundId: 'RF1', paymentId: 'PSP1', amountCents: 500 };

    it('writes the list and everything that follows from it in one statement', async () => {
      const piece = { paymentId: 'PSP1', kind: 'hold' as const, amountCents: 500, key: 'k1' };
      const record = row({
        capturedAmountCents: 1500,
        metadata: { topUps: [{ paymentId: 'TOP1', amountCents: 500, refundedCents: 0 }] },
        openCall: {
          operation: 'refund',
          key: 'k1',
          request: { amountCents: 500, pieces: [piece] },
        },
      });
      h.results.push([{ id: 9, status: 'partially_refunded', refundedAmountCents: 1000 }]);
      const { changes } = await recordRefunds(
        tx,
        record as never,
        {
          refunds: [
            { ...settled, state: 'succeeded', key: 'k1' },
            { refundId: 'RF2', paymentId: 'TOP1', amountCents: 500, state: 'succeeded' },
          ],
          actorUserId: 'u1',
          actionReason: 'Goodwill',
        },
        IN_TX,
      );
      expect(changes).toMatchObject([{ from: 'pending' }, { from: null }]);
      expect(h.calls.filter((c) => c.kind === 'update')).toHaveLength(1);
      expect(last().set).toMatchObject({
        status: 'partially_refunded',
        refundedAmountCents: 1000,
        providerRefunds: [
          { refundId: 'RF1', state: 'succeeded', key: 'k1' },
          { refundId: 'RF2', state: 'succeeded' },
        ],
        openCall: null,
        lastActorUserId: 'u1',
        lastActionReason: 'Goodwill',
      });
      const metadata = last().set?.['metadata'] as { text: string; values: unknown[] };
      expect(metadata.values).toContain(
        JSON.stringify({ topUps: [{ paymentId: 'TOP1', amountCents: 500, refundedCents: 500 }] }),
      );
      expect(last().where).toEqual({ op: 'eq', col: 'pr.id', value: 9 });
    });

    it('writes nothing when nothing is new', async () => {
      const record = row({
        status: 'partially_refunded',
        refundedAmountCents: 500,
        providerRefunds: [entry('RF1', 'succeeded')],
      });
      const recorded = await recordRefunds(
        tx,
        record as never,
        { refunds: [{ ...settled, state: 'pending' }] },
        IN_TX,
      );
      expect(recorded).toEqual({ record, changes: [] });
      expect(h.calls).toHaveLength(0);
    });

    it('counts a refusal, also when nothing else changed', async () => {
      h.results.push([{ id: 9, status: 'captured', refundedAmountCents: 0 }]);
      await recordRefunds(
        tx,
        row({ metadata: { refundRefusals: 1 } }) as never,
        { refunds: [], refused: true },
        IN_TX,
      );
      const metadata = last().set?.['metadata'] as { values: unknown[] };
      expect(metadata.values).toContain(JSON.stringify({ refundRefusals: 2 }));
    });

    it('fails when the locked record is gone', async () => {
      h.results.push([]);
      await expect(
        recordRefunds(tx, row() as never, { refunds: [{ ...settled, state: 'failed' }] }, IN_TX),
      ).rejects.toThrow('Payment record 9 is gone');
    });

    it('recordsRefundedSince reads the payments with a recent refund', async () => {
      h.results.push([{ id: 1 }]);
      const since = new Date('2026-11-01T00:00:00Z');
      expect(await recordsRefundedSince('stripe', since)).toEqual([{ id: 1 }]);
      const where = last().where as { text: string; values: unknown[] };
      expect(where.text).toContain("r ->> 'state' = 'succeeded'");
      expect(where.values).toEqual(expect.arrayContaining(['stripe', since]));
    });
  });

  it('recordsAwaitingConfirmation reads old pending operations and old pending refunds', async () => {
    h.results.push([{ id: 1 }]);
    const olderThan = new Date('2026-10-02T00:00:00Z');
    const since = new Date('2026-07-01T00:00:00Z');
    expect(await recordsAwaitingConfirmation(olderThan, since, 50)).toEqual([{ id: 1 }]);
    const where = last().where as { text: string; values: unknown[] };
    expect(where.text).toContain('IS NOT NULL AND ? < ?');
    expect(where.text).toContain("r ->> 'state' = 'pending'");
    expect(where.values).toContain(olderThan);
    expect(where.values).toContain(since);
    expect(last().limit).toBe(50);
  });
});

describe('settlePrepaidSession for a re-bill', () => {
  it('debits the given cost and marks the record as the re-bill', async () => {
    h.getCompanyCurrency.mockResolvedValue('EUR');
    h.writeAudit.mockResolvedValue(undefined);
    h.results.push(
      [
        {
          tokenId: 't1',
          tokenDriverId: 'd1',
          balanceCents: 5000,
          driverId: 'd1',
          finalCostCents: 0,
          currency: 'EUR',
        },
      ],
      ON_NO_INVOICE,
      [{ id: 9 }],
      [{ balanceCents: 4100 }],
    );
    expect(await settlePrepaidSession('s1', AUDIT, { costCents: 900, rebill: true })).toEqual({
      tokenId: 't1',
      debitedCents: 900,
      balanceCents: 4100,
    });
    const insert = h.calls.find((c) => c.kind === 'insert');
    expect(insert?.values?.['capturedAmountCents']).toBe(900);
    expect(insert?.values?.['metadata']).toEqual({
      tokenId: 't1',
      rebill: { requestedAt: expect.any(String) as string },
    });
  });
});

describe('claimRebillRecord', () => {
  const request = {
    provider: 'stripe' as const,
    customerId: 'cus_1',
    methodId: 'pm_1',
    grossCents: 1190,
    currency: 'EUR',
    feeTaxRate: 0.19,
    platformFeePercent: 10,
    payoutAccountId: 'acct_1',
  };
  const input = { sessionId: 's1', driverId: 'd1', sitePaymentConfigId: 3, request };
  const held = [{ id: 's1' }];
  const cancelledHold = {
    id: 7,
    status: 'cancelled',
    provider: 'stripe',
    providerPaymentId: 'pi_hold',
    capturedAmountCents: 0,
    refundedAmountCents: 0,
    pendingOperation: null,
    providerRefunds: [],
    failureReason: null,
    metadata: null,
  };
  const hoursAgo = (hours: number): string =>
    new Date(Date.now() - hours * 3_600_000).toISOString();

  it('inserts a pending record with the request when the session has none', async () => {
    h.results.push(held, [], [{ id: 11 }]);
    expect(await claimRebillRecord(input, AUDIT)).toEqual({
      state: 'claimed',
      id: 11,
      request,
      resumed: false,
    });
    const [session, lock, insert] = h.calls;
    expect(session?.lock).toBe('share');
    expect(session?.where).toEqual({
      op: 'and',
      args: [
        { op: 'eq', col: 'cs.id', value: 's1' },
        { op: 'eq', col: 'cs.status', value: 'faulted' },
        { op: 'eq', col: 'cs.stopped_reason', value: 'EndRequestFailed' },
        { op: 'eq', col: 'cs.rebill_status', value: 'in_progress' },
      ],
    });
    expect(lock?.lock).toBe('update');
    expect(insert?.values).toMatchObject({
      sessionId: 's1',
      driverId: 'd1',
      sitePaymentConfigId: 3,
      provider: 'stripe',
      providerPaymentId: null,
      providerCustomerId: 'cus_1',
      providerPaymentMethodId: 'pm_1',
      paymentSource: 'operator',
      currency: 'EUR',
      status: 'pending',
      metadata: { rebill: { requestedAt: expect.any(String) as string, request } },
    });
    expect(insert?.conflict).toEqual({ target: 'pr.session_id' });
  });

  it('writes nothing when the session is no longer faulted with its claim held (P11)', async () => {
    h.results.push([]);
    expect(await claimRebillRecord(input, AUDIT)).toEqual({ state: 'session_not_claimed' });
    expect(h.calls).toHaveLength(1);
  });

  it('refuses when a concurrent insert won', async () => {
    h.results.push(held, [], []);
    expect(await claimRebillRecord(input, AUDIT)).toEqual({ state: 'refused', status: 'pending' });
  });

  it('takes over a cancelled hold that took no money, keeping its ids', async () => {
    h.results.push(held, [cancelledHold], [{ id: 7 }]);
    expect(await claimRebillRecord(input, AUDIT)).toEqual({
      state: 'claimed',
      id: 7,
      request,
      resumed: false,
    });
    const update = h.calls.find((c) => c.kind === 'update');
    expect(update?.set).toMatchObject({
      status: 'pending',
      provider: 'stripe',
      providerPaymentId: null,
      paymentSource: 'operator',
      capturedAmountCents: null,
      pendingOperation: null,
    });
    const metadata = update?.set?.['metadata'] as { values: unknown[] };
    expect(String(metadata.values[1])).toContain('"previousPaymentId":"pi_hold"');
    expect(String(metadata.values[1])).toContain('"grossCents":1190');
    expect(update?.where).toEqual(guard(7, ['cancelled', 'failed']));
  });

  it.each([
    [{ ...cancelledHold, status: 'pre_authorized' }],
    [{ ...cancelledHold, status: 'captured', capturedAmountCents: 500 }],
    [{ ...cancelledHold, pendingOperation: 'cancel' }],
    [{ ...cancelledHold, status: 'failed', refundedAmountCents: 1 }],
  ])('refuses a record that holds another payment (%j)', async (record) => {
    h.results.push(held, [record]);
    expect(await claimRebillRecord(input, AUDIT)).toEqual({
      state: 'refused',
      status: record.status,
    });
    expect(h.calls.filter((c) => c.kind === 'update')).toHaveLength(0);
  });

  it('reports the state of a record the re-bill already wrote', async () => {
    const stored = { ...request, grossCents: 900 };
    const marked = {
      ...cancelledHold,
      providerPaymentId: null,
      metadata: { rebill: { requestedAt: hoursAgo(1), request: stored } },
    };
    h.results.push(held, [{ ...marked, status: 'pending' }]);
    expect(await claimRebillRecord(input, AUDIT)).toEqual({
      state: 'claimed',
      id: 7,
      request: stored,
      resumed: true,
    });
    h.results.push(held, [{ ...marked, status: 'captured', capturedAmountCents: 900 }]);
    expect(await claimRebillRecord(input, AUDIT)).toEqual({
      state: 'charged',
      id: 7,
      amountCents: 900,
    });
    h.results.push(held, [{ ...marked, status: 'failed', failureReason: 'declined' }]);
    expect(await claimRebillRecord(input, AUDIT)).toEqual({
      state: 'failed',
      id: 7,
      reason: 'declined',
      amountCents: 900,
    });
    h.results.push(held, [{ ...marked, status: 'refunded' }]);
    expect(await claimRebillRecord(input, AUDIT)).toEqual({ state: 'refused', status: 'refunded' });
    expect(h.calls.filter((c) => c.kind === 'update')).toHaveLength(0);
  });

  it('refuses to resume a charge without an answer for REBILL_RESUME_MAX_HOURS', async () => {
    h.results.push(held, [
      {
        ...cancelledHold,
        status: 'pending',
        providerPaymentId: null,
        metadata: { rebill: { requestedAt: hoursAgo(REBILL_RESUME_MAX_HOURS), request } },
      },
    ]);
    expect(await claimRebillRecord(input, AUDIT)).toEqual({ state: 'refused', status: 'pending' });
  });

  it('stores the request on a pending re-bill record that has none', async () => {
    h.results.push(
      held,
      [{ ...cancelledHold, status: 'pending', metadata: { rebill: { requestedAt: hoursAgo(1) } } }],
      [],
    );
    expect(await claimRebillRecord(input, AUDIT)).toEqual({
      state: 'claimed',
      id: 7,
      request,
      resumed: false,
    });
    const update = h.calls.find((c) => c.kind === 'update');
    expect(String((update?.set?.['metadata'] as { values: unknown[] }).values[1])).toContain(
      '"grossCents":1190',
    );
  });

  it('isStaleRebillCharge and rebillChargeRequest read the marker', () => {
    const pending = {
      status: 'pending',
      providerPaymentId: null,
      metadata: { rebill: { requestedAt: hoursAgo(REBILL_RESUME_MAX_HOURS + 1), request } },
    };
    expect(isStaleRebillCharge(pending)).toBe(true);
    expect(isStaleRebillCharge({ ...pending, providerPaymentId: 'pi_1' })).toBe(false);
    expect(isStaleRebillCharge({ ...pending, status: 'captured' })).toBe(false);
    expect(
      isStaleRebillCharge({ ...pending, metadata: { rebill: { requestedAt: hoursAgo(22) } } }),
    ).toBe(false);
    expect(isStaleRebillCharge({ ...pending, metadata: null })).toBe(false);
    expect(rebillChargeRequest(pending)).toEqual(request);
    expect(
      rebillChargeRequest({ metadata: { rebill: { request: { grossCents: 1 } } } }),
    ).toBeNull();
    expect(REBILL_RESUME_MAX_HOURS).toBeLessThan(24);
  });

  it('isRebillRecord reads the marker', () => {
    expect(isRebillRecord({ metadata: { rebill: {} } })).toBe(true);
    expect(isRebillRecord({ metadata: { tokenId: 't1' } })).toBe(false);
    expect(isRebillRecord({ metadata: null })).toBe(false);
  });
});

describe('invoice claims of reservation fee charges', () => {
  it('claims only unclaimed fee records and returns the ids it claimed', async () => {
    h.results.push([{ id: 7 }]);

    const claimed = await claimFeeRecordsForInvoice(h.db as never, [7, 8], 'inv_1');

    expect(claimed).toEqual([7]);
    expect(last()).toMatchObject({
      kind: 'update',
      set: { invoiceId: 'inv_1' },
      where: {
        op: 'and',
        args: [
          { op: 'inArray', col: 'pr.id', values: [7, 8] },
          { op: 'isNull', col: 'pr.invoice_id' },
        ],
      },
    });
  });

  it('claims nothing without fee records', async () => {
    expect(await claimFeeRecordsForInvoice(h.db as never, [], 'inv_1')).toEqual([]);
    expect(h.calls).toHaveLength(0);
  });

  it('releases the fee records of a voided invoice', async () => {
    h.results.push([{ id: 7 }, { id: 9 }]);

    const released = await releaseInvoiceFeeRecords(h.db as never, 'inv_1');

    expect(released).toEqual([7, 9]);
    expect(last()).toMatchObject({
      kind: 'update',
      set: { invoiceId: null },
      where: { op: 'eq', col: 'pr.invoice_id', value: 'inv_1' },
    });
  });
});

describe('reservationFeeRequest', () => {
  it('TC-RES-15: reads the stored request of a fee record, null for an older record', () => {
    expect(
      reservationFeeRequest({
        feeRequest: { grossCents: 300, platformFeePercent: 5, payoutAccountId: 'acct_1' },
      }),
    ).toEqual({ grossCents: 300, platformFeePercent: 5, payoutAccountId: 'acct_1' });
    expect(reservationFeeRequest(null)).toBeNull();
    expect(reservationFeeRequest({ rebill: {} })).toBeNull();
    expect(reservationFeeRequest({ feeRequest: { grossCents: '3' } })).toBeNull();
  });
});

describe('payment audit rows', () => {
  const TABLE = { table: { name: 'payment_audit_log' }, idColumn: 'payment_id' };
  const OPERATOR = { actor: 'operator', actorUserId: 'u1' };

  beforeEach(() => {
    h.writeAudit.mockClear();
  });

  function auditRow(n = 0): Record<string, unknown> {
    const call = h.writeAudit.mock.calls[n] as [unknown, Record<string, unknown>] | undefined;
    if (call == null) throw new Error(`no audit call ${String(n)}`);
    expect(call[0]).toEqual(TABLE);
    return call[1];
  }

  const hold = {
    sessionId: 's1',
    driverId: 'd1',
    sitePaymentConfigId: 3,
    provider: 'stripe' as const,
    paymentId: 'pi_1',
    customerId: 'cus_1',
    methodId: 'pm_1',
    source: 'web_portal' as const,
    currency: 'EUR',
    preAuthAmountCents: 5000,
  };

  it('recordHold audits pre_authorized on the new record, with the caller actor', async () => {
    h.results.push([{ id: 'd1' }], [{ id: 7 }]);
    await recordHold(hold, AUDIT);
    expect(auditRow()).toMatchObject({
      entityId: '7',
      entityIdSnapshot: '7',
      action: 'pre_authorized',
      ...OPERATOR,
      before: null,
      after: { status: 'pre_authorized', sessionId: 's1', preAuthAmountCents: 5000 },
    });
    expect(JSON.stringify(auditRow())).not.toContain('cus_1');
  });

  it('a context without an actor audits as the payments system actor', async () => {
    h.results.push([{ id: 'd1' }], [{ id: 7 }]);
    await recordHold(hold, { logger: AUDIT.logger });
    expect(auditRow()).toMatchObject({ actor: 'system', actorLabel: 'payments' });
  });

  it('an insert that conflicted writes no audit row', async () => {
    h.results.push([{ id: 'd1' }], [], [], []);
    await recordHold(hold, AUDIT);
    await recordGuestHold(
      {
        sessionId: 's1',
        sitePaymentConfigId: null,
        provider: 'stripe',
        paymentId: 'pi_1',
        currency: 'EUR',
        preAuthAmountCents: 5000,
      },
      AUDIT,
    );
    await recordTerminalSettlement(
      { sessionId: 's1', driverId: null, currency: 'EUR', capturedCents: 100 },
      AUDIT,
    );
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  it('recordFailedHold audits failed with the reason', async () => {
    h.results.push([{ id: 8 }]);
    await recordFailedHold(
      {
        sessionId: 's1',
        driverId: 'd1',
        sitePaymentConfigId: null,
        provider: 'stripe',
        customerId: 'cus_1',
        methodId: 'pm_1',
        source: 'web_portal',
        currency: 'EUR',
        preAuthAmountCents: null,
        reason: 'declined',
      },
      AUDIT,
    );
    expect(auditRow()).toMatchObject({
      entityId: '8',
      action: 'failed',
      before: null,
      after: { status: 'failed', failureReason: 'declined' },
    });
  });

  it('recordGuestHold audits pre_authorized as a guest payment', async () => {
    h.results.push([{ id: 9 }]);
    await recordGuestHold(
      {
        sessionId: 's1',
        sitePaymentConfigId: null,
        provider: 'stripe',
        paymentId: 'pi_1',
        currency: 'EUR',
        preAuthAmountCents: 5000,
      },
      AUDIT,
    );
    expect(auditRow()).toMatchObject({
      entityId: '9',
      action: 'pre_authorized',
      after: { status: 'pre_authorized', paymentSource: 'guest' },
    });
  });

  it('recordTerminalSettlement audits captured', async () => {
    h.results.push([{ id: 10 }]);
    await recordTerminalSettlement(
      { sessionId: 's1', driverId: null, currency: 'EUR', capturedCents: 1234 },
      AUDIT,
    );
    expect(auditRow()).toMatchObject({
      entityId: '10',
      action: 'captured',
      after: { status: 'captured', paymentSource: 'ocpp_terminal', capturedAmountCents: 1234 },
    });
  });

  it('recordPendingCharge audits created with the fee amount', async () => {
    h.results.push([{ id: 11 }]);
    await recordPendingCharge(
      {
        chargeType: 'reservation_cancellation',
        reservationId: 'r1',
        driverId: 'd1',
        sitePaymentConfigId: null,
        provider: 'stripe',
        customerId: 'cus_1',
        methodId: 'pm_1',
        currency: 'EUR',
        taxRate: 0.19,
        feeRequest: { grossCents: 357, platformFeePercent: 0, payoutAccountId: null },
      },
      AUDIT,
    );
    expect(auditRow()).toMatchObject({
      entityId: '11',
      action: 'created',
      before: null,
      after: { status: 'pending', reservationId: 'r1', amountCents: 357 },
    });
  });

  it('markCaptured audits captured from pre_authorized', async () => {
    h.results.push([{ id: 1, refunds: [] }]);
    await markCaptured(1, { capturedCents: 1200, failureReason: null, pendingRef: 'CAP1' }, AUDIT);
    expect(auditRow()).toMatchObject({
      entityId: '1',
      action: 'captured',
      ...OPERATOR,
      before: { status: 'pre_authorized' },
      after: { status: 'captured', capturedAmountCents: 1200, pendingOperation: 'capture' },
    });
  });

  it('guarded updates that changed no row write no audit row', async () => {
    await markCaptured(1, { capturedCents: 1, failureReason: null }, AUDIT);
    await markCancelled(1, {}, AUDIT);
    await markHoldFailed(1, 'x', AUDIT);
    await markChargeCaptured(1, { provider: 'stripe', paymentId: 'pi', amountCents: 1 }, AUDIT);
    await markChargeFailed(1, 'x', AUDIT);
    await markOpenPaymentFailed(1, 'x', 'pending', AUDIT);
    await failPendingCapture(1, 'CAP1', 'x', AUDIT);
    await markTopUpCharged(
      1,
      {
        key: 'k',
        capturedCents: 1,
        actorUserId: null,
        actionReason: 'r',
        topUp: { paymentId: 'pi', amountCents: 1 },
        previousCapturedCents: 0,
      },
      AUDIT,
    );
    await correctFailedPayment(1, { capturedCents: 1 }, AUDIT);
    await reopenFailedHold(1, AUDIT);
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  it('markCancelled audits cancelled with the uncollected reason', async () => {
    h.results.push([{ id: 2 }]);
    await markCancelled(2, { pendingRef: null, failureReason: 'below minimum' }, AUDIT);
    expect(auditRow()).toMatchObject({
      entityId: '2',
      action: 'cancelled',
      before: { status: 'pre_authorized' },
      after: { status: 'cancelled', capturedAmountCents: 0, failureReason: 'below minimum' },
    });
  });

  it('markHoldFailed audits failed from pre_authorized', async () => {
    h.results.push([{ id: 3 }]);
    await markHoldFailed(3, 'declined', AUDIT);
    expect(auditRow()).toMatchObject({
      action: 'failed',
      before: { status: 'pre_authorized' },
      after: { status: 'failed', failureReason: 'declined' },
    });
  });

  it('markOpenPaymentFailed audits failed from the status the caller read', async () => {
    h.results.push([{ id: 6 }]);
    await markOpenPaymentFailed(6, 'webhook', 'pending', AUDIT);
    expect(auditRow()).toMatchObject({
      entityId: '6',
      action: 'failed',
      before: { status: 'pending' },
      after: { status: 'failed', failureReason: 'webhook' },
    });
  });

  it('failPendingCapture audits failed from captured', async () => {
    const captured = {
      id: 4,
      status: 'captured',
      providerPaymentId: 'PSP1',
      pendingOperationRef: 'CAP1',
      capturedAmountCents: 1200,
      refundedAmountCents: 0,
      providerRefunds: [],
    };
    h.results.push([captured], [{ ...captured, status: 'failed', failureReason: 'cap' }]);
    await failPendingCapture(4, 'CAP1', 'cap', AUDIT);
    expect(auditRow()).toMatchObject({
      entityId: '4',
      action: 'failed',
      before: { status: 'captured', capturedAmountCents: 1200 },
      after: { status: 'failed', failureReason: 'cap' },
    });
  });

  it('markAuthorisationEnded audits only the move out of the hold', async () => {
    h.results.push([{ id: 5 }]);
    await markAuthorisationEnded(5, 'Adyen authorisation expired', AUDIT);
    expect(auditRow()).toMatchObject({
      action: 'cancelled',
      before: { status: 'pre_authorized' },
      notes: 'Adyen authorisation expired',
    });

    h.writeAudit.mockClear();
    h.results.push([], [{ id: 5 }]);
    expect(await markAuthorisationEnded(5, 'x', AUDIT)).toBe(true);
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  it('markChargeCaptured and markChargeFailed audit from pending', async () => {
    h.results.push([{ id: 12 }], [{ id: 13 }]);
    await markChargeCaptured(12, { provider: 'stripe', paymentId: 'pi', amountCents: 357 }, AUDIT);
    await markChargeFailed(13, 'declined', AUDIT);
    expect(auditRow(0)).toMatchObject({
      entityId: '12',
      action: 'captured',
      before: { status: 'pending' },
      after: { status: 'captured', capturedAmountCents: 357 },
    });
    expect(auditRow(1)).toMatchObject({
      entityId: '13',
      action: 'failed',
      before: { status: 'pending' },
      after: { status: 'failed', failureReason: 'declined' },
    });
  });

  it('markTopUpCharged audits captured with the old and new captured totals', async () => {
    h.results.push([{ id: 9, status: 'captured', capturedAmountCents: 6000 }]);
    await markTopUpCharged(
      9,
      {
        key: 'topup_1',
        capturedCents: 6000,
        actorUserId: 'u1',
        actionReason: 'Shortfall retried',
        topUp: { paymentId: 'pi_retry', amountCents: 1000 },
        previousCapturedCents: 5000,
      },
      AUDIT,
    );
    expect(auditRow()).toMatchObject({
      entityId: '9',
      action: 'captured',
      before: { status: 'captured', capturedAmountCents: 5000 },
      after: { status: 'captured', capturedAmountCents: 6000, topUpCents: 1000 },
      notes: 'Shortfall retried',
    });
  });

  const lockedRow = {
    id: 9,
    status: 'captured',
    openCall: null,
    updatedAt: new Date('2026-10-01T00:00:00Z'),
    providerPaymentId: 'PSP1',
    capturedAmountCents: 2000,
    refundedAmountCents: 0,
    metadata: null,
    providerRefunds: [
      {
        refundId: 'RF1',
        paymentId: 'PSP1',
        amountCents: 500,
        state: 'pending',
        requestedAt: '2026-10-01T00:00:00.000Z',
      },
    ],
  };

  it.each([
    [
      'a confirmed refund',
      lockedRow,
      { state: 'succeeded' as const, reason: null },
      { status: 'partially_refunded', refundedAmountCents: 500 },
      'Refund RF1 confirmed by the provider',
    ],
    [
      'a refund the bank returned',
      {
        ...lockedRow,
        status: 'partially_refunded',
        refundedAmountCents: 500,
        providerRefunds: [{ ...lockedRow.providerRefunds[0], state: 'succeeded' }],
      },
      { state: 'failed' as const, reason: null },
      { status: 'captured', refundedAmountCents: 0 },
      'Refund RF1 failed at the provider after it was done',
    ],
    [
      'a refund an operator made',
      { ...lockedRow, providerRefunds: [] },
      { state: 'succeeded' as const, reason: 'Goodwill' },
      { status: 'partially_refunded', refundedAmountCents: 500 },
      '5.00 EUR refunded, reason: Goodwill',
    ],
  ])('recordRefunds audits %s', async (_name, row, { state, reason }, after, notes) => {
    h.results.push([{ id: 9, currency: 'EUR', ...after }]);
    await inPaymentTransaction(AUDIT, (tx, audit) =>
      recordRefunds(
        tx,
        row as never,
        {
          refunds: [{ refundId: 'RF1', paymentId: 'PSP1', amountCents: 500, state }],
          actionReason: reason,
        },
        audit,
      ),
    );
    const { status, refundedAmountCents } = row;
    expect(auditRow()).toMatchObject({
      entityId: '9',
      action: after.status,
      before: { status, refundedAmountCents },
      after,
      notes,
    });
  });

  it('recordRefunds of a failed refund writes no audit row', async () => {
    h.results.push([{ id: 9, status: 'captured', refundedAmountCents: 0 }]);
    await inPaymentTransaction(AUDIT, (tx, audit) =>
      recordRefunds(
        tx,
        lockedRow as never,
        { refunds: [{ refundId: 'RF1', paymentId: 'PSP1', amountCents: 500, state: 'failed' }] },
        audit,
      ),
    );
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  describe('claimRebillRecord', () => {
    const request = {
      provider: 'stripe' as const,
      customerId: 'cus_1',
      methodId: 'pm_1',
      grossCents: 1190,
      currency: 'EUR',
      feeTaxRate: 0.19,
      platformFeePercent: 10,
      payoutAccountId: 'acct_1',
    };
    const input = { sessionId: 's1', driverId: 'd1', sitePaymentConfigId: 3, request };
    const held = [{ id: 's1' }];
    const cancelledHold = {
      id: 7,
      status: 'cancelled',
      provider: 'stripe',
      providerPaymentId: 'pi_hold',
      capturedAmountCents: 0,
      refundedAmountCents: 0,
      pendingOperation: null,
      providerRefunds: [],
      failureReason: null,
      metadata: null,
    };

    it('audits a new re-bill record as created', async () => {
      h.results.push(held, [], [{ id: 11 }]);
      await claimRebillRecord(input, AUDIT);
      expect(auditRow()).toMatchObject({
        entityId: '11',
        action: 'created',
        before: null,
        after: { status: 'pending', sessionId: 's1', amountCents: 1190 },
        notes: 'Session re-bill charge',
      });
    });

    it('audits the take-over of a given-up hold as created with its old status', async () => {
      h.results.push(held, [cancelledHold], [{ id: 7 }]);
      await claimRebillRecord(input, AUDIT);
      expect(auditRow()).toMatchObject({
        entityId: '7',
        action: 'created',
        before: { status: 'cancelled', provider: 'stripe' },
        after: { status: 'pending' },
      });
    });

    it('writes no audit row for a resumed claim', async () => {
      const marked = {
        ...cancelledHold,
        status: 'pending',
        providerPaymentId: null,
        metadata: { rebill: { requestedAt: new Date().toISOString(), request } },
      };
      h.results.push(held, [marked]);
      expect(await claimRebillRecord(input, AUDIT)).toMatchObject({ resumed: true });
      expect(h.writeAudit).not.toHaveBeenCalled();
    });
  });
});

describe('inPaymentTransaction: the notes follow the commit', () => {
  const pending = {
    id: 9,
    status: 'captured',
    capturedAmountCents: 1500,
    refundedAmountCents: 0,
    currency: 'EUR',
    providerPaymentId: 'PSP1',
    pendingOperation: 'capture',
    pendingOperationRef: 'CAP1',
    providerRefunds: [{ refundId: 'RF1', paymentId: 'PSP1', amountCents: 500, state: 'succeeded' }],
    openCall: null,
    metadata: null,
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  };
  let events: string[] = [];

  /** The next transaction, which ends with `end`; the notes and the end are listed in order. */
  function nextTransaction(end: 'commit' | 'rollback'): void {
    h.transaction.mockImplementationOnce(async (fn) => {
      const result = await fn(h.db);
      events.push(end);
      if (end === 'rollback') throw new Error('connection lost');
      return result;
    });
  }

  beforeEach(() => {
    events = [];
    h.writeAudit.mockReset().mockImplementation((_table: unknown, row: { action: string }) => {
      events.push(row.action);
      return Promise.resolve();
    });
  });
  afterEach(() => {
    h.writeAudit.mockReset();
  });

  const captured = {
    sessionId: 's1',
    driverId: null,
    provider: 'viva',
    providerTxnRef: 'T1',
    currency: 'EUR',
    authorizedCents: 2000,
    capturedCents: 1500,
    status: 'captured' as const,
  };

  it('writes the notes in the order of the changes, after the commit, with the calling actor', async () => {
    h.results.push(
      [{ id: 4 }],
      [{ id: 9, status: 'partially_refunded', refundedAmountCents: 500 }],
    );
    nextTransaction('commit');
    const id = await inPaymentTransaction(AUDIT, async (tx, audit) => {
      const record = await recordTerminalCapture(captured, audit, tx);
      await recordRefunds(tx, pending as never, { refunds: [] }, audit);
      expect(events).toEqual([]);
      return record.id;
    });
    expect(id).toBe(4);
    expect(events).toEqual(['commit', 'captured', 'partially_refunded']);
    expect(h.writeAudit.mock.calls[0]?.[1]).toMatchObject({ entityId: '4', actorUserId: 'u1' });
  });

  it('writes no note when the transaction rolls back, and logs what it dropped', async () => {
    h.results.push([{ id: 4 }]);
    nextTransaction('rollback');
    const warn = vi.fn();
    const audit = { ...AUDIT, logger: { ...AUDIT.logger, warn } };
    await expect(
      inPaymentTransaction(audit, (tx, audit) => recordTerminalCapture(captured, audit, tx)),
    ).rejects.toThrow('connection lost');
    expect(events).toEqual(['rollback']);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      {
        err: expect.objectContaining({ message: 'connection lost' }),
        notes: [{ recordId: 4, action: 'captured', at: expect.any(Date) }],
      },
      'Payment transaction failed, its audit notes are dropped',
    );
  });

  it('keeps the time of the change: the note of a later one may be stored first', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-29T10:00:00Z'), toFake: ['Date'] });
    try {
      h.results.push([{ id: 4 }]);
      let commit = (): void => undefined;
      let answer = (): void => undefined;
      const committed = new Promise<void>((resolve) => (commit = resolve));
      const answered = new Promise<void>((resolve) => (answer = resolve));
      h.transaction.mockImplementationOnce(async (fn) => {
        const result = await fn(h.db);
        // The lock is free, the answer to the commit is on its way.
        commit();
        await answered;
        return result;
      });
      const first = inPaymentTransaction(AUDIT, (tx, audit) =>
        recordTerminalCapture(captured, audit, tx),
      );
      await committed;

      vi.setSystemTime(new Date('2026-12-29T10:00:01Z'));
      h.results.push([{ id: 9, status: 'partially_refunded', refundedAmountCents: 500 }]);
      nextTransaction('commit');
      await inPaymentTransaction(AUDIT, (tx, audit) =>
        recordRefunds(tx, pending as never, { refunds: [] }, audit),
      );
      vi.setSystemTime(new Date('2026-12-29T10:00:02Z'));
      answer();
      await first;

      const stored = h.writeAudit.mock.calls.map((call) => call[1] as { action: string; at: Date });
      expect(stored.map(({ action, at }) => [action, at.toISOString()])).toEqual([
        ['partially_refunded', '2026-12-29T10:00:01.000Z'],
        ['captured', '2026-12-29T10:00:00.000Z'],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [
      'countRefunds',
      () => countRefunds(9, AUDIT),
      [[pending], [{ ...pending, status: 'partially_refunded', refundedAmountCents: 500 }]],
      'partially_refunded',
    ],
    [
      'failPendingCapture',
      () => failPendingCapture(9, 'CAP1', 'REFUSED', AUDIT),
      [[{ ...pending, providerRefunds: [] }], [{ ...pending, status: 'failed' }]],
      'failed',
    ],
  ])('%s writes its note after its own commit, and none on a rollback', async (...row) => {
    const [, run, results, action] = row;
    h.results.push(...results);
    nextTransaction('commit');
    await run();
    expect(events).toEqual(['commit', action]);

    events = [];
    h.results.push(...results);
    nextTransaction('rollback');
    await expect(run()).rejects.toThrow('connection lost');
    expect(events).toEqual(['rollback']);
  });

  it('refuses at compile time a writer in a transaction without the notes of that transaction', () => {
    const inside = (tx: never): void => {
      // @ts-expect-error the context must come from inPaymentTransaction
      void recordTerminalCapture(captured, AUDIT, tx);
      // @ts-expect-error the context must come from inPaymentTransaction
      void recordRefunds(tx, pending as never, { refunds: [] }, AUDIT);
    };
    expect(inside).toBeTypeOf('function');
  });
});
