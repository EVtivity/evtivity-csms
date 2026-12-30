// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockFeeTerms = vi.fn();
vi.mock('@evtivity/database', () => ({
  resolveReservationFeeTerms: (...args: unknown[]) => mockFeeTerms(...args),
  getReservationSettings: () => Promise.resolve({ cancellationWindowMinutes: 60 }),
  getCompanyCurrency: () => Promise.resolve('USD'),
  db: {},
  client: {},
  reservations: {},
}));
const mockBlocker = vi.fn();
vi.mock('@evtivity/payments', () => ({
  reservationFeeBlocker: (...args: unknown[]) => mockBlocker(...args),
}));

import type { PaymentContext } from '@evtivity/payments';
import {
  operatorCancellationFeeNow,
  reservationCancellationFeeView,
  reservationFeesView,
} from '../lib/reservation-fee-view.js';

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };

function row(snapshot: {
  feeTaxBasis: string | null;
  feeTaxRate: string | null;
  feePerMinute: string | null;
  feeCancellationCents: number | null;
}): Parameters<typeof reservationFeesView>[0] {
  return {
    status: 'active',
    stationId: 'sta_1',
    driverId: 'drv_1',
    startsAt: '2026-10-10T10:00:00.000Z',
    createdAt: '2026-10-10T09:50:00.000Z',
    expiresAt: '2026-10-10T10:30:00.000Z',
    ...snapshot,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('reservationFeesView', () => {
  it('shows no cancellation fee and no no-show fee for a free vend site reservation', async () => {
    // The terms of a reservation made at a free vend site.
    mockFeeTerms.mockResolvedValue({
      basis: 'gross',
      taxRate: '0.19',
      feePerMinute: null,
      cancellationFeeCents: 0,
    });

    await expect(
      reservationFeesView(
        row({
          feeTaxBasis: 'gross',
          feeTaxRate: '0.19',
          feePerMinute: null,
          feeCancellationCents: 0,
        }),
        log,
        true,
      ),
    ).resolves.toEqual({
      cancellationFee: null,
      noShowFee: null,
      cancellationFeeNow: { grossCents: 0, taxRate: 0, currency: 'USD' },
    });
  });

  it('shows both fees, tax included, for a reservation with fee terms', async () => {
    mockFeeTerms.mockResolvedValue({
      basis: 'gross',
      taxRate: '0.19',
      feePerMinute: '0.10',
      cancellationFeeCents: 300,
    });

    const view = await reservationFeesView(
      row({
        feeTaxBasis: 'gross',
        feeTaxRate: '0.19',
        feePerMinute: '0.10',
        feeCancellationCents: 300,
      }),
      log,
      true,
    );

    expect(view.cancellationFee).toEqual({ grossCents: 300, taxRate: 0.19 });
    // 30 minutes from the start to the expiry at 0.10 gross per minute.
    expect(view.noShowFee).toEqual({ grossCents: 300, taxRate: 0.19 });
  });

  it('leaves out what a cancel costs when the terms cannot be read, never calls it free', async () => {
    mockFeeTerms.mockRejectedValue(new Error('db down'));
    const view = await reservationFeesView(
      row({ feeTaxBasis: null, feeTaxRate: null, feePerMinute: null, feeCancellationCents: null }),
      log,
      true,
    );
    expect(view).toEqual({ cancellationFee: null, noShowFee: null });
  });

  it('names no cancellation fee to a driver without a payment method, who pays none', async () => {
    mockFeeTerms.mockResolvedValue({
      basis: 'gross',
      taxRate: '0.19',
      feePerMinute: '0.10',
      cancellationFeeCents: 300,
    });
    const late = {
      ...row({
        feeTaxBasis: 'gross',
        feeTaxRate: '0.19',
        feePerMinute: '0.10',
        feeCancellationCents: 300,
      }),
      startsAt: new Date(),
    };
    await expect(reservationFeesView(late, log, true)).resolves.toMatchObject({
      cancellationFee: { grossCents: 300 },
      cancellationFeeNow: { grossCents: 300 },
    });
    await expect(reservationFeesView(late, log, false)).resolves.toMatchObject({
      cancellationFee: null,
      cancellationFeeNow: { grossCents: 0 },
    });
  });
});

describe('operatorCancellationFeeNow', () => {
  const TERMS = { feeTaxBasis: 'gross', feeTaxRate: '0.19', feePerMinute: null };
  const due = {
    ...row({ ...TERMS, feeCancellationCents: 300 }),
    siteId: 'sit_1',
    startsAt: new Date(),
  };
  const payments = {} as PaymentContext;
  const priced = (cancellationFeeCents: number) => {
    mockFeeTerms.mockResolvedValue({
      basis: 'gross',
      taxRate: '0.19',
      feePerMinute: null,
      cancellationFeeCents,
    });
  };
  beforeEach(() => {
    priced(300);
    mockBlocker.mockResolvedValue(null);
  });

  it('names the fee a cancel charges now', async () => {
    await expect(operatorCancellationFeeNow(due, payments, true, log)).resolves.toEqual({
      grossCents: 300,
      taxRate: 0.19,
      currency: 'USD',
      noFeeReason: null,
      feeFrom: null,
    });
  });

  it('names nothing to charge, with the reason', async () => {
    const later = new Date(Date.now() + 3 * 3_600_000);
    await expect(
      operatorCancellationFeeNow({ ...due, startsAt: later }, payments, true, log),
    ).resolves.toMatchObject({
      grossCents: 0,
      noFeeReason: 'too_early',
      feeFrom: new Date(later.getTime() - 3_600_000),
    });
    for (const blocker of ['no_payment_method', 'payments_not_configured', 'payout_not_ready']) {
      mockBlocker.mockResolvedValue(blocker);
      await expect(operatorCancellationFeeNow(due, payments, true, log)).resolves.toMatchObject({
        grossCents: 0,
        noFeeReason: blocker,
      });
    }
    expect(mockBlocker).toHaveBeenLastCalledWith({ driverId: 'drv_1', siteId: 'sit_1' }, payments);
    await expect(
      operatorCancellationFeeNow({ ...due, driverId: null }, payments, true, log),
    ).resolves.toMatchObject({ grossCents: 0, noFeeReason: 'no_driver' });
    priced(0);
    await expect(operatorCancellationFeeNow(due, payments, true, log)).resolves.toMatchObject({
      grossCents: 0,
      noFeeReason: 'no_fee',
    });
    await expect(
      operatorCancellationFeeNow({ ...due, status: 'cancelled' }, payments, true, log),
    ).resolves.toBeNull();
  });

  it('does not name what is missing on the payment side without payments:read', async () => {
    for (const blocker of ['no_payment_method', 'payments_not_configured', 'payout_not_ready']) {
      mockBlocker.mockResolvedValue(blocker);
      await expect(operatorCancellationFeeNow(due, payments, false, log)).resolves.toMatchObject({
        grossCents: 0,
        noFeeReason: 'not_chargeable',
      });
    }
    mockBlocker.mockResolvedValue(null);
    await expect(operatorCancellationFeeNow(due, payments, false, log)).resolves.toMatchObject({
      grossCents: 300,
      noFeeReason: null,
    });
  });

  it('is unknown, never free, when it cannot be worked out', async () => {
    mockBlocker.mockRejectedValue(new Error('db down'));
    await expect(operatorCancellationFeeNow(due, payments, true, log)).resolves.toBeUndefined();
  });

  it('shows no fee on a reservation without a driver', async () => {
    await expect(
      reservationCancellationFeeView({ ...due, driverId: null }, log),
    ).resolves.toBeNull();
  });
});
