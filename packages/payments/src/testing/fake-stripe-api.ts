// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Test helper: the part of the Stripe API that moves money, as Stripe behaves
// when answers get lost. It keeps an idempotency key for 24 hours, answers a
// repeat with the stored result (a stored 500 too), refuses a key that comes
// back with other parameters, and lets a hold be captured or canceled once. A
// test can lose an answer before or after Stripe did the work, take Stripe
// down, and move the clock. Ids count up, so a second charge is seen as one.

const DAY_MS = 24 * 3_600_000;

/** What happens to the next call of a method. */
export type StripeFault =
  /** Stripe does the work, its answer never arrives. */
  | 'lose_answer'
  /** The request never arrives. */
  | 'lose_request'
  /** Stripe does the work and answers 500, which it stores for the key. */
  | 'error_after'
  /** Stripe does nothing and answers 500, which it stores for the key. */
  | 'error_before'
  /** The card is declined, which Stripe stores for the key. */
  | 'decline'
  /** The API key is refused: Stripe never looks at the request. */
  | 'bad_key'
  /** The process dies before the request arrives: the call never returns. */
  | 'crash_before'
  /** The process dies after Stripe did the work: the call never returns. */
  | 'crash_after';

export type StripeMethod = 'create' | 'capture' | 'cancel' | 'refund' | 'read';

export interface FakeStripeIntent {
  id: string;
  status: 'requires_capture' | 'succeeded' | 'canceled';
  amount: number;
  amount_capturable: number;
  amount_received: number;
  currency: string;
  customer: string;
  payment_method: string;
  description: string | null;
  metadata: Record<string, string>;
  created: number;
  transfer_data: null;
  on_behalf_of: null;
  application_fee_amount: null;
}

export interface FakeStripeRefund {
  id: string;
  payment_intent: string;
  amount: number;
  status: 'succeeded' | 'pending' | 'failed';
  failure_reason: string | null;
  created: number;
  metadata: Record<string, string>;
}

export interface FakeStripeCall {
  method: StripeMethod;
  key: string | null;
  params: unknown;
}

type StoredAnswer = { params: string; at: number } & ({ result: unknown } | { error: Error });

function stripeError(type: string, message: string, extra: object = {}): Error {
  return Object.assign(new Error(message), { type, ...extra });
}

const connectionLost = (): Error =>
  stripeError('StripeConnectionError', 'An error occurred with our connection to Stripe.');
const serverError = (): Error => stripeError('StripeAPIError', 'An unknown error occurred');

export class FakeStripeApi {
  now = Date.now();
  /** Every call fails without reaching Stripe. */
  down = false;
  /** The secret key of another Stripe account: it knows no customer and no payment of this one. */
  otherAccount = false;
  /** The status the next refunds are made with. */
  refundStatus: FakeStripeRefund['status'] = 'succeeded';
  readonly intents = new Map<string, FakeStripeIntent>();
  readonly refunds: FakeStripeRefund[] = [];
  readonly calls: FakeStripeCall[] = [];
  /** Runs after Stripe did the work and before it answers (a webhook that is faster than the answer). */
  beforeAnswer: ((method: StripeMethod) => Promise<void>) | null = null;
  private readonly keys = new Map<string, StoredAnswer>();
  private readonly faults: Array<{ method: StripeMethod; fault: StripeFault }> = [];
  private seq = 0;

  /** Queues faults for the next calls of a method, in order. */
  fail(method: StripeMethod, ...faults: StripeFault[]): void {
    for (const fault of faults) this.faults.push({ method, fault });
  }

  clearFaults(): void {
    this.faults.length = 0;
  }

  hours(count: number): void {
    this.now += count * 3_600_000;
  }

  /** A hold already placed on a customer's saved card. */
  hold(id: string, amount: number, currency = 'eur'): FakeStripeIntent {
    const intent = this.newIntent({
      amount,
      currency,
      customer: `cus_${id}`,
      payment_method: `pm_${id}`,
    });
    this.intents.delete(intent.id);
    intent.id = id;
    this.intents.set(id, intent);
    return intent;
  }

