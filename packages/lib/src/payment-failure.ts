// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Why a payment failed, read from the reason stored with it. The stored text is written for the
// jobs that read it back (its prefix, amounts in cents); a page shows the kind in its language.

export const PAYMENT_FAILURE_KINDS = [
  /** The bank or the provider refused the credit card. */
  'declined',
  'insufficient_funds',
  'expired',
  /** The bank wants the driver to confirm the charge, which is not possible afterwards. */
  'authentication',
  /** The rest of the cost is less than the provider charges at least. */
  'rest_too_small',
  /** The whole cost is less than the provider charges at least, so the hold was released. */
  'cost_too_small',
  /** A guest has no saved credit card the rest could be charged to. */
  'guest_rest',
  /** A guest session ended with a cost and without a hold. */
  'guest_no_hold',
  /** The provider took another amount than the one it was asked for. */
  'other_amount',
  /** The provider has no such charge. */
  'no_charge',
  /** An operator found at the provider that the charge was never taken. */
  'not_taken',
  /** The hold was not collected, only the charge for the rest of the cost was. */
  'only_top_up',
  /** The provider gave no answer that says what happened. */
  'no_answer',
  /** The company or the site has no finished account to receive payments with. */
  'account_not_ready',
  /** The provider ended the hold: it expired or was cancelled there. */
  'hold_ended',
  /** The provider refused it and gave no reason. */
  'no_reason',
  /** Something else: `words` says what. */
  'other',
] as const;
export type PaymentFailureKind = (typeof PAYMENT_FAILURE_KINDS)[number];

export interface PaymentFailure {
  kind: PaymentFailureKind;
  /** What the payment provider said, without what EVtivity stored around it; null when it said nothing. */
  words: string | null;
}

/** What EVtivity stores around the words of the provider (`topUpDeclinedReason`). */
const TOP_UP_DECLINED =
  /^Top-up declined: (.*?)(?:; shortfall -?\d+c(?: \(last retry [^)]*\))?)?$/s;

/** What EVtivity puts before the reason a webhook gave (`payments/webhooks.ts`). */
const WEBHOOK_PREFIX = /^(?:Stripe|Adyen|Simulated) (?:webhook|capture failed): /;

const OWN_WORDS: readonly [RegExp, PaymentFailureKind][] = [
  [/^Top-up below the provider minimum/, 'rest_too_small'],
  [/^Capture below the provider minimum/, 'cost_too_small'],
  [/^Guest shortfall: hold /, 'guest_rest'],
  [/^Guest shortfall: /, 'guest_no_hold'],
  [/^the provider captured -?\d+c, not the amount asked$/, 'other_amount'],
  [/^the payment provider has no such charge$/, 'no_charge'],
  [/^Not taken at the payment provider, as an operator found there$/, 'not_taken'],
  [/^Only the top-up was collected\./, 'only_top_up'],
  [
    /^(?:The payment provider did not answer|No provider answer within |The payment provider no longer keeps the request)/,
    'no_answer',
  ],
  [/^(?:Payout account not ready|This site cannot accept card payments yet)$/, 'account_not_ready'],
  [
    /^(?:Stripe|Adyen|Simulated) (?:authorisation expired|cancelled the authorisation)$/,
    'hold_ended',
  ],
  [
    /^(?:(?:Stripe|Adyen|Simulated) (?:refused it|capture failed)|The payment provider did not charge the fee|Unknown (?:pre-auth|capture|top-up|payment) error|Payment (?:failed|declined))$/,
    'no_reason',
  ],
];

const PROVIDER_WORDS: readonly [RegExp, PaymentFailureKind][] = [
  [/insufficient.?funds|not.sufficient.funds|not enough balance/i, 'insufficient_funds'],
  [/expired.?card|card (?:has |is )?expired/i, 'expired'],
  [
    /requires? authentication|authentication.(?:is.)?(?:required|failed)|3d.?secure/i,
    'authentication',
  ],
  [/card.{0,20}declined|^refused$|^declined$|do.?not.?hono/i, 'declined'],
];

/** What a stored failure reason says. */
export function paymentFailure(stored: string): PaymentFailure {
  const said = (TOP_UP_DECLINED.exec(stored)?.[1] ?? stored).replace(WEBHOOK_PREFIX, '').trim();
  for (const [own, kind] of OWN_WORDS) if (own.test(said)) return { kind, words: null };
  for (const [words, kind] of PROVIDER_WORDS) if (words.test(said)) return { kind, words: said };
  return { kind: 'other', words: said };
}
