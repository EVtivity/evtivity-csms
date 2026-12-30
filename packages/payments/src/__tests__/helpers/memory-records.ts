// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { OpenPaymentCall, PendingPaymentOperation } from '@evtivity/database';
import type { HoldRecordInput, PaymentRecord } from '../../payment-records.js';
import type { TopUpCharge } from '../../top-ups.js';
import type { PaymentStatus } from '../../types.js';
import { paymentTransactionOf } from './payment-tx.js';
import { recordedRefunds } from './refund-state.js';

/** The `metadata.topUps` append of payment-records.ts (skips a listed payment). */
function appendTopUp(
  metadata: unknown,
  topUp: { paymentId: string; amountCents: number },
): Record<string, unknown> {
  const base = { ...((metadata as Record<string, unknown> | null) ?? {}) };
  const list = Array.isArray(base['topUps']) ? (base['topUps'] as TopUpCharge[]) : [];
  if (list.some((t) => t.paymentId === topUp.paymentId)) return base;
  return { ...base, topUps: [...list, { ...topUp, refundedCents: 0 }] };
}

/**
 * An in-memory stand-in for `payment-records.ts` for tests that run the
 * session and refund services against a real provider without a database.
 * It keeps the same from-state guards (P5) and the unique hold per session.
 */
const rows = new Map<number, PaymentRecord>();
// Record ids never reach a provider: idempotency keys are built from provider
// payment ids and session ids (`idempotency-keys.ts`).
let nextId = 1;
let failCapturedUpdate = false;

function bySession(sessionId: string): PaymentRecord | null {
  for (const row of rows.values()) if (row.sessionId === sessionId) return row;
  return null;
}

const NO_PENDING = {
  pendingOperation: null,
  pendingOperationRef: null,
  pendingOperationAt: null,
  openCall: null,
};

/** The pending operation columns of an async result (payment-records.ts); none for a confirmed one. */
function pending(operation: PendingPaymentOperation, ref: string | null): Partial<PaymentRecord> {
  if (ref == null) return NO_PENDING;
  return {
    ...NO_PENDING,
    pendingOperation: operation,
    pendingOperationRef: ref,
    pendingOperationAt: new Date(),
  };
}

function move(
  id: number,
  from: PaymentStatus[],
  changes: Partial<PaymentRecord>,
): PaymentRecord | null {
  const row = rows.get(id);
  if (row == null || !from.includes(row.status)) return null;
  const next = { ...row, ...changes, updatedAt: new Date() };
  rows.set(id, next);
  return next;
}

/** Changes a row whatever its status. */
function change(id: number, changes: Partial<PaymentRecord>): PaymentRecord | null {
  const row = rows.get(id);
  return row == null ? null : move(id, [row.status], changes);
}

