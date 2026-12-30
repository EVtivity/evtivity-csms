// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import { ApiError } from '@/lib/api';

const { getMock, postMock, deleteMock, toastMock, permission } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  deleteMock: vi.fn(),
  toastMock: vi.fn(),
  permission: { canWrite: true },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, params?: { timezone?: string; count?: number }) => {
      const value = params?.timezone ?? params?.count;
      return value != null ? `${key} ${String(value)}` : key;
    },
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return { api: { get: getMock, post: postMock, delete: deleteMock }, ApiError };
});

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => permission.canWrite };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/lib/timezone', async () => {
  const { useContext } = await import('react');
  const { SiteTimeZoneContext } = await import('@/lib/site-timezone');
  return {
    useUserTimezone: () => useContext(SiteTimeZoneContext) ?? 'UTC',
    formatDateTime: (value: string) => value,
  };
});

// The slot row's station and driver pickers query the API; a button that
// picks a fixed station stands in for them.
vi.mock('@/components/fleet/BulkReservationSlotRow', () => ({
  emptyBulkReservationSlot: () => ({
    id: Math.random(),
    station: null,
    connectorKey: '',
    driver: null,
  }),
  BulkReservationSlotRow: ({
    slot,
    onChange,
    takenEvses,
    stationShared,
  }: {
    slot: { station: unknown; connectorKey: string };
    onChange: (next: unknown) => void;
    takenEvses?: ReadonlySet<number>;
    stationShared?: boolean;
  }) => (
    <div>
      <button
        type="button"
        onClick={() => {
          onChange({ ...slot, station: { id: 'sta_1', stationId: 'CS-001' } });
        }}
      >
        pick-station
      </button>
      {['Asia/Tokyo', 'Europe/Berlin'].map((siteTimezone) => (
        <button
          key={siteTimezone}
          type="button"
          onClick={() => {
            onChange({ ...slot, station: { id: siteTimezone, stationId: 'CS-Z', siteTimezone } });
          }}
        >
          {siteTimezone}
        </button>
      ))}
      <button
        type="button"
        onClick={() => {
          onChange({ ...slot, station: { id: 'sta_1', stationId: 'CS-001' }, connectorKey: '1-1' });
        }}
      >
        pick-connector
      </button>
      <span data-testid="taken-evses">{[...(takenEvses ?? new Set<number>())].join(',')}</span>
      <span data-testid="station-shared">{String(stationShared)}</span>
    </div>
  ),
}));

import { FleetReservationsTab, MAX_BULK_RESERVATION_SLOTS } from '../fleet/FleetReservationsTab';

const BOOKING = {
  id: 'frs_000000000001',
  fleetId: 'flt_000000000001',
  name: 'Morning Shift',
  status: 'active',
  startsAt: null,
  expiresAt: '2030-01-01T00:00:00Z',
  createdAt: '2029-12-31T00:00:00Z',
  updatedAt: '2029-12-31T00:00:00Z',
  reservationCount: 3,
  openReservationCount: 2,
};

function mockList(data: unknown[] | Error): void {
  getMock.mockImplementation((url: string) => {
    if (url.startsWith('/v1/portal/features')) return Promise.resolve({ reservationMaxHours: 0 });
    if (data instanceof Error) return Promise.reject(data);
    return Promise.resolve({ data, total: data.length });
  });
}

function renderTab(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <FleetReservationsTab fleetId="flt_000000000001" />
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  // The list sort lives in the URL; each test starts without one.
  window.history.replaceState(null, '', '/fleets/flt_000000000001');
  getMock.mockReset();
  postMock.mockReset();
  deleteMock.mockReset();
  toastMock.mockReset();
});

afterEach(() => {
  cleanup();
  permission.canWrite = true;
});

describe('FleetReservationsTab times', () => {
  it('takes the zone of the site while the chosen stations share one, and always names it', async () => {
    mockList([]);
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /fleets\.newBulkReservation/ }));
    const zone = () => screen.getByText(/^common\.timesInZone/).textContent;
    expect(zone()).toBe('common.timesInZone UTC');
    fireEvent.click(screen.getByText('Asia/Tokyo'));
    expect(zone()).toBe('common.timesInZone Asia/Tokyo');
    fireEvent.click(screen.getByRole('button', { name: /fleets\.addStation/ }));
    fireEvent.click(screen.getAllByText('Europe/Berlin')[1] as HTMLElement);
    expect(zone()).toBe('common.timesInZone UTC');
  });

  it('shows the own times of a slot that was moved by itself', async () => {
    mockList([
      {
        ...BOOKING,
        movedSlots: [
          {
            id: 'rsv_2',
            stationOcppId: 'CS-002',
            evseId: 2,
            siteTimezone: null,
            startsAt: '2030-01-01T01:00:00Z',
            expiresAt: '2030-01-01T02:00:00Z',
          },
        ],
      },
    ]);
    renderTab();
    const link = await screen.findByRole('link', { name: 'CS-002, reservations.evse 2' });
    expect(link.closest('li')?.textContent).toContain(
      '2030-01-01T01:00:00Z - 2030-01-01T02:00:00Z',
    );
  });
});