  /** What Stripe refunded on a payment, as its `charge.refunded` webhook reports it. */
  refundedOn(paymentId: string): number {
    return this.refunds
      .filter((r) => r.payment_intent === paymentId && r.status !== 'failed')
      .reduce((sum, r) => sum + r.amount, 0);
  }

  /** A refund somebody makes in the Stripe dashboard. */
  dashboardRefund(paymentId: string, amount: number): void {
    this.checkRefundable(paymentId, amount);
    this.refunds.push({
      id: `re_dashboard_${String(++this.seq)}`,
      payment_intent: paymentId,
      amount,
      status: 'succeeded',
      failure_reason: null,
      created: Math.floor(this.now / 1000),
      metadata: {},
    });
  }

  private checkRefundable(paymentId: string, amount: number): void {
    if (this.refundedOn(paymentId) + amount > this.intent(paymentId).amount_received) {
      throw stripeError(
        'StripeInvalidRequestError',
        'Refund amount is greater than unrefunded amount on charge',
      );
    }
  }

  /** What the customer of a hold paid, refunds taken off. */
  paidBy(customer: string): number {
    let cents = 0;
    for (const intent of this.intents.values()) {
      if (intent.customer === customer) cents += intent.amount_received;
    }
    for (const refund of this.refunds) {
      if (refund.status === 'failed') continue;
      if (this.intents.get(refund.payment_intent)?.customer === customer) cents -= refund.amount;
    }
    return cents;
  }

  private newIntent(
    params: Partial<FakeStripeIntent> & { amount: number; currency: string },
  ): FakeStripeIntent {
    const id = `pi_fake_${String(++this.seq)}`;
    const intent: FakeStripeIntent = {
      id,
      status: 'requires_capture',
      amount: params.amount,
      amount_capturable: params.amount,
      amount_received: 0,
      currency: params.currency,
      customer: params.customer ?? '',
      payment_method: params.payment_method ?? '',
      description: params.description ?? null,
      metadata: params.metadata ?? {},
      created: Math.floor(this.now / 1000),
      transfer_data: null,
      on_behalf_of: null,
      application_fee_amount: null,
    };
    this.intents.set(id, intent);
    return intent;
  }

  private intent(id: string): FakeStripeIntent {
    const intent = this.intents.get(id);
    if (intent == null) {
      throw stripeError('StripeInvalidRequestError', `No such payment_intent: '${id}'`, {
        code: 'resource_missing',
      });
    }
    return intent;
  }

  private async call<T>(
    method: StripeMethod,
    params: unknown,
    options: { idempotencyKey?: string } | undefined,
    work: () => T,
  ): Promise<T> {
    const key = options?.idempotencyKey ?? null;
    this.calls.push({ method, key, params });
    if (this.down) throw connectionLost();
    if (this.otherAccount) {
      throw stripeError('StripeInvalidRequestError', 'No such customer or payment', {
        code: 'resource_missing',
      });
    }
    const index = this.faults.findIndex((f) => f.method === method);
    const fault = index === -1 ? null : this.faults.splice(index, 1)[0]?.fault;
    if (fault === 'lose_request') throw connectionLost();
    if (fault === 'crash_before') return this.crash();
    if (fault === 'bad_key') throw stripeError('StripeAuthenticationError', 'Invalid API Key');
    const sent = JSON.stringify(params);
    const stored = key == null ? undefined : this.keys.get(key);
    if (stored != null && this.now - stored.at < DAY_MS) {
      if (stored.params !== sent) {
        throw stripeError(
          'StripeIdempotencyError',
          'Keys for idempotent requests can only be used with the same parameters they were first used with.',
        );
      }
      if (fault === 'lose_answer') throw connectionLost();
      if ('error' in stored) throw stored.error;
      return stored.result as T;
    }
    const keep = (answer: { result: unknown } | { error: Error }): void => {
      if (key != null) this.keys.set(key, { params: sent, at: this.now, ...answer });
    };
    if (fault === 'error_before') {
      const error = serverError();
      keep({ error });
      throw error;
    }
    if (fault === 'decline') {
      const error = stripeError('StripeCardError', 'Your card was declined.', {
        decline_code: 'generic_decline',
      });
      keep({ error });
      throw error;
    }
    const result = work();
    if (fault === 'error_after') {
      const error = serverError();
      keep({ error });
      throw error;
    }
    keep({ result });
    if (fault === 'crash_after') return this.crash();
    if (this.beforeAnswer != null) await this.beforeAnswer(method);
    if (fault === 'lose_answer') throw connectionLost();
    return result;
  }

