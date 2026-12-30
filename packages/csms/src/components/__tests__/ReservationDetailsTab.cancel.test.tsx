// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      ['fee', 'amount', 'station', 'id']
        .filter((name) => options?.[name] != null)
        .reduce((text, name) => `${text} ${String(options?.[name])}`, key),
  }),
}));
const { getMock, postMock, deleteMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  deleteMock: vi.fn(),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, patch: vi.fn(), post: postMock, delete: deleteMock },
}));
vi.mock('@/lib/auth', () => ({
  useAuth: (select: (s: unknown) => unknown) =>
    select({ user: { timezone: 'UTC' }, permissions: ['reservations:write'] }),
  useHasPermission: () => true,
  useHasAllSiteAccess: () => true,
}));
const { excluded } = vi.hoisted(() => ({ excluded: { ids: [] as string[] } }));
vi.mock('@/components/station-combobox', () => ({
  StationCombobox: ({
    onSelect,
    excludeIds,
  }: {
    onSelect: (station: unknown) => void;
    excludeIds?: ReadonlySet<string>;
  }) => {
    excluded.ids = [...(excludeIds ?? [])];
    return (
      <button
        type="button"
        onClick={() => {
          onSelect({ id: 'sta_2', stationId: 'CS-2' });
        }}
      >
        pick station
      </button>
    );
  },
}));

import { ApiError } from '@/lib/api';
import { ReservationDetailsTab } from '../reservation/ReservationDetailsTab';

type Reservation = React.ComponentProps<typeof ReservationDetailsTab>['reservation'];

const FEE = { grossCents: 595, taxRate: 0, currency: 'EUR', noFeeReason: null, feeFrom: null };
const RESERVATION = {
  id: 'rsv_1',
  reservationId: 42,
  stationId: 'sta_1',
  stationOcppId: 'CS-1',
  evseId: 'evs_1',
  evseOcppId: 2,
  driverId: 'drv_1',
  status: 'active',
  startsAt: '2026-07-01T12:00:00.000Z',
  expiresAt: '2026-07-01T13:30:00.000Z',
  createdAt: '2026-06-30T09:00:00.000Z',
  updatedAt: '2026-06-30T09:00:00.000Z',
  cancellationFee: { grossCents: 595, taxRate: 0 },
  cancellationFeeNow: FEE,
  cancellationFeeCents: 0,
} as unknown as Reservation;

let client: QueryClient;
const tab = (over: Partial<Reservation>): React.JSX.Element => (
  <QueryClientProvider client={client}>
    <MemoryRouter>
      <ReservationDetailsTab reservation={{ ...RESERVATION, ...over }} timezone="UTC" />
    </MemoryRouter>
  </QueryClientProvider>
);

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  getMock.mockReset().mockImplementation((url: string) => {
    if (url === '/v1/portal/features') {
      return Promise.resolve({ reservationCancellationWindowMinutes: 60, currency: 'USD' });
    }
    return url.endsWith('/connectors') ? Promise.resolve([]) : new Promise(() => {});
  });
  postMock.mockReset().mockResolvedValue({ status: 'reassigned' });
  deleteMock.mockReset().mockResolvedValue({ cancellationFeeChargedCents: 0 });
});
afterEach(cleanup);

const openCancel = (): HTMLElement => {
  fireEvent.click(screen.getByRole('button', { name: 'reservations.cancelReservation' }));
  return screen.getByRole('dialog');
};
const confirm = (dialog: HTMLElement): void => {
  const buttons = within(dialog).getAllByRole('button', { name: 'reservations.cancel' });
  fireEvent.click(buttons.at(-1) as HTMLElement);
};

