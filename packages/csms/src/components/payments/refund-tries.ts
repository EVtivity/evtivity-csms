// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isAnswerLost, isFirstTrySaved } from '@/lib/answer-lost';
import { getApiErrorCode } from '@/lib/api';

/** What a refund asks for: a session of a support case, or a session or fee with its reason. */
export interface RefundBody {
  amountCents: number;
  reason?: string;
  sessionId?: string;
  acceptUnusableCard?: true;
}

/** One try of a refund: the payment, the values of the form when it was sent, and the body. */
export interface RefundTry {
  payment: string;
  form: string;
  body: RefundBody & { requestId: string };
}

interface PaymentTries {
  requestId: string;
  /** The tries whose answer was lost: one of them may have been refunded. */
  lost: readonly RefundTry[];
  /** The API said that an earlier try is saved, and the page showed it. */
  told: boolean;
}

/** The payment provider refused: the refund of this id is over. Every other refusal began none. */
const REFUSED = new Set(['REFUND_REFUSED', 'REFUND_PARTLY_REFUSED']);

/** Payments remembered at most. */
const MAX_PAYMENTS = 200;

/**
 * What the CSMS remembers of its refunds, so a second press after a lost answer never refunds
 * twice. It outlives the window, the tab and the page (`refundTries`). `payment` is the path of
 * the refund, `values` is what the person entered.
 */
export class RefundTries {
  private readonly payments = new Map<string, PaymentTries>();

  /** Forgets everything: another person signs in. */
  clear(): void {
    this.payments.clear();
  }

  /** Drops the oldest payment, one without a lost answer first. */
  private makeRoom(): void {
    if (this.payments.size < MAX_PAYMENTS) return;
    const all = [...this.payments];
    const oldest = all.find(([, tries]) => tries.lost.length === 0) ?? all[0];
    if (oldest != null) this.payments.delete(oldest[0]);
  }

  private of(payment: string): PaymentTries {
    let tries = this.payments.get(payment);
    if (tries == null) {
      tries = { requestId: crypto.randomUUID(), lost: [], told: false };
      this.makeRoom();
      this.payments.set(payment, tries);
    }
    return tries;
  }

  private lostTry(payment: string, values: readonly unknown[]): RefundTry | undefined {
    const form = JSON.stringify(values);
    return this.of(payment).lost.find((sent) => sent.form === form);
  }

  /** The next try repeats a lost one, so what is left of the payment no longer matters. */
  repeats(payment: string, values: readonly unknown[]): boolean {
    return this.lostTry(payment, values) != null;
  }

  /**
   * The next try: the lost one with these values, else a new one. Other values after a lost answer
   * carry the same id, so the API refuses them when the first try was refunded.
   */
  next(payment: string, values: readonly unknown[], body: RefundBody): RefundTry {
    return (
      this.lostTry(payment, values) ?? {
        payment,
        form: JSON.stringify(values),
        body: { ...body, requestId: this.of(payment).requestId },
      }
    );
  }

  /** Call it with every failed try. */
  failed(error: unknown, sent: RefundTry): void {
    const tries = this.of(sent.payment);
    const others = tries.lost.filter((other) => other.form !== sent.form);
    if (isAnswerLost(error)) {
      tries.lost = [...others, sent];
      tries.requestId = sent.body.requestId;
    } else if (isFirstTrySaved(error)) tries.told = true;
    else if (REFUSED.has(getApiErrorCode(error) ?? '')) {
      tries.lost = others;
      tries.requestId = crypto.randomUUID();
    }
  }

  /** Call it after a refund: the same values again are a new refund that is wanted. */
  succeeded(sent: RefundTry): void {
    this.payments.delete(sent.payment);
  }

  /** Call it when the window closes. Who read that a try is saved starts anew. */
  closed(payment: string): void {
    if (this.of(payment).told) this.payments.delete(payment);
  }
}

/** The refunds of every page that offers one. Cleared at sign-out (`lib/auth.ts`). */
export const refundTries = new RefundTries();
