// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  executeMock,
  writeMock,
  updateMock,
  getReservationSettingsMock,
  writeReservationAuditMock,
  chargeCancellationFeeMock,
  alertStationWatchersMock,
  feeTermsMock,
  hasMethodMock,
  feeStatusMock,
  row,
} = vi.hoisted(() => ({
  hasMethodMock: vi.fn(),
  feeStatusMock: vi.fn(),
  /** The start of the reservation the cancel locks. */
  row: { startsAt: new Date() },
  feeTermsMock: vi.fn(),
  alertStationWatchersMock: vi.fn(async (..._args: unknown[]) => false),
  executeMock: vi.fn(),
  writeMock: vi.fn(async (..._args: unknown[]) => []),
  updateMock: vi.fn(),
  getReservationSettingsMock: vi.fn(),
  writeReservationAuditMock: vi.fn(async () => undefined),
  chargeCancellationFeeMock: vi.fn(
    async (): Promise<Record<string, unknown>> => ({
      status: 'charged',
      paymentRecordId: 1,
      grossCents: 595,
      netCents: 500,
      taxCents: 95,
      taxRate: 0.19,
      currency: 'USD',
    }),
  ),
}));

vi.mock('@evtivity/database', () => ({
  db: {
    update: updateMock,
    // The cancel locks the row (a test gives it) and then writes it.
    transaction: async (run: (tx: { execute: typeof executeMock }) => Promise<unknown>) => {
      let locked = false;
      return run({
        execute: vi.fn(async (query: unknown) => {
          if (locked) return writeMock(query);
          locked = true;
          const rows = (await executeMock(query)) as object[];
          return rows.map((r) => ({
            starts_at: row.startsAt.toISOString(),
            driver_id: 'drv_1',
            station_ocpp_id: 'CS-1',
            ...r,
          }));
        }),
      });
    },
  },
  reservations: { id: 'id' },
  chargingStations: { id: 'id' },
  getCompanyCurrency: () => Promise.resolve('USD'),
  getReservationSettings: getReservationSettingsMock,
  resolveReservationFeeTerms: feeTermsMock,
  writeReservationAudit: writeReservationAuditMock,
  alertStationWatchersIfAvailable: alertStationWatchersMock,
  client: { tag: 'client' },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(() => ({})),
  sql: Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
    { raw: vi.fn() },
  ),
}));

vi.mock('@evtivity/payments', () => ({
  chargeReservationFee: chargeCancellationFeeMock,
  driverHasDefaultPaymentMethod: hasMethodMock,
  reservationFeeStatus: feeStatusMock,
}));

import { applyReservationCancellation } from '../reservation-cancel.js';
import type { ReservationCancelInput } from '../reservation-cancel.js';
import type { PaymentContext } from '@evtivity/payments';

// The calling process's payment context (the API passes its own registry).
const payments = { registry: 'registry', logger: { warn: vi.fn() } } as unknown as PaymentContext;

function makeUpdateChain(): { set: ReturnType<typeof vi.fn>; where: ReturnType<typeof vi.fn> } {
  const where = vi.fn(() => Promise.resolve(undefined));
  const set = vi.fn(() => ({ where }));
  return { set, where };
}

function baseInput({
  startsAt = new Date(Date.now() + 60 * 60_000), // 1h out
  ...overrides
}: Record<string, unknown> & { startsAt?: Date } = {}): ReservationCancelInput {
  row.startsAt = startsAt;
  return {
    reservationDbId: 'rsv_1',
    siteId: 'sit_1',
    driverId: 'drv_1',
    actor: 'driver',
    reason: 'driver_initiated',
    chargeFee: true,
    payments,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  hasMethodMock.mockResolvedValue(true);
  feeStatusMock.mockResolvedValue(null);
  updateMock.mockImplementation(() => makeUpdateChain());
  getReservationSettingsMock.mockResolvedValue({
    cancellationFeeCents: 500,
    cancellationWindowMinutes: 30,
  });
  feeTermsMock.mockResolvedValue({
    basis: 'net',
    taxRate: '0.19',
    feePerMinute: null,
    cancellationFeeCents: 500,
  });
});

