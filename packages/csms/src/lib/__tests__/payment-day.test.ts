// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { dayOf, paymentDayError, paymentDayToIso, paymentSubmission } from '../payment-day';

const t = ((key: string) => key) as unknown as TFunction;
const BERLIN = 'Europe/Berlin';

beforeEach(() => {
  vi.useFakeTimers();
  // December 24, 00:30 in Berlin.
  vi.setSystemTime(new Date('2026-12-23T23:30:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the day of a payment', () => {
  it('stores today as now and an earlier day at noon', () => {
    expect(dayOf(new Date(), BERLIN)).toBe('2026-12-24');
    expect(paymentDayToIso('2026-12-24', BERLIN)).toBe('2026-12-23T23:30:00.000Z');
    expect(paymentDayToIso('2026-11-05', BERLIN)).toBe('2026-11-05T11:00:00.000Z');
  });

  it('puts a refund on the day of its payment never before the payment', () => {
    const received = '2026-11-05T15:00:00.000Z';
    expect(paymentDayToIso('2026-11-05', BERLIN, received)).toBe(received);
    expect(paymentDayToIso('2026-11-06', BERLIN, received)).toBe('2026-11-06T11:00:00.000Z');
  });

  it('refuses no day, a day ahead and a refund before the payment', () => {
    expect(paymentDayError('', BERLIN, t)).toBe('validation.required');
    expect(paymentDayError('2026-12-25', BERLIN, t)).toBe('validation.dayInFuture');
    expect(paymentDayError('2026-12-24', BERLIN, t)).toBeUndefined();
    const received = '2026-11-05T15:00:00.000Z';
    const notBefore = { at: received, message: 'finance.payments.refundBeforePayment' };
    expect(paymentDayError('2026-11-04', BERLIN, t, notBefore)).toBe(notBefore.message);
    expect(paymentDayError('2026-11-05', BERLIN, t, notBefore)).toBeUndefined();
  });

  it('never moves an earlier day to the day it may not be before (review M3)', () => {
    const issued = '2026-11-20T15:00:00.000Z';
    expect(paymentDayToIso('2026-11-10', BERLIN, issued)).toBe('2026-11-10T11:00:00.000Z');
  });

  it('is a day of the company time zone, also for a user far away (review L4)', () => {
    // Noon in Tokyo is still the day before in Los Angeles, the company's zone.
    const iso = paymentDayToIso('2026-12-01', 'America/Los_Angeles');
    expect(dayOf(iso, 'America/Los_Angeles')).toBe('2026-12-01');
  });
});

describe('one submission of a payment form (review M1)', () => {
  it('sends the same instant again a second later, and another one for another day', () => {
    const submission = paymentSubmission('req-1');
    const first = submission.instantOf('2026-12-24', BERLIN);
    vi.advanceTimersByTime(1000);
    expect(submission.instantOf('2026-12-24', BERLIN)).toBe(first);
    // The company time zone loaded meanwhile.
    expect(submission.instantOf('2026-12-24', 'Europe/London')).toBe(first);
    expect(submission.instantOf('2026-11-05', BERLIN)).toBe('2026-11-05T11:00:00.000Z');
  });
});