  /** Called when a `crash_*` fault strikes. */
  onCrash: () => void = () => undefined;

  private crash(): Promise<never> {
    this.onCrash();
    return new Promise(() => undefined);
  }

  private notOpen(intent: FakeStripeIntent, action: string): Error {
    return stripeError(
      'StripeInvalidRequestError',
      `This PaymentIntent could not be ${action} because it has a status of ${intent.status}.`,
      { code: 'payment_intent_unexpected_state' },
    );
  }

  /**
   * The client for `new StripePaymentProvider({ client })`. The provider is not
   * built here: this module is loaded while the golden tests mock `stripe`.
   */
  client() {
    type Options = { idempotencyKey?: string };
    const since = (created: { gte?: number } | undefined) => created?.gte ?? 0;
    return {
      paymentIntents: {
        retrieve: (id: string) =>
          this.call('read', { id }, undefined, () => ({ ...this.intent(id) })),
        create: (
          params: {
            amount: number;
            currency: string;
            customer: string;
            payment_method: string;
            capture_method?: string;
            description?: string;
            metadata?: Record<string, string>;
          },
          options?: Options,
        ) =>
          this.call('create', params, options, () => {
            const intent = this.newIntent(params);
            if (params.capture_method !== 'manual') {
              intent.status = 'succeeded';
              intent.amount_received = intent.amount;
              intent.amount_capturable = 0;
            }
            return { ...intent };
          }),
        capture: (id: string, params: { amount_to_capture: number }, options?: Options) =>
          this.call('capture', { id, ...params }, options, () => {
            const intent = this.intent(id);
            if (intent.status !== 'requires_capture') throw this.notOpen(intent, 'captured');
            intent.status = 'succeeded';
            intent.amount_received = params.amount_to_capture;
            intent.amount_capturable = 0;
            return { ...intent };
          }),
        cancel: (id: string, params: object, options?: Options) =>
          this.call('cancel', { id, ...params }, options, () => {
            const intent = this.intent(id);
            if (intent.status !== 'requires_capture') throw this.notOpen(intent, 'canceled');
            intent.status = 'canceled';
            intent.amount_capturable = 0;
            return { ...intent };
          }),
        list: (params: { customer: string; created?: { gte?: number } }) =>
          this.call('read', params, undefined, () => ({
            has_more: false,
            data: [...this.intents.values()]
              .filter((i) => i.customer === params.customer && i.created >= since(params.created))
              .reverse()
              .map((i) => ({ ...i })),
          })),
      },
      refunds: {
        create: (
          params: { payment_intent: string; amount: number; metadata?: Record<string, string> },
          options?: Options,
        ) =>
          this.call('refund', params, options, () => {
            this.checkRefundable(params.payment_intent, params.amount);
            const refund: FakeStripeRefund = {
              id: `re_fake_${String(++this.seq)}`,
              payment_intent: this.intent(params.payment_intent).id,
              amount: params.amount,
              status: this.refundStatus,
              failure_reason: this.refundStatus === 'failed' ? 'declined' : null,
              created: Math.floor(this.now / 1000),
              metadata: params.metadata ?? {},
            };
            this.refunds.push(refund);
            return { ...refund };
          }),
        retrieve: (id: string) =>
          this.call('read', { id }, undefined, () => {
            const refund = this.refunds.find((r) => r.id === id);
            if (refund == null) throw stripeError('StripeInvalidRequestError', 'No such refund');
            return { ...refund };
          }),
        list: (params: { payment_intent: string; created?: { gte?: number } }) =>
          this.call('read', params, undefined, () => ({
            has_more: false,
            data: this.refunds
              .filter(
                (r) =>
                  r.payment_intent === params.payment_intent && r.created >= since(params.created),
              )
              .map((r) => ({ ...r })),
          })),
      },
    };
  }
}