describe('the cancellation fee of a cancel', () => {
  it('is charged only when it is ticked, at the amount shown', async () => {
    render(tab({}));
    const dialog = openCancel();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    confirm(dialog);
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith('/v1/reservations/rsv_1', {
        chargeCancellationFee: true,
        agreedFeeCents: 595,
        agreedCurrency: 'EUR',
        agreedDriverId: 'drv_1',
        agreedStationId: 'sta_1',
        reason: undefined,
      });
    });
  });

  it.each<[string, Partial<Reservation>]>([
    ['amount', { cancellationFeeNow: { ...FEE, grossCents: 900 } }],
    ['currency', { cancellationFeeNow: { ...FEE, currency: 'USD' } }],
    ['driver', { driverId: 'drv_2' }],
    ['station', { stationId: 'sta_2' }],
  ])('has to be ticked again when the %s changed meanwhile', (_what, over) => {
    const { rerender } = render(tab({}));
    const dialog = openCancel();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    rerender(tab(over));
    expect(within(dialog).getByRole<HTMLInputElement>('checkbox').checked).toBe(false);
  });

  it('keeps the window open and unticks the fee when the server refuses the amount', async () => {
    deleteMock.mockRejectedValue(new ApiError(409, { code: 'RESERVATION_CANCEL_FEE_CHANGED' }));
    render(tab({}));
    const dialog = openCancel();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    confirm(dialog);
    await waitFor(() => {
      expect(within(dialog).getByRole<HTMLInputElement>('checkbox').checked).toBe(false);
    });
    expect(screen.queryByTestId('reservation-cancel-notice')).toBeNull();
    // The reason stands in the window, and the page is read again.
    expect(within(dialog).getByRole('alert')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'reservations.keep' }));
    expect(within(openCancel()).queryByRole('alert')).toBeNull();
  });

  it.each([
    ['RESERVATION_TIMEOUT', 504, true],
    ['RESERVATION_CONFLICT', 409, false],
  ])('says after %s of a reassign whether the reservation stays', async (code, status, stays) => {
    postMock.mockRejectedValue(new ApiError(status, { code }));
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    render(tab({}));
    fireEvent.click(screen.getByRole('button', { name: 'reservations.reassign' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'pick station' }));
    await waitFor(() => {
      expect(
        within(dialog).getByRole<HTMLButtonElement>('button', { name: 'common.confirm' }).disabled,
      ).toBe(false);
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.confirm' }));
    await within(dialog).findByRole('alert');
    expect(within(dialog).queryByText('reservations.staysAsItWas') != null).toBe(stays);
    // A refusal can mean that the page shows an old status.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['reservations'] });
  });

  it.each([
    'no_driver',
    'no_payment_method',
    'payments_not_configured',
    'payout_not_ready',
    'not_chargeable',
    'too_early',
  ] as const)('is not offered when none is due (%s), with the reason', (noFeeReason) => {
    render(tab({ cancellationFeeNow: { ...FEE, grossCents: 0, noFeeReason } }));
    const dialog = openCancel();
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    expect(within(dialog).getByTestId('no-cancellation-fee').textContent).toBe(
      `reservations.noFeeNow.${noFeeReason}`,
    );
  });

  it('is not spoken of when the reservation has none', () => {
    render(tab({ cancellationFeeNow: { ...FEE, grossCents: 0, noFeeReason: 'no_fee' } }));
    const dialog = openCancel();
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    expect(within(dialog).queryByTestId('no-cancellation-fee')).toBeNull();
  });

  it('is not offered while the server cannot say it', () => {
    render(tab({ cancellationFeeNow: undefined } as unknown as Partial<Reservation>));
    const dialog = openCancel();
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    expect(within(dialog).getByTestId('no-cancellation-fee').textContent).toBe(
      'reservations.noFeeNow.unknown',
    );
  });

  it('shows in the currency it was charged in, not the one of the company now', async () => {
    render(
      tab({
        status: 'cancelled',
        cancelledBy: 'operator',
        cancellationFeeCents: 595,
        cancellationFeeCurrency: 'EUR',
      }),
    );
    expect(await screen.findByText(/€5\.95/)).toBeTruthy();
  });
});

describe('what a cancel left open', () => {
  async function cancelWith(reply: Record<string, unknown>, withFee = true): Promise<string> {
    deleteMock.mockResolvedValue({ cancellationFeeChargedCents: 0, ...reply });
    render(tab({}));
    const dialog = openCancel();
    if (withFee) fireEvent.click(within(dialog).getByRole('checkbox'));
    confirm(dialog);
    return (await screen.findByTestId('reservation-cancel-notice')).textContent;
  }

  it('says both: the fee was not taken and the station may hold the connector', async () => {
    const text = await cancelWith({ feeChargeFailed: true, warning: 'station_cancel_failed' });
    expect(text).toContain('reservations.cancelResult.feeFailed');
    expect(text).toContain('reservations.cancelResult.stationFailed CS-1 42');
  });

  it('never calls a fee refused that is only not confirmed', async () => {
    const text = await cancelWith({ feeChargeFailed: true, feeUnconfirmed: true });
    expect(text).toContain('reservations.cancelResult.feeUnconfirmed');
    expect(text).not.toContain('reservations.cancelResult.feeFailed');
  });

  it('says that somebody else cancelled first, never that no fee was charged', async () => {
    const text = await cancelWith({ alreadyCancelled: true });
    expect(text).toContain('reservations.cancelResult.alreadyCancelled');
    expect(text).not.toContain('reservations.cancelResult.feeNone');
  });

  it('says nothing about a fee nobody asked for', async () => {
    const text = await cancelWith({ warning: 'station_cancel_failed' }, false);
    expect(text).not.toContain('reservations.cancelResult.fee');
  });

  it('stays with its reservation and shows nothing after a clean cancel', async () => {
    deleteMock.mockResolvedValue({ cancellationFeeChargedCents: 0, feeChargeFailed: true });
    const { rerender } = render(tab({}));
    const dialog = openCancel();
    fireEvent.click(within(dialog).getByRole('checkbox'));
    confirm(dialog);
    await screen.findByTestId('reservation-cancel-notice');
    rerender(tab({ id: 'rsv_2' }));
    expect(screen.queryByTestId('reservation-cancel-notice')).toBeNull();
  });
});

describe('moving a reservation', () => {
  it('leaves its own station out, waits for the connectors and sends the real one', async () => {
    getMock.mockImplementation((url: string) =>
      url === '/v1/stations/sta_2/connectors'
        ? Promise.resolve([
            {
              evseId: 3,
              connectors: [{ connectorId: 2, connectorType: 'CCS2', maxPowerKw: null }],
            },
          ])
        : new Promise(() => {}),
    );
    render(tab({}));
    fireEvent.click(screen.getByRole('button', { name: 'reservations.reassign' }));
    const dialog = screen.getByRole('dialog');
    expect(excluded.ids).toEqual(['sta_1']);
    const submit = (): HTMLButtonElement =>
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'common.confirm' });
    fireEvent.click(within(dialog).getByText('pick station'));
    expect(submit().disabled).toBe(true);
    await waitFor(() => {
      expect(
        within(dialog).getByLabelText<HTMLSelectElement>(/reservations\.connector/).disabled,
      ).toBe(false);
    });
    fireEvent.change(within(dialog).getByLabelText(/reservations\.connector/), {
      target: { value: '3-2' },
    });
    fireEvent.click(submit());
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/reservations/rsv_1/reassign',
        expect.objectContaining({ newEvseId: 3 }),
      );
    });
  });
});