function insert(
  input: Omit<HoldRecordInput, 'paymentId'> & {
    paymentId: string | null;
    status: PaymentStatus;
    failureReason?: string | null;
  },
): number | null {
  if (bySession(input.sessionId) != null) return null;
  const id = nextId++;
  rows.set(id, {
    id,
    sessionId: input.sessionId,
    driverId: input.driverId,
    sitePaymentConfigId: input.sitePaymentConfigId,
    invoiceId: null,
    provider: input.provider,
    providerPaymentId: input.paymentId,
    providerCustomerId: input.customerId,
    providerPaymentMethodId: input.methodId,
    paymentSource: input.source,
    currency: input.currency,
    preAuthAmountCents: input.preAuthAmountCents,
    capturedAmountCents: null,
    refundedAmountCents: 0,
    status: input.status,
    failureReason: input.failureReason ?? null,
    lastActorUserId: null,
    lastActionReason: null,
    metadata: null,
    chargeType: 'session',
    reservationId: null,
    taxRate: null,
    pendingOperation: null,
    pendingOperationRef: null,
    pendingOperationAt: null,
    providerRefunds: [],
    providerState: input.providerState ?? null,
    openCall: null,
    operatorTold: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return id;
}

export const records = {
  inPaymentTransaction: paymentTransactionOf((fn) => fn({ tag: 'tx' } as never)),
  recordHold: (input: HoldRecordInput) =>
    Promise.resolve(insert({ ...input, status: 'pre_authorized' })),
  recordFailedHold: (
    input: Omit<HoldRecordInput, 'paymentId' | 'preAuthAmountCents'> & {
      preAuthAmountCents: number | null;
      reason: string;
    },
  ) =>
    Promise.resolve(
      insert({
        ...input,
        paymentId: null,
        preAuthAmountCents: input.preAuthAmountCents ?? 0,
        status: 'failed',
        failureReason: input.reason,
      }),
    ),
  findRecord: (id: number) => Promise.resolve(rows.get(id) ?? null),
  findSessionRecord: (sessionId: string) => Promise.resolve(bySession(sessionId)),
  findSessionHold: (sessionId: string) => {
    const row = bySession(sessionId);
    return Promise.resolve(row?.status === 'pre_authorized' ? row : null);
  },
  markCaptured: (
    id: number,
    input: {
      capturedCents: number;
      failureReason: string | null;
      pendingRef?: string | null;
    },
  ) => {
    if (failCapturedUpdate) {
      failCapturedUpdate = false;
      return Promise.reject(new Error('simulated database failure'));
    }
    const row = rows.get(id);
    const open = row?.openCall?.operation === 'capture' ? row.openCall : null;
    return Promise.resolve(
      move(id, ['pre_authorized'], {
        status: 'captured',
        capturedAmountCents: input.capturedCents,
        failureReason: input.failureReason ?? open?.failureReason ?? null,
        ...(open?.authorizedCents != null ? { preAuthAmountCents: open.authorizedCents } : {}),
        ...pending('capture', input.pendingRef ?? null),
        openCall: open?.next ?? null,
      }) != null,
    );
  },
  markCancelled: (id: number, input: { pendingRef?: string | null }) =>
    Promise.resolve(
      move(id, ['pre_authorized'], {
        status: 'cancelled',
        capturedAmountCents: 0,
        ...pending('cancel', input.pendingRef ?? null),
      }) != null,
    ),
  markHoldFailed: (id: number, reason: string) =>
    Promise.resolve(
      move(id, ['pre_authorized'], { status: 'failed', failureReason: reason, ...NO_PENDING }) !=
        null,
    ),
  markAdjustmentPending: (id: number) => {
    const row = rows.get(id);
    if (row?.pendingOperation != null) return Promise.resolve(false);
    return Promise.resolve(
      move(id, ['pre_authorized'], {
        pendingOperation: 'adjust',
        pendingOperationRef: null,
        pendingOperationAt: new Date(),
      }) != null,
    );
  },
  setAdjustmentRef: (id: number, ref: string) => {
    const row = rows.get(id);
    if (row?.pendingOperation !== 'adjust' || row.pendingOperationRef != null) {
      return Promise.resolve(false);
    }
    return Promise.resolve(move(id, ['pre_authorized'], { pendingOperationRef: ref }) != null);
  },
  clearPendingAdjustment: (id: number) => {
    if (rows.get(id)?.pendingOperation !== 'adjust') return Promise.resolve(false);
    return Promise.resolve(move(id, ['pre_authorized'], NO_PENDING) != null);
  },
  openPaymentCall: (record: PaymentRecord, call: OpenPaymentCall) => {
    const row = rows.get(record.id);
    if (row == null || row.openCall != null) return Promise.resolve(null);
    return Promise.resolve(move(record.id, [record.status], { openCall: call }));
  },
  claimOpenCall: (id: number, key: string) => {
    const row = rows.get(id);
    return Promise.resolve(row?.openCall?.key === key ? row : null);
  },
  dropOpenCall: (id: number) => Promise.resolve(change(id, { openCall: null })),
  leaveHoldToOperator: (id: number) => Promise.resolve(change(id, { openCall: null })),
  touchRecord: () => Promise.resolve(),
  stopOpenCall: (id: number) => Promise.resolve(change(id, {})),
  topUpTries: (row: { metadata: unknown }) =>
    (row.metadata as { topUpTries?: number } | null)?.topUpTries ?? 0,
  markTopUpCharged: (
    id: number,
    input: { capturedCents: number; topUp: { paymentId: string; amountCents: number } },
  ) =>
    Promise.resolve(
      move(id, ['captured', 'partially_refunded', 'refunded'], {
        capturedAmountCents: input.capturedCents,
        failureReason: null,
        openCall: null,
        metadata: appendTopUp(rows.get(id)?.metadata ?? null, input.topUp),
      }),
    ),
  markTopUpDeclined: (id: number, _key: string, reason: string) => {
    const metadata = (rows.get(id)?.metadata as Record<string, unknown> | null) ?? {};
    const tries = typeof metadata['topUpTries'] === 'number' ? metadata['topUpTries'] : 0;
    return Promise.resolve(
      change(id, {
        failureReason: reason,
        openCall: null,
        metadata: { ...metadata, topUpTries: tries + 1 },
      }),
    );
  },
  markShortfallReason: (id: number, reason: string) =>
    Promise.resolve(move(id, ['captured'], { failureReason: reason }) != null),
  settlePrepaidSession: () => Promise.resolve(null),
  lockRecord: (_tx: unknown, id: number) => Promise.resolve(rows.get(id) ?? null),
  lockSessionRecord: (_tx: unknown, sessionId: string) => Promise.resolve(bySession(sessionId)),
  recordRefunds: (
    _tx: unknown,
    locked: PaymentRecord,
    report: Parameters<typeof recordedRefunds>[1],
  ) => {
    const recorded = recordedRefunds(locked, report);
    rows.set(locked.id, recorded.record);
    return Promise.resolve(recorded);
  },
};

export const memoryRecords = {
  bySession,
  /** What a confirming webhook does: the pending operation clears, its reference stays. */
  confirmPending(sessionId: string): void {
    const row = bySession(sessionId);
    if (row != null) {
      rows.set(row.id, { ...row, pendingOperation: null, pendingOperationAt: null });
    }
  },
  /** The next markCaptured throws, as when the provider charged but the database is down. */
  failNextCapturedUpdate(): void {
    failCapturedUpdate = true;
  },
};
