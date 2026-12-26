// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import type { TFunction } from 'i18next';
import { fromZonedInput, toZonedInput } from '@evtivity/lib/timezone';
import { randomUuidV4 } from '@evtivity/lib/uuid';

// `timezone` is the company time zone everywhere here (useCompanyTimezone).

/** The day (`YYYY-MM-DD`) an instant falls on. */
export function dayOf(instant: string | Date, timezone: string): string {
  return toZonedInput(instant, timezone).slice(0, 10);
}

/**
 * The day field of a payment form: today until the user picks a day, or keeps the shown one by
 * sending it (`setDay(day)`). It follows the company time zone, which may load after the form
 * opens: around midnight today there is another day than in the user's own zone.
 */
export function usePaymentDay(timezone: string): [day: string, setDay: (day: string) => void] {
  const [picked, setPicked] = useState<string | null>(null);
  return [picked ?? dayOf(new Date(), timezone), setPicked];
}

/** What is wrong with the day of a payment or a refund, or undefined. */
export function paymentDayError(
  day: string,
  timezone: string,
  t: TFunction,
  notBefore?: { at: string; message: string },
): string | undefined {
  if (day === '' || Number.isNaN(fromZonedInput(`${day}T12:00`, timezone).getTime())) {
    return t('validation.required');
  }
  if (day > dayOf(new Date(), timezone)) return t('validation.dayInFuture');
  if (notBefore != null && day < dayOf(notBefore.at, timezone)) return notBefore.message;
  return undefined;
}

/**
 * The instant the API stores for a day: now for today, else noon. On the day of `notBefore`
 * (the payment of a refund, the issue of an invoice) never before it; an earlier day is
 * refused by paymentDayError and never moved here.
 */
export function paymentDayToIso(day: string, timezone: string, notBefore?: string): string {
  const now = new Date();
  const at = day === dayOf(now, timezone) ? now : fromZonedInput(`${day}T12:00`, timezone);
  const earliest =
    notBefore != null && dayOf(notBefore, timezone) === day ? new Date(notBefore) : null;
  return (earliest != null && at < earliest ? earliest : at).toISOString();
}

/** One submission of a payment form: its request id and the instant of its day. */
export interface PaymentSubmission {
  requestId: string;
  /** The instant of the day, the same for every attempt until the day changes. */
  instantOf: (day: string, timezone: string, notBefore?: string) => string;
}

/**
 * Fixes the request id and the instant of a payment form once (`usePaymentSubmission`): a
 * second click after a lost reply sends the same request, so the API answers with the payment
 * it stored. A new instant would make it another request (409 PAYMENT_REQUEST_ID_REUSED) and
 * invite the user to record the money twice.
 */
export function paymentSubmission(requestId: string): PaymentSubmission {
  let fixed: { day: string; iso: string } | null = null;
  return {
    requestId,
    instantOf: (day, timezone, notBefore) => {
      // Only the day: a time zone that loads between two clicks makes no other request.
      if (fixed?.day !== day) fixed = { day, iso: paymentDayToIso(day, timezone, notBefore) };
      return fixed.iso;
    },
  };
}

/** The submission of a form or dialog while it is mounted. */
export function usePaymentSubmission(): PaymentSubmission {
  const [submission] = useState(() => paymentSubmission(randomUuidV4()));
  return submission;
}