describe('FleetReservationsTab', () => {
  it('cuts a long name, so the other columns stay in view, and keeps it whole in the title', async () => {
    const name = 'A'.repeat(255);
    mockList([{ ...BOOKING, name }]);
    renderTab();
    const shown = await screen.findByTitle(name);
    expect(shown.textContent).toBe(name);
    expect(shown.className).toContain('truncate');
  });

  it('hides the create and cancel controls without reservations:write', async () => {
    permission.canWrite = false;
    mockList([BOOKING]);
    renderTab();
    await screen.findByText('Morning Shift');
    expect(screen.queryByText('fleets.newBulkReservation')).toBeNull();
    expect(screen.queryByRole('button', { name: 'fleets.cancelFleetReservation' })).toBeNull();
  });

  it('shows the create and cancel controls with reservations:write', async () => {
    mockList([BOOKING]);
    renderTab();
    await screen.findByText('Morning Shift');
    expect(screen.getByText('fleets.newBulkReservation')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'fleets.cancelFleetReservation' })).toBeTruthy();
  });

  it('shows a refused cancellation in the question and closes it once cancelled', async () => {
    mockList([BOOKING]);
    deleteMock.mockRejectedValueOnce(
      new ApiError(400, { error: 'Already', code: 'FLEET_RESERVATION_ALREADY_CANCELLED' }),
    );
    deleteMock.mockResolvedValueOnce({ status: 'cancelled', cancelledCount: 2 });
    renderTab();
    await screen.findByText('Morning Shift');
    fireEvent.click(screen.getByRole('button', { name: 'fleets.cancelFleetReservation' }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'fleets.cancelFleetReservation' });
    fireEvent.click(confirm);
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(toastMock).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(toastMock).toHaveBeenCalledTimes(1);
  });

  it('sorts the list on the server when a header is clicked', async () => {
    mockList([BOOKING]);
    renderTab();
    await screen.findByText('Morning Shift');
    fireEvent.click(screen.getByTestId('sort-reservationCount'));
    await waitFor(() => {
      expect(
        getMock.mock.calls.some(
          (call: unknown[]) =>
            String(call[0]).includes('/reservations?') &&
            String(call[0]).includes('sort=reservationCount') &&
            String(call[0]).includes('order=asc'),
        ),
      ).toBe(true);
    });
  });

  it('shows an error row with a retry when the list fails to load', async () => {
    mockList(new Error('network'));
    renderTab();
    await screen.findByText('common.loadError');
    fireEvent.click(screen.getByText('common.retry'));
    await waitFor(() => {
      expect(
        getMock.mock.calls.filter((c) => String(c[0]).startsWith('/v1/fleets/')).length,
      ).toBeGreaterThan(1);
    });
  });

  it('spans the empty row over every column', async () => {
    mockList([]);
    renderTab();
    const cell = await screen.findByText('reservations.noReservations');
    expect(cell.closest('td')?.getAttribute('colspan')).toBe('7');
  });

  it('lists each rejected slot with its reason after a partial create', async () => {
    mockList([]);
    postMock.mockResolvedValue({
      id: 'frs_000000000002',
      status: 'partial',
      confirmed: 1,
      failed: 1,
      total: 2,
      results: [
        {
          stationOcppId: 'CS-001',
          evseId: null,
          reservationId: 'rsv_1',
          status: 'confirmed',
          error: null,
        },
        {
          stationOcppId: 'CS-002',
          evseId: 2,
          reservationId: null,
          status: 'rejected',
          error: 'Station is offline',
        },
      ],
    });
    renderTab();
    await screen.findByText('reservations.noReservations');
    fireEvent.click(screen.getByText('fleets.newBulkReservation'));
    fireEvent.click(await screen.findByText('pick-station'));
    fireEvent.click(screen.getByText('common.create'));

    const list = await screen.findByTestId('bulk-reservation-rejected');
    expect(list.textContent).toContain('CS-002');
    expect(list.textContent).toContain('Station is offline');
    expect(list.textContent).not.toContain('CS-001');
    expect(postMock).toHaveBeenCalledWith(
      '/v1/fleets/flt_000000000001/reservations',
      expect.objectContaining({ slots: [{ stationOcppId: 'CS-001' }] }),
    );
  });

  it('keeps the form open and says why when it could not be created', async () => {
    mockList([]);
    postMock.mockRejectedValueOnce(new ApiError(504, null));
    renderTab();
    await screen.findByText('reservations.noReservations');
    fireEvent.click(screen.getByText('fleets.newBulkReservation'));
    fireEvent.click(await screen.findByText('pick-station'));
    fireEvent.click(screen.getByText('common.create'));
    const dialog = await screen.findByRole('dialog');
    expect((await within(dialog).findByRole('alert')).textContent).toBe('errors.networkError');
    // A new form begins without the old reason.
    fireEvent.click(within(dialog).getByText('common.cancel'));
    fireEvent.click(screen.getByText('fleets.newBulkReservation'));
    expect(within(await screen.findByRole('dialog')).queryByRole('alert')).toBeNull();
  });

  it('keeps the form open while a row has no station or the name is too long', async () => {
    mockList([]);
    renderTab();
    await screen.findByText('reservations.noReservations');
    fireEvent.click(screen.getByText('fleets.newBulkReservation'));
    fireEvent.click(await screen.findByText('fleets.addStation'));
    fireEvent.click(screen.getAllByText('pick-station')[0] as HTMLElement);
    fireEvent.click(screen.getByText('common.create'));
    // The empty second row is not dropped in silence.
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByText('pick-station')[1] as HTMLElement);
    fireEvent.change(screen.getByLabelText('fleets.fleetReservationName'), {
      target: { value: 'x'.repeat(256) },
    });
    fireEvent.click(screen.getByText('common.create'));
    expect(screen.getByText('validation.maxLength')).toBeTruthy();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('offers a station in a second slot without the EVSE the first slot picked', async () => {
    mockList([]);
    renderTab();
    await screen.findByText('reservations.noReservations');
    fireEvent.click(screen.getByText('fleets.newBulkReservation'));
    fireEvent.click(await screen.findByText('fleets.addStation'));
    const connectorButtons = screen.getAllByText('pick-connector');
    fireEvent.click(connectorButtons[0] as HTMLElement);
    const excluded = screen.getAllByTestId('taken-evses');
    expect(excluded[0]?.textContent).toBe('');
    // The second slot has no station yet, so nothing is hidden from it.
    expect(excluded[1]?.textContent).toBe('');
    fireEvent.click(screen.getAllByText('pick-station')[1] as HTMLElement);
    expect(screen.getAllByTestId('taken-evses')[1]?.textContent).toBe('1');
    // Both rows name the station now, so neither may take the whole of it.
    expect(screen.getAllByTestId('station-shared').map((el) => el.textContent)).toEqual([
      'true',
      'true',
    ]);
    fireEvent.click(screen.getByText('common.create'));
    expect(postMock).not.toHaveBeenCalled();
  });

  it('shows when an immediate booking started, and asks how many reservations to cancel', async () => {
    mockList([BOOKING]);
    renderTab();
    const row = (await screen.findByText('Morning Shift')).closest('tr') as HTMLElement;
    // Starts At and Created At: without a start time the booking starts when it is made.
    expect(within(row).getAllByText(BOOKING.createdAt)).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'fleets.cancelFleetReservation' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('fleets.confirmCancelBooking 2')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'fleets.keepBooking' })).toBeTruthy();
  });

  it('sorts a booking without a name by the text it shows', async () => {
    window.history.replaceState(null, '', '/fleets/flt_000000000001?sort=name&order=asc');
    mockList([{ ...BOOKING, name: null }]);
    renderTab();
    await screen.findByText('common.unnamedReservation');
    expect(
      getMock.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes('emptyText=common.unnamedReservation'),
      ),
    ).toBe(true);
  });

  it('sends a reservation name already used in the list', async () => {
    mockList([BOOKING]);
    postMock.mockResolvedValue({
      id: 'frs_000000000002',
      status: 'active',
      confirmed: 1,
      failed: 0,
      total: 1,
      results: [],
    });
    renderTab();
    await screen.findByText('Morning Shift');
    fireEvent.click(screen.getByText('fleets.newBulkReservation'));
    fireEvent.change(await screen.findByLabelText('fleets.fleetReservationName'), {
      target: { value: 'Morning Shift' },
    });
    fireEvent.click(screen.getByText('pick-station'));
    fireEvent.click(screen.getByText('common.create'));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/fleets/flt_000000000001/reservations',
        expect.objectContaining({ name: 'Morning Shift' }),
      );
    });
  });

  it('stops adding stations at the slot limit the API accepts', async () => {
    mockList([]);
    renderTab();
    await screen.findByText('reservations.noReservations');
    fireEvent.click(screen.getByText('fleets.newBulkReservation'));
    const add = await screen.findByText('fleets.addStation');
    for (let i = 1; i < MAX_BULK_RESERVATION_SLOTS + 5; i++) fireEvent.click(add);
    expect(screen.getAllByText('pick-station')).toHaveLength(MAX_BULK_RESERVATION_SLOTS);
    expect(screen.getByText('fleets.maxSlotsReached')).toBeTruthy();
    expect((add.closest('button') as HTMLButtonElement).disabled).toBe(true);
  });
});
