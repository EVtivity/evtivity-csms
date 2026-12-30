// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock, postMock } = vi.hoisted(() => ({ getMock: vi.fn(), postMock: vi.fn() }));

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock, delete: vi.fn() },
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, options?: { id?: number; total?: number }) =>
      options?.id != null
        ? `${key}:${String(options.id)}`
        : options?.total != null
          ? `${key}:${String(options.total)}`
          : key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: (selector: (s: unknown) => unknown) =>
    selector({ isAuthenticated: true, driver: { id: 'drv_1', timezone: 'UTC' } }),
}));
vi.mock('@/lib/fleet-billing', () => ({
  useDriverBilling: () => ({ data: undefined }),
  accountBillingAt: () => null,
}));
vi.mock('@/hooks/use-station-events', () => ({ useStationEvents: () => undefined }));
vi.mock('@/hooks/use-price-display', () => ({ usePriceDisplay: () => 'net' }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { ApiError } from '@/lib/api';
import { ChargerDetail } from '../ChargerDetail';

// GitHub discussion 59: one OCPP 1.6 station, 8 boxes of 2 AC EVSEs.
function evse(evseId: number, unitId: string | null): Record<string, unknown> {
  return {
    evseId,
    unitId,
    connectors: [
      {
        connectorId: 1,
        connectorType: 'Type2',
        maxPowerKw: '11',
        maxCurrentAmps: 16,
        status: 'charging',
      },
    ],
    reservationExpiresAt: null,
    reserved: false,
    reservedByMe: false,
  };
}

const UNITS = Array.from({ length: 8 }, (_, i) => ({
  id: `unt_box${String(i + 1)}`,
  name: `Box ${String(i + 1)}`,
  evseIds: [i * 2 + 1, i * 2 + 2],
  availableCount: 0,
}));

function station(withUnits: boolean): Record<string, unknown> {
  return {
    stationId: 'EM4-MASTER',
    siteId: null,
    model: null,
    isOnline: true,
    isSimulator: false,
    siteName: 'Parkplatz',
    siteAddress: null,
    siteCity: null,
    siteState: null,
    siteContactName: null,
    siteContactEmail: null,
    siteContactPhone: null,
    paymentEnabled: false,
    evses: Array.from({ length: 16 }, (_, i) =>
      evse(i + 1, withUnits ? `unt_box${String(Math.floor(i / 2) + 1)}` : null),
    ),
    units: withUnits ? UNITS : [],
    maintenance: null,
    stationUnavailable: false,
  };
}

let busyCheckHours: number | undefined;
let reservationsOff = false;

/** Quotes to answer in order; without one a free reservation. */
const quotes: Array<Promise<unknown>> = [];

function renderAt(path: string, data: Record<string, unknown>): void {
  getMock.mockImplementation((url: string) => {
    if (url === '/v1/portal/chargers/EM4-MASTER') return Promise.resolve(data);
    if (url === '/v1/portal/features' && reservationsOff) {
      return Promise.resolve({ reservationEnabled: false });
    }
    if (url === '/v1/portal/features' && busyCheckHours != null) {
      return Promise.resolve({ reservationBusyCheckHours: busyCheckHours });
    }
    if (url === '/v1/portal/chargers/sessions/active') return Promise.resolve({ data: [] });
    if (url.includes('/reservation-quote')) {
      return (
        quotes.shift() ??
        Promise.resolve({ currency: 'EUR', reservationFee: null, cancellationFee: null })
      );
    }
    if (url === '/v1/portal/payment-methods') return Promise.resolve([{ id: 1, isDefault: true }]);
    if (url.includes('favorites')) return Promise.resolve({ isFavorite: false, favoriteId: null });
    if (url.includes('watch')) return Promise.resolve({ isWatching: false, watchId: null });
    return Promise.resolve(null);
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/start/:stationId" element={<ChargerDetail />} />
          <Route path="/reservations/new/:stationId" element={<ChargerDetail mode="reserve" />} />
          <Route path="/reservations" element={null} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
  postMock.mockReset();
  busyCheckHours = undefined;
  reservationsOff = false;
});

describe('ChargerDetail while new reservations are off', () => {
  it('says so instead of the reservation form', async () => {
    reservationsOff = true;
    renderAt('/reservations/new/EM4-MASTER', station(false));
    expect(await screen.findByText('reservations.newTurnedOff')).toBeDefined();
    expect(screen.queryByTestId('reserve-timezone')).toBeNull();
  });
});

describe('ChargerDetail station units', () => {
  it('shows one box as its own charger: its name, its EVSEs only', async () => {
    renderAt('/start/EM4-MASTER?unit=unt_box3', station(true));
    expect(await screen.findByText('stationDetail.connectorPort:5')).toBeDefined();
    expect(screen.getByText('stationDetail.connectorPort:6')).toBeDefined();
    expect(screen.queryByText('stationDetail.connectorPort:1')).toBeNull();
    expect(screen.getByTestId('charger-title').textContent).toBe('Box 3');
    expect(screen.getByTestId('charger-station-id').textContent).toBe('EM4-MASTER');
  });

  it('checks and adds the favorite and the watch of the unit', async () => {
    postMock.mockResolvedValue({ id: 1 });
    renderAt('/start/EM4-MASTER?unit=unt_box3', station(true));
    await screen.findByText('stationDetail.connectorPort:5');
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/portal/favorites/check/EM4-MASTER?unitId=unt_box3');
    });
    expect(getMock).toHaveBeenCalledWith(
      '/v1/portal/station-watches/check/EM4-MASTER?unitId=unt_box3',
    );
    fireEvent.click(await screen.findByText('watch.notifyWhenFree'));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/portal/station-watches', {
        stationId: 'EM4-MASTER',
        unitId: 'unt_box3',
      });
    });
  });

  it('names the box of a scanned EVSE and keeps the scanned focus', async () => {
    renderAt('/start/EM4-MASTER?evse=6', station(true));
    expect(await screen.findByText('stationDetail.connectorPort:6')).toBeDefined();
    expect(screen.queryByText('stationDetail.connectorPort:5')).toBeNull();
    expect(screen.getByTestId('charger-title').textContent).toBe('Box 3');
  });

  it('ignores a unit id the station does not have and shows the whole station', async () => {
    renderAt('/start/EM4-MASTER?unit=unt_other', station(true));
    expect(await screen.findByText('stationDetail.connectorPort:1')).toBeDefined();
    expect(screen.getByText('stationDetail.connectorPort:16')).toBeDefined();
    expect(screen.getByTestId('charger-title').textContent).toBe('EM4-MASTER');
  });

  it('shows a station without units as before, with no unit in any request', async () => {
    renderAt('/start/EM4-MASTER', station(false));
    expect(await screen.findByText('stationDetail.connectorPort:16')).toBeDefined();
    expect(screen.getByTestId('charger-title').textContent).toBe('EM4-MASTER');
    expect(screen.queryByTestId('charger-station-id')).toBeNull();
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/portal/favorites/check/EM4-MASTER');
    });
  });

  it('counts the ports of the unit in Show All on a unit page narrowed to one port', async () => {
    renderAt('/start/EM4-MASTER?unit=unt_box3&evse=5', station(true));
    expect(await screen.findByText('stationDetail.showAllConnectors:2')).toBeDefined();
  });

  it('keeps the unit and the port in the location back link', async () => {
    renderAt('/start/EM4-MASTER?unit=unt_box3&evse=5', {
      ...station(true),
      siteId: 'sit_1',
      siteAddress: 'Main Street 1',
    });
    const link = await screen.findByRole('link', { name: /Main Street 1/ });
    const from = new URL(link.getAttribute('href') ?? '', 'http://x').searchParams.get('from');
    expect(from).toBe('/start/EM4-MASTER?unit=unt_box3&evse=5');
  });

  it('says why no port of an offline charger can be chosen, and shows its opening hours', async () => {
    renderAt('/start/EM4-MASTER', {
      ...station(false),
      isOnline: false,
      hoursOfOperation: 'Mo-Fr 5:00-23:00',
      evses: [
        {
          ...evse(1, null),
          connectors: [
            { connectorId: 1, connectorType: 'Type2', maxPowerKw: '11', status: 'available' },
          ],
        },
      ],
    });
    expect((await screen.findByTestId('station-offline-notice')).textContent).toContain(
      'charger.offlineNotice',
    );
    expect(screen.getByTestId('charger-hours').textContent).toContain('Mo-Fr 5:00-23:00');
    expect(screen.queryByText('status.available')).toBeNull();
  });

  it('reserves on the clock of the site, and says which one that is', async () => {
    const now = Date.parse('2026-12-24T08:02:30Z');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      renderAt('/reservations/new/EM4-MASTER', {
        ...station(false),
        timezone: 'Asia/Kolkata',
        evses: [
          {
            ...evse(1, null),
            connectors: [
              { connectorId: 1, connectorType: 'Type2', maxPowerKw: '11', status: 'available' },
            ],
          },
        ],
      });
      expect((await screen.findByTestId('reserve-timezone')).textContent).toContain(
        'charger.restrictionTimezone',
      );
      fireEvent.click(await screen.findByText('stationDetail.connectorPort:1'));
      postMock.mockResolvedValue({});
      const reserve = screen.getByRole('button', { name: 'reservations.reserveConnector' });
      await waitFor(() => {
        expect((reserve as HTMLButtonElement).disabled).toBe(false);
      });
      fireEvent.click(reserve);
      await waitFor(() => {
        expect(postMock).toHaveBeenCalledWith('/v1/portal/reservations', {
          stationId: 'EM4-MASTER',
          evseId: 1,
          startsAt: '2026-12-24T08:10:00.000Z',
          expiresAt: '2026-12-24T09:10:00.000Z',
        });
      });
      // The fields show 13:40 at the site.
      expect(document.body.innerHTML).toContain('2026-12-24');
    } finally {
      clock.mockRestore();
    }
  });

  it('reserves only once the costs of the chosen window and port are on the page', async () => {
    let answer: (quote: unknown) => void = () => undefined;
    const free = { currency: 'EUR', reservationFee: null, cancellationFee: null };
    quotes.push(
      Promise.resolve(free),
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    renderAt('/reservations/new/EM4-MASTER', {
      ...station(false),
      timezone: 'Asia/Kolkata',
      evses: [1, 2].map((id) => ({
        ...evse(id, null),
        connectors: [
          { connectorId: 1, connectorType: 'Type2', maxPowerKw: '11', status: 'available' },
        ],
      })),
    });
    const reserve = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'reservations.reserveConnector' });
    await waitFor(() => {
      expect(reserve().disabled).toBe(false);
    });
    // Another port, another price: the amounts on the page are the ones of before.
    fireEvent.click(await screen.findByText('stationDetail.connectorPort:2'));
    await waitFor(() => {
      expect(reserve().disabled).toBe(true);
    });
    expect(screen.getByTestId('reservation-costs').getAttribute('aria-busy')).toBe('true');
    answer(free);
    await waitFor(() => {
      expect(reserve().disabled).toBe(false);
    });
  });

  it('reserves on the fees it showed, and asks again when they changed', async () => {
    const quote = (termsKey: string, cancellationFee: unknown): unknown => ({
      termsKey,
      currency: 'EUR',
      reservationFee: null,
      cancellationFee,
    });
    // Asked before and after the only port is chosen.
    quotes.push(Promise.resolve(quote('old', null)), Promise.resolve(quote('old', null)));
    renderAt('/reservations/new/EM4-MASTER', {
      ...station(false),
      timezone: 'UTC',
      evses: [
        {
          ...evse(1, null),
          connectors: [
            { connectorId: 1, connectorType: 'Type2', maxPowerKw: '11', status: 'available' },
          ],
        },
      ],
    });
    const reserve = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'reservations.reserveConnector' });
    await waitFor(() => {
      expect(reserve().disabled).toBe(false);
    });
    expect(screen.getByText('reservations.costsNone')).toBeTruthy();
    postMock.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'RESERVATION_FEES_CHANGED',
        details: quote('new', { grossCents: 756, taxRate: 0, windowMinutes: 60, dueNow: false }),
      }),
    );
    fireEvent.click(reserve());
    expect(await screen.findByTestId('reservation-cost-cancel')).toBeTruthy();
    expect(await screen.findByText('reservations.createFailed')).toBeTruthy();
    postMock.mockResolvedValueOnce({ id: 'rsv_1' });
    fireEvent.click(reserve());
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(2);
    });
    expect(
      postMock.mock.calls.map(([, body]) => (body as { agreedTermsKey: string }).agreedTermsKey),
    ).toEqual(['old', 'new']);
  });

  it('reserves a port that is busy now for a later day, and says so at the port', async () => {
    busyCheckHours = 3;
    renderAt('/reservations/new/EM4-MASTER', {
      ...station(false),
      timezone: 'UTC',
      evses: [evse(1, null)],
    });
    const note = async () => (await screen.findByTestId('port-card-note')).textContent;
    expect(await note()).toBe('reservations.portNeedsLaterStart');
    expect(screen.getByTestId('port-card').getAttribute('aria-disabled')).toBe('true');

    const field = (id: string) => document.getElementById(id) as HTMLInputElement;
    const startDay = field('reserve-from').value;
    const later = (days: number) =>
      new Date(new Date(startDay).getTime() + days * 86_400_000).toISOString().slice(0, 10);
    fireEvent.change(field('reserve-to'), { target: { value: later(3) } });
    fireEvent.change(field('reserve-from'), { target: { value: later(2) } });
    await waitFor(async () => {
      expect(await note()).toBe('reservations.portBusyNow');
    });
    // The only port of the page is picked by itself, and can be booked.
    expect(screen.getByTestId('port-card').getAttribute('aria-pressed')).toBe('true');
    const reserve = screen.getByRole<HTMLButtonElement>('button', {
      name: 'reservations.reserveConnector',
    });
    await waitFor(() => {
      expect(reserve.disabled).toBe(false);
    });
    // Back to a start at which the port is still taken.
    fireEvent.change(field('reserve-from'), { target: { value: later(0) } });
    expect(reserve.disabled).toBe(true);
  });
});
