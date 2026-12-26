// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Mock } from 'vitest';
import type { OpenPaymentCall } from '@evtivity/database';
import type { PaymentRecord } from '../../payment-records.js';

type Fn = Mock<(...args: never[]) => unknown>;

/** The writers of `payment-records.ts` a call of `open-calls.ts` goes through, as mocks. */
export interface RecordStateMocks {
  openPaymentCall: Fn;
  findRecord: Fn;
  markCaptured: Fn;
  markCancelled: Fn;
  markHoldFailed: Fn;
  markTopUpCharged: Fn;
  markTopUpDeclined: Fn;
  dropOpenCall: Fn;
  leaveHoldToOperator?: Fn;
  stopOpenCall: Fn;
}

/**
 * Makes the mocked writers keep the record a call was opened on, so a test of
 * a service that mocks `payment-records.ts` sees the record move as the
 * database moves it: the outcome clears the open call, and a recorded capture
 * leaves its top-up open. A test overrides one mock to change one answer.
 */
export function wireRecordState(h: RecordStateMocks): void {
  let stored: PaymentRecord | null = null;
  const set = (changes: Partial<PaymentRecord>): void => {
    if (stored != null) stored = { ...stored, ...changes };
  };
  const call = (): OpenPaymentCall | null => stored?.openCall ?? null;
  const on = (mock: Fn, fn: (...args: never[]) => unknown): void => {
    mock.mockImplementation((...args) => Promise.resolve(fn(...args)));
  };
  on(h.openPaymentCall, (record: PaymentRecord, openCall: OpenPaymentCall) => {
    stored = { ...record, openCall };
    return stored;
  });
  on(h.findRecord, () => stored);
  on(
    h.markCaptured,
    (
      _id: number,
      input: { capturedCents: number; failureReason: string | null; pendingRef?: string | null },
    ) => {
      const open = call();
      const capture = open?.operation === 'capture' ? open : null;
      set({
        status: 'captured',
        capturedAmountCents: input.capturedCents,
        failureReason: input.failureReason ?? capture?.failureReason ?? null,
        preAuthAmountCents: capture?.authorizedCents ?? stored?.preAuthAmountCents ?? null,
        pendingOperation: input.pendingRef != null ? 'capture' : null,
        pendingOperationRef: input.pendingRef ?? null,
        openCall: capture?.next ?? null,
      });
      return true;
    },
  );
  on(
    h.markCancelled,
    (_id: number, input: { pendingRef?: string | null; failureReason?: string | null }) => {
      set({
        status: 'cancelled',
        capturedAmountCents: 0,
        failureReason: input.failureReason ?? null,
        openCall: null,
      });
      return true;
    },
  );
  on(h.markHoldFailed, (_id: number, reason: string) => {
    set({ status: 'failed', failureReason: reason, openCall: null });
    return true;
  });
  on(
    h.markTopUpCharged,
    (
      _id: number,
      input: { capturedCents: number; topUp: { paymentId: string; amountCents: number } },
    ) => {
      set({
        capturedAmountCents: input.capturedCents,
        failureReason: null,
        openCall: null,
        metadata: { topUps: [{ ...input.topUp, refundedCents: 0 }] },
      });
      return stored;
    },
  );
  on(h.markTopUpDeclined, (_id: number, _key: string, reason: string) => {
    set({ failureReason: reason, openCall: null });
    return stored;
  });
  on(h.dropOpenCall, () => {
    set({ openCall: null });
    return stored;
  });
  if (h.leaveHoldToOperator != null) {
    on(h.leaveHoldToOperator, () => {
      set({ openCall: null, metadata: { leftToOperator: {} } });
      return stored;
    });
  }
  on(h.stopOpenCall, () => stored);
}