describe('applyReservationCancellation', () => {
  it('returns cancelled=false when the conditional UPDATE matches no row (already terminal / lost race)', async () => {
    executeMock.mockResolvedValueOnce([]); // no winning row
    const result = await applyReservationCancellation(baseInput());
    expect(result).toEqual({
      feeChargedCents: 0,
      cancelled: false,
      feeChargeFailed: false,
      feeCurrency: null,
      statusBefore: null,
    });
    expect(writeReservationAuditMock).not.toHaveBeenCalled();
    expect(chargeCancellationFeeMock).not.toHaveBeenCalled();
  });

  it('writes the audit row with the previous status on a winning cancel', async () => {
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'active' }]);
    // Outside the window -> no fee.
    const result = await applyReservationCancellation(
      baseInput({ startsAt: new Date(Date.now() + 60 * 60_000), note: 'changed plans' }),
    );

    expect(result).toEqual({
      feeChargedCents: 0,
      cancelled: true,
      feeChargeFailed: false,
      feeCurrency: null,
      statusBefore: 'active',
      stationOcppId: 'CS-1',
    });
    expect(writeReservationAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        reservationId: 'rsv_1',
        action: 'cancelled',
        actor: 'driver',
        statusBefore: 'active',
        statusAfter: 'cancelled',
        reason: 'driver_initiated',
        notes: 'changed plans',
      }),
    );
  });

  it('TC-RES-09: returns the status it moved the row from, scheduled included', async () => {
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'scheduled' }]);
    const result = await applyReservationCancellation(
      baseInput({ chargeFee: false, payments: undefined }),
    );
    expect(result.statusBefore).toBe('scheduled');
  });

  it('TC-RES-22: writes the given audit action with the cancel reason as after.reason', async () => {
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'active' }]);
    await applyReservationCancellation(
      baseInput({
        actor: 'system',
        reason: 'station_rejected_occupied',
        auditAction: 'station_rejected',
        chargeFee: false,
        payments: undefined,
      }),
    );
    expect(writeReservationAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'station_rejected',
        actor: 'system',
        reason: 'station_rejected_occupied',
      }),
    );
  });

  it('publishes reservation.changed on the pub/sub client the caller passes', async () => {
    executeMock.mockResolvedValueOnce([
      { id: 'rsv_1', status_before: 'active', station_id: 'sta_1' },
    ]);
    const publish = vi.fn(async () => undefined);
    const pubsub = { publish, subscribe: vi.fn() };
    await applyReservationCancellation(
      baseInput({ chargeFee: false, payments: undefined, pubsub }),
    );
    expect(publish).toHaveBeenCalledWith(
      'csms_events',
      expect.stringContaining('reservation.changed'),
    );
    expect(alertStationWatchersMock).toHaveBeenCalledWith({ tag: 'client' }, 'sta_1');
  });

  // A cancelled reservation can free the station with no connector change, so
  // the cancel checks the station watches with the shared availability rule.
  it('checks the station watches after a winning cancel', async () => {
    executeMock.mockResolvedValueOnce([
      { id: 'rsv_1', status_before: 'active', station_id: 'sta_1' },
    ]);
    await applyReservationCancellation(baseInput({ chargeFee: false, payments: undefined }));
    expect(alertStationWatchersMock).toHaveBeenCalledWith({ tag: 'client' }, 'sta_1');
  });

  it('still cancels when the station watch check fails', async () => {
    executeMock.mockResolvedValueOnce([
      { id: 'rsv_1', status_before: 'active', station_id: 'sta_1' },
    ]);
    alertStationWatchersMock.mockRejectedValueOnce(new Error('db down'));
    const result = await applyReservationCancellation(
      baseInput({ chargeFee: false, payments: undefined }),
    );
    expect(result.cancelled).toBe(true);
  });

  it('does not check the station watches when the cancel lost the race', async () => {
    executeMock.mockResolvedValueOnce([]);
    await applyReservationCancellation(baseInput());
    expect(alertStationWatchersMock).not.toHaveBeenCalled();
  });

  it('does not charge a fee for the system actor even when chargeFee=true and inside the window', async () => {
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'scheduled' }]);
    const result = await applyReservationCancellation(
      baseInput({
        actor: 'system',
        startsAt: new Date(Date.now() + 5 * 60_000), // inside the 30m window
      }),
    );
    expect(result.feeChargedCents).toBe(0);
    expect(chargeCancellationFeeMock).not.toHaveBeenCalled();
  });

  it('does not charge a fee when the cancel is outside the cancellation window', async () => {
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'active' }]);
    const result = await applyReservationCancellation(
      baseInput({ startsAt: new Date(Date.now() + 120 * 60_000) }), // 2h out, window is 30m
    );
    expect(result.feeChargedCents).toBe(0);
    expect(chargeCancellationFeeMock).not.toHaveBeenCalled();
  });

  it('does not charge a fee when the reservation terms have no cancellation fee', async () => {
    feeTermsMock.mockResolvedValue({
      basis: 'net',
      taxRate: '0.19',
      feePerMinute: null,
      cancellationFeeCents: 0,
    });
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'active' }]);
    const result = await applyReservationCancellation(
      baseInput({ startsAt: new Date(Date.now() + 5 * 60_000) }),
    );
    expect(result.feeChargedCents).toBe(0);
    expect(chargeCancellationFeeMock).not.toHaveBeenCalled();
  });

  it('does not charge a fee when the driverId is null', async () => {
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'active', driver_id: null }]);
    const result = await applyReservationCancellation(
      baseInput({ driverId: null, startsAt: new Date(Date.now() + 5 * 60_000) }),
    );
    expect(result.feeChargedCents).toBe(0);
    expect(chargeCancellationFeeMock).not.toHaveBeenCalled();
  });

  it('charges the fee inside the window and persists the actual amount', async () => {
    executeMock.mockResolvedValueOnce([
      { id: 'rsv_1', status_before: 'active', station_id: 'sta_1' },
    ]);
    chargeCancellationFeeMock.mockResolvedValueOnce({
      status: 'charged',
      paymentRecordId: 1,
      grossCents: 595,
      netCents: 500,
      taxCents: 95,
      taxRate: 0.19,
      currency: 'EUR',
    });
    const updateChain = makeUpdateChain();
    updateMock.mockReturnValue(updateChain);

    const result = await applyReservationCancellation(
      baseInput({ startsAt: new Date(Date.now() + 5 * 60_000) }),
    );

    // The fee (500) is in the terms' basis (net); the charge prices it with
    // the engine. The charge runs with the caller's payment context.
    expect(chargeCancellationFeeMock).toHaveBeenCalledWith(
      {
        type: 'reservation_cancellation',
        reservationId: 'rsv_1',
        driverId: 'drv_1',
        siteId: 'sit_1',
        fee: { amountCents: 500 },
        basis: 'net',
        taxRate: '0.19',
        currency: 'USD',
      },
      payments,
    );
    expect(result).toEqual({
      feeChargedCents: 595,
      cancelled: true,
      feeChargeFailed: false,
      feeCurrency: 'EUR',
      statusBefore: 'active',
      stationOcppId: 'CS-1',
    });
    // The follow-up UPDATE writes the amount charged, tax included.
    expect(updateChain.set).toHaveBeenCalledWith(
      expect.objectContaining({ cancellationFeeCents: 595 }),
    );
  });

  for (const [id, basis, gross] of [
    ['TC-T3-22', 'net', 357],
    ['TC-T3-23', 'gross', 300],
  ] as const) {
    it(`${id} charges the cancellation fee on the ${basis} basis from the snapshot at creation`, async () => {
      executeMock.mockResolvedValueOnce([
        {
          id: 'rsv_1',
          status_before: 'active',
          station_id: 'sta_1',
          fee_tax_basis: basis,
          fee_tax_rate: '0.19',
          fee_per_minute: '0.10',
          fee_cancellation_cents: 300,
        },
      ]);
      // The setting changed since the reservation was made; the snapshot wins.
      getReservationSettingsMock.mockResolvedValue({
        cancellationFeeCents: 900,
        cancellationWindowMinutes: 30,
      });
      feeTermsMock.mockResolvedValue({
        basis,
        taxRate: '0.19',
        feePerMinute: '0.10',
        cancellationFeeCents: 300,
      });
      chargeCancellationFeeMock.mockResolvedValueOnce({
        status: 'charged',
        paymentRecordId: 1,
        grossCents: gross,
        netCents: basis === 'net' ? 300 : 252,
        taxCents: basis === 'net' ? 57 : 48,
        taxRate: 0.19,
        currency: 'EUR',
      });
      const updateChain = makeUpdateChain();
      updateMock.mockReturnValue(updateChain);

      const result = await applyReservationCancellation(
        baseInput({ startsAt: new Date(Date.now() + 5 * 60_000) }),
      );

      expect(feeTermsMock).toHaveBeenCalledWith({
        stationId: 'sta_1',
        driverId: 'drv_1',
        feeTaxBasis: basis,
        feeTaxRate: '0.19',
        feePerMinute: '0.10',
        feeCancellationCents: 300,
      });
      expect(chargeCancellationFeeMock).toHaveBeenCalledWith(
        expect.objectContaining({ fee: { amountCents: 300 }, basis, taxRate: '0.19' }),
        payments,
      );
      expect(result.feeChargedCents).toBe(gross);
      expect(updateChain.set).toHaveBeenCalledWith(
        expect.objectContaining({ cancellationFeeCents: gross }),
      );
    });
  }

  it('reports the fee failed when the fee terms cannot be resolved', async () => {
    executeMock.mockResolvedValueOnce([
      { id: 'rsv_1', status_before: 'active', station_id: 'sta_1' },
    ]);
    feeTermsMock.mockRejectedValueOnce(new Error('db down'));
    const errorLog = vi.fn();

    const result = await applyReservationCancellation(
      baseInput({ startsAt: new Date(Date.now() + 5 * 60_000), logger: { error: errorLog } }),
    );

    expect(result).toEqual({
      feeChargedCents: 0,
      cancelled: true,
      feeChargeFailed: true,
      feeCurrency: null,
      statusBefore: 'active',
      stationOcppId: 'CS-1',
    });
    expect(chargeCancellationFeeMock).not.toHaveBeenCalled();
  });

  it('reports no fee when the charge is skipped for lack of a payment method', async () => {
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'active' }]);
    chargeCancellationFeeMock.mockResolvedValueOnce({
      status: 'skipped',
      reason: 'no_payment_method',
    });
    const updateChain = makeUpdateChain();
    updateMock.mockReturnValue(updateChain);

    const result = await applyReservationCancellation(
      baseInput({ startsAt: new Date(Date.now() + 5 * 60_000) }),
    );

    expect(result).toEqual({
      feeChargedCents: 0,
      cancelled: true,
      feeChargeFailed: false,
      feeCurrency: null,
      statusBefore: 'active',
      stationOcppId: 'CS-1',
    });
    expect(updateChain.set).not.toHaveBeenCalled();
  });

  it.each([
    ['without a payment record nothing is taken', null, undefined],
    ['a failed record is not taken', 'failed', undefined],
    ['a pending record is asked again', 'pending', true],
    ['a record that cannot be read may still be taken', new Error('db down'), true],
  ])('a charge that throws: %s', async (_name, status, feeUnconfirmed) => {
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'active' }]);
    chargeCancellationFeeMock.mockRejectedValueOnce(new Error('connection lost'));
    if (status instanceof Error) feeStatusMock.mockRejectedValueOnce(status);
    else feeStatusMock.mockResolvedValueOnce(status);
    const errorLog = vi.fn();
    const warnLog = vi.fn();

    const result = await applyReservationCancellation(
      baseInput({
        startsAt: new Date(Date.now() + 5 * 60_000),
        logger: { error: errorLog, warn: warnLog },
      }),
    );

    expect(result).toMatchObject({ feeChargedCents: 0, cancelled: true, feeChargeFailed: true });
    expect(warnLog).toHaveBeenCalledTimes(status instanceof Error ? 1 : 0);
    expect(result.feeUnconfirmed).toBe(feeUnconfirmed);
    expect(errorLog).toHaveBeenCalledWith(
      expect.objectContaining({ reservationId: 'rsv_1', plannedFeeCents: 500 }),
      'cancellation fee charge failed',
    );
  });

  it('writes the fee that is due into the audit row before it charges it', async () => {
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'active' }]);
    await applyReservationCancellation(baseInput({ startsAt: new Date(Date.now() + 5 * 60_000) }));
    expect(writeReservationAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({ cancellationFeeDue: { cents: 595, currency: 'USD' } }),
    );
    expect(writeReservationAuditMock.mock.invocationCallOrder[0]).toBeLessThan(
      chargeCancellationFeeMock.mock.invocationCallOrder[0] as number,
    );
  });

  it.each([
    ['driver', { driver_id: 'drv_2' }],
    ['driver, who is gone', { driver_id: null }],
    ['station', { station_ocpp_id: 'CS-2' }],
  ])('writes and charges nothing when the %s is another one under the lock', async (_n, now) => {
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'active', ...now }]);
    const result = await applyReservationCancellation(
      baseInput({
        startsAt: new Date(Date.now() + 5 * 60_000),
        asShown: { driverId: 'drv_1', stationOcppId: 'CS-1' },
      }),
    );
    expect(result).toMatchObject({ cancelled: false, changed: true });
    expect(writeMock).not.toHaveBeenCalled();
    expect(writeReservationAuditMock).not.toHaveBeenCalled();
    expect(chargeCancellationFeeMock).not.toHaveBeenCalled();
  });

  it('does not call a fee without an answer failed', async () => {
    executeMock.mockResolvedValueOnce([
      { id: 'rsv_1', status_before: 'active', station_id: 'sta_1' },
    ]);
    chargeCancellationFeeMock.mockResolvedValueOnce({
      status: 'unconfirmed',
      paymentRecordId: 4,
      reason: 'timeout',
    });

    expect(
      await applyReservationCancellation(
        baseInput({ startsAt: new Date(Date.now() + 5 * 60_000), logger: { warn: vi.fn() } }),
      ),
    ).toMatchObject({
      cancelled: true,
      feeChargedCents: 0,
      feeChargeFailed: false,
      feeUnconfirmed: true,
    });
  });

  it('calls a charged fee charged when its amount cannot be stored on the reservation', async () => {
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'active' }]);
    updateMock.mockImplementation(() => {
      throw new Error('db down');
    });
    const result = await applyReservationCancellation(
      baseInput({ startsAt: new Date(Date.now() + 5 * 60_000), logger: { error: vi.fn() } }),
    );
    expect(result).toMatchObject({ feeChargedCents: 595, feeChargeFailed: false });
    expect(result.feeUnconfirmed).toBeUndefined();
  });

  it('surfaces feeChargeFailed=true when the card is declined', async () => {
    executeMock.mockResolvedValueOnce([
      { id: 'rsv_1', status_before: 'active', station_id: 'sta_1' },
    ]);
    chargeCancellationFeeMock.mockResolvedValueOnce({
      status: 'failed',
      paymentRecordId: 4,
      reason: 'Your card was declined.',
    });
    const warnLog = vi.fn();
    const logger = { warn: warnLog };

    const result = await applyReservationCancellation(
      baseInput({
        startsAt: new Date(Date.now() + 5 * 60_000),
        logger: logger,
      }),
    );

    expect(chargeCancellationFeeMock).toHaveBeenCalledWith(expect.anything(), payments);

    expect(result).toEqual({
      feeChargedCents: 0,
      cancelled: true,
      feeChargeFailed: true,
      feeCurrency: null,
      statusBefore: 'active',
      stationOcppId: 'CS-1',
    });
    expect(warnLog).toHaveBeenCalledWith(
      { reservationId: 'rsv_1', paymentRecordId: 4 },
      'cancellation fee charge failed: Your card was declined.',
    );
  });

  it('passes null notes when the note is empty', async () => {
    executeMock.mockResolvedValueOnce([{ id: 'rsv_1', status_before: 'scheduled' }]);
    await applyReservationCancellation(
      baseInput({ note: '', startsAt: new Date(Date.now() + 120 * 60_000) }),
    );
    expect(writeReservationAuditMock).toHaveBeenCalledWith(
      expect.objectContaining({ notes: null }),
    );
  });

  describe('with the amount the driver agreed to', () => {
    const soon = (): Date => new Date(Date.now() + 5 * 60_000);
    beforeEach(() => {
      executeMock.mockResolvedValueOnce([
        { id: 'rsv_1', status_before: 'active', station_id: 'sta_1' },
      ]);
    });

    it.each([
      [0, true, { grossCents: 595, taxRate: 0.19 }],
      [595, false, { grossCents: 0, taxRate: 0 }],
    ])('writes nothing when %i is not what it costs (method: %s)', async (agreed, has, feeNow) => {
      hasMethodMock.mockResolvedValue(has);
      const result = await applyReservationCancellation(
        baseInput({ startsAt: soon(), agreedFeeCents: agreed }),
      );
      expect(result).toMatchObject({ cancelled: false, feeNow });
      expect(writeMock).not.toHaveBeenCalled();
      expect(chargeCancellationFeeMock).not.toHaveBeenCalled();
    });

    it('asks again when the company has another currency now', async () => {
      const result = await applyReservationCancellation(
        baseInput({ startsAt: soon(), agreedFeeCents: 595, agreedCurrency: 'EUR' }),
      );
      expect(result).toMatchObject({
        cancelled: false,
        feeNow: { grossCents: 595, currency: 'USD' },
      });
      expect(writeMock).not.toHaveBeenCalled();
    });

    it('charges in the currency it compared', async () => {
      await applyReservationCancellation(
        baseInput({ startsAt: soon(), agreedFeeCents: 595, agreedCurrency: 'USD' }),
      );
      expect(chargeCancellationFeeMock).toHaveBeenCalledWith(
        expect.objectContaining({ currency: 'USD', driverId: 'drv_1' }),
        payments,
      );
    });

    it('costs nothing without a driver: there is nobody to charge', async () => {
      executeMock
        .mockReset()
        .mockResolvedValueOnce([
          { id: 'rsv_1', status_before: 'active', station_id: 'sta_1', driver_id: null },
        ]);
      const refused = await applyReservationCancellation(
        baseInput({ driverId: null, startsAt: soon(), agreedFeeCents: 595 }),
      );
      expect(refused).toMatchObject({ cancelled: false, feeNow: { grossCents: 0 } });
      expect(hasMethodMock).not.toHaveBeenCalled();
      expect(chargeCancellationFeeMock).not.toHaveBeenCalled();
    });

    it('charges the agreed fee on the terms it compared, read once', async () => {
      const result = await applyReservationCancellation(
        baseInput({ startsAt: soon(), agreedFeeCents: 595 }),
      );
      expect(result).toMatchObject({ cancelled: true, feeChargedCents: 595 });
      expect(feeTermsMock).toHaveBeenCalledTimes(1);
    });

    it('holds the charge to "nothing" when a payment method is saved a moment later', async () => {
      hasMethodMock.mockResolvedValue(false);
      await applyReservationCancellation(baseInput({ startsAt: soon(), agreedFeeCents: 0 }));
      expect(chargeCancellationFeeMock).toHaveBeenCalledWith(
        expect.objectContaining({ hasPaymentMethod: false }),
        payments,
      );
    });

    it('cancels nothing while the fee cannot be read', async () => {
      feeTermsMock.mockRejectedValueOnce(new Error('db down'));
      await expect(
        applyReservationCancellation(baseInput({ startsAt: soon(), agreedFeeCents: 0 })),
      ).rejects.toThrow('db down');
      expect(writeMock).not.toHaveBeenCalled();
    });
  });
});
