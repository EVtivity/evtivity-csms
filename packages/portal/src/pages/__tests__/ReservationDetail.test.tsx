// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock, deleteMock, toastMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  deleteMock: vi.fn(),
  toastMock: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: { get: getMock, delete: deleteMock },
}));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, values?: { place?: string; fee?: string }) =>
      values?.place != null
        ? `${key} ${values.place}`
        : values?.fee != null
          ? `${key} ${values.fee}`
          : key,
  }),
}));
vi.mock('@/hooks/use-portal-features', () => ({ usePortalFeatures: () => ({ data: undefined }) }));
vi.mock('@/lib/timezone', () => ({ useDriverTimezone: () => 'Europe/Berlin' }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { ApiError } from '@/lib/api';
import { ReservationDetail } from '../ReservationDetail';

async function open(status: string, more: Record<string, unknown> = {}): Promise<void> {
  getMock.mockResolvedValue({
    id: 'rsv_1',
    status,
    stationOcppId: 'CS-1',
    evseId: 2,
    siteTimezone: 'America/New_York',
    startsAt: '2026-12-25T00:35:00Z',
    expiresAt: '2026-12-25T01:35:00Z',
    createdAt: '2026-12-25T00:34:00Z',
    ...more,
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/reservations/rsv_1']}>
        <Routes>
          <Route path="/reservations/:id" element={<ReservationDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('reservationDetail.schedule');
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ReservationDetail', () => {
  it('shows every time in the time zone of the site and names it', async () => {
    await open('active');
    expect(screen.getByText(/7:35\sPM/)).toBeTruthy();
    expect(screen.getByText(/7:34\sPM/)).toBeTruthy();
    expect(screen.getByText('charger.restrictionTimezone New York')).toBeTruthy();
  });

  it('leads to the reserved port while the reservation is active', async () => {
    await open('active');
    expect(
      screen.getByRole('link', { name: 'stationDetail.startCharging' }).getAttribute('href'),
    ).toBe('/start/CS-1?evse=2');
    cleanup();
    await open('expired');
    expect(screen.queryByRole('link', { name: 'stationDetail.startCharging' })).toBeNull();
  });
});

describe('cancelling', () => {
  const FREE = { grossCents: 0, taxRate: 0, currency: 'USD' };
  const FEE = { grossCents: 756, taxRate: 0, currency: 'USD' };
  const dialog = (): string => screen.getByRole('dialog').textContent;
  const askCancel = (): void => {
    fireEvent.click(screen.getByRole('button', { name: 'reservations.cancel' }));
  };
  const confirm = (): void => {
    const buttons = screen.getAllByRole('button', { name: 'reservations.cancel', hidden: true });
    const last = buttons[buttons.length - 1];
    if (last != null) fireEvent.click(last);
  };

  it('asks with the price the server says at the click, and cancels only at that price', async () => {
    // The page was opened while cancelling was free.
    await open('active', { cancellationFeeNow: FREE });
    getMock.mockResolvedValue({
      id: 'rsv_1',
      status: 'active',
      stationOcppId: 'CS-1',
      startsAt: null,
      expiresAt: '2026-12-25T01:35:00Z',
      cancellationFeeNow: FEE,
    });
    askCancel();
    await screen.findByRole('dialog');
    expect(dialog()).toContain('reservations.cancellationFeeWarning $7.56');
    deleteMock.mockResolvedValue({});
    confirm();
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith(
        `/v1/portal/reservations/rsv_1?agreedFeeCents=756&agreedCurrency=${FEE.currency}`,
      );
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it.each([
    [{ alreadyCancelled: true }, 'reservations.alreadyCancelled'],
    [{ feeChargeFailed: true }, 'reservations.cancelledFeeNotTaken'],
    [{ feeChargeFailed: true, feeUnconfirmed: true }, 'reservations.cancelledFeeUnconfirmed'],
  ])('tells the driver what became of the fee: %j', async (reply, title) => {
    await open('active', { cancellationFeeNow: FREE });
    askCancel();
    await screen.findByRole('dialog');
    deleteMock.mockResolvedValue(reply);
    confirm();
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ title }));
    });
  });

  it('asks again with the new price when the server refuses the old one', async () => {
    await open('active', { cancellationFeeNow: FREE });
    askCancel();
    await screen.findByRole('dialog');
    expect(dialog()).toContain('reservations.cancelFree');
    deleteMock.mockRejectedValueOnce(
      new ApiError(409, { code: 'RESERVATION_CANCEL_FEE_CHANGED', details: FEE }),
    );
    confirm();
    await waitFor(() => {
      expect(dialog()).toContain('reservations.cancelFeeChanged');
    });
    expect(dialog()).toContain('reservations.cancellationFeeWarning $7.56');
    expect(deleteMock).toHaveBeenCalledTimes(1);
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('never asks without a price, nor for a reservation that is over', async () => {
    await open('active');
    askCancel();
    await waitFor(() => {
      expect(toastMock).toHaveBeenLastCalledWith({
        variant: 'destructive',
        title: 'reservations.costsUnavailable',
      });
    });
    getMock.mockResolvedValue({ id: 'rsv_1', status: 'expired', cancellationFeeNow: null });
    askCancel();
    await waitFor(() => {
      expect(toastMock).toHaveBeenLastCalledWith({
        variant: 'destructive',
        title: 'errors.RESERVATION_NOT_ACTIVE',
      });
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(deleteMock).not.toHaveBeenCalled();
  });
});

describe('a cancelled reservation', () => {
  it('says why it was cancelled, and nothing for the own cancel', async () => {
    await open('cancelled', { cancelCause: 'port_in_use' });
    expect(screen.getByTestId('reservation-cancel-cause').textContent).toBe(
      'reservations.cancelledBecause.port_in_use',
    );
    cleanup();
    await open('cancelled', { cancelCause: null });
    expect(screen.queryByTestId('reservation-cancel-cause')).toBeNull();
  });
});

describe('a reservation that does not load', () => {
  function openFailing(error: Error): void {
    getMock.mockRejectedValue(error);
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter initialEntries={['/reservations/rsv_1']}>
          <Routes>
            <Route path="/reservations/:id" element={<ReservationDetail />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('says "not found" for a 404, without Retry', async () => {
    openFailing(new ApiError(404, { error: 'Not there', code: 'RESERVATION_NOT_FOUND' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Not there');
    expect(screen.queryByRole('button', { name: 'common.retry' })).toBeNull();
  });

  it('says "not found" for an id of the wrong form too', async () => {
    openFailing(new ApiError(400, { error: 'Bad id', code: 'VALIDATION_ERROR' }));
    expect((await screen.findByRole('alert')).textContent).toBe('common.recordNotFound');
    expect(screen.queryByRole('button', { name: 'common.retry' })).toBeNull();
  });

  it('offers Retry for every other error', async () => {
    openFailing(new TypeError('Failed to fetch'));
    expect(await screen.findByText('common.loadError')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'common.retry' })).toBeTruthy();
  });
});
