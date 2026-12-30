// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The start of a signed-in driver: a lost reply is never read as a refusal, and a busy port
// offers no start.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock, postMock } = vi.hoisted(() => ({ getMock: vi.fn(), postMock: vi.fn() }));

vi.mock('@/lib/api', async (original) => ({
  ...(await original<object>()),
  api: { get: getMock, post: postMock, delete: vi.fn() },
}));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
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

type Sessions = { id: string; stationId: string }[];

let status = 'preparing';
let sessions: () => Promise<{ data: Sessions }>;
let client: QueryClient;

async function open(): Promise<void> {
  getMock.mockImplementation((url: string) => {
    if (url === '/v1/portal/chargers/CS-1')
      return Promise.resolve({
        stationId: 'CS-1',
        siteId: null,
        isOnline: true,
        isSimulator: false,
        siteAddress: null,
        paymentEnabled: false,
        evses: [
          {
            evseId: 1,
            connectors: [{ connectorId: 1, connectorType: 'Type2', maxPowerKw: '22', status }],
            reservationExpiresAt: null,
            reserved: false,
            reservedByMe: false,
          },
        ],
        maintenance: null,
        stationUnavailable: false,
      });
    if (url === '/v1/portal/chargers/sessions/active') return sessions();
    if (url.includes('favorites')) return Promise.resolve({ isFavorite: false });
    if (url.includes('watch')) return Promise.resolve({ isWatching: false });
    return Promise.resolve(null);
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/start/CS-1?evse=1']}>
        <Routes>
          <Route path="/start/:stationId" element={<ChargerDetail />} />
          <Route path="/sessions/:id" element={<p>the session page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await settle(0);
}

async function settle(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function refuseStart(err: Error): void {
  postMock.mockImplementation((url: string) =>
    url.endsWith('/start')
      ? Promise.reject(err)
      : Promise.resolve({ connectorStatus: 'preparing' }),
  );
}

async function tapStart(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'stationDetail.startCharging' }));
  await settle(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  status = 'preparing';
  sessions = () => Promise.resolve({ data: [] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('a start whose reply is lost', () => {
  it.each([new TypeError('Failed to fetch'), new ApiError(502, null)])(
    'opens the session that started (%s)',
    async (lost) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      refuseStart(lost);
      await open();
      await tapStart();
      expect(screen.getByTestId('driver-start-checking')).toBeTruthy();
      expect(screen.queryByText('stationDetail.failedToStart')).toBeNull();
      // Still no connection at the first question.
      sessions = () => Promise.reject(new TypeError('Failed to fetch'));
      await settle(3000);
      expect(screen.getByTestId('driver-start-checking')).toBeTruthy();
      sessions = () => Promise.resolve({ data: [{ id: 'ses_1', stationId: 'CS-1' }] });
      await settle(3000);
      expect(screen.getByText('the session page')).toBeTruthy();
      expect(postMock.mock.calls.filter(([url]) => String(url).endsWith('/start'))).toHaveLength(1);
    },
  );

  it('offers another try only after the server twice knew of no session', async () => {
    refuseStart(new TypeError('Failed to fetch'));
    await open();
    await tapStart();
    await settle(3000);
    expect(screen.queryByText('stationDetail.startNotConfirmed')).toBeNull();
    await settle(3000);
    expect(screen.getByText('stationDetail.startNotConfirmed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'stationDetail.startCharging' })).toBeTruthy();
  });

  it('gives up when nobody can be asked, and offers no start until the server answers', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    refuseStart(new TypeError('Failed to fetch'));
    await open();
    sessions = () => new Promise(() => undefined);
    await tapStart();
    await settle(120_000);
    expect(screen.getByTestId('driver-start-unchecked')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'stationDetail.openActivity' }).getAttribute('href'),
    ).toBe('/activity');
    const start = screen.getByRole('button', { name: 'stationDetail.startCharging' });
    expect(start.hasAttribute('disabled')).toBe(true);
    // The connection is back and no session was found: the driver may start again.
    sessions = () => Promise.resolve({ data: [] });
    fireEvent.click(screen.getByRole('button', { name: 'guest.askAgain' }));
    await settle(6000);
    expect(screen.queryByTestId('driver-start-unchecked')).toBeNull();
    expect(screen.getByText('stationDetail.startNotConfirmed')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'stationDetail.startCharging' }).hasAttribute('disabled'),
    ).toBe(false);
  });

  it('shows a refusal of the server at once', async () => {
    refuseStart(new ApiError(502, { code: 'START_REJECTED', error: 'Rejected' }));
    await open();
    await tapStart();
    expect(screen.queryByTestId('driver-start-checking')).toBeNull();
    expect(screen.getByText('Rejected')).toBeTruthy();
  });
});

it('names a reservation that begins soon at the first question, and starts nothing', async () => {
  postMock.mockRejectedValue(
    new ApiError(409, { code: 'RESERVATION_BUFFER_ACTIVE', error: 'Reserved soon' }),
  );
  status = 'available';
  await open();
  await tapStart();
  expect(screen.getByText('Reserved soon')).toBeTruthy();
  // No car has to be plugged in first to learn it.
  expect(postMock.mock.calls.map(([url]) => String(url))).toEqual([
    '/v1/portal/chargers/CS-1/evse/1/check-status',
  ]);
  expect(screen.queryByText('charger.evNotDetectedTitle')).toBeNull();
});

describe('a port named by its web address', () => {
  it('offers no start while another session uses it', async () => {
    status = 'charging';
    await open();
    expect(screen.getByTestId('port-refusal').textContent).toBe('errors.EVSE_IN_USE');
    expect(screen.queryByRole('button', { name: 'stationDetail.startCharging' })).toBeNull();
  });

  it('leads the driver to a session of their own there', async () => {
    status = 'charging';
    sessions = () => Promise.resolve({ data: [{ id: 'ses_1', stationId: 'CS-1' }] });
    await open();
    expect(
      screen.getByRole('link', { name: 'reservationDetail.viewSession' }).getAttribute('href'),
    ).toBe('/sessions/ses_1');
  });

  /** The event stream reports a new state of the port. */
  async function portTurns(next: string): Promise<void> {
    status = next;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['station-detail'] });
    });
    await settle(10);
  }

  it("never calls the driver's own charge somebody else's", async () => {
    await open();
    // Started by plugging in, after the page loaded. The answer takes a moment.
    let answer: (value: { data: Sessions }) => void = () => undefined;
    sessions = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    await portTurns('charging');
    expect(screen.getByTestId('port-refusal').textContent).toBe('charger.checkingStatus');
    answer({ data: [{ id: 'ses_2', stationId: 'CS-1' }] });
    await settle(0);
    expect(
      screen.getByRole('link', { name: 'reservationDetail.viewSession' }).getAttribute('href'),
    ).toBe('/sessions/ses_2');
  });

  it('leads to no session that ended, also when the port is busy again', async () => {
    status = 'charging';
    sessions = () => Promise.resolve({ data: [{ id: 'ses_1', stationId: 'CS-1' }] });
    await open();
    expect(screen.getByRole('link', { name: 'reservationDetail.viewSession' })).toBeTruthy();
    sessions = () => Promise.resolve({ data: [] });
    await portTurns('available');
    await portTurns('charging');
    expect(screen.queryByRole('link', { name: 'reservationDetail.viewSession' })).toBeNull();
    expect(screen.getByTestId('port-refusal').textContent).toBe('errors.EVSE_IN_USE');
  });

  it('asks again while the port stays busy', async () => {
    status = 'charging';
    sessions = () => Promise.resolve({ data: [{ id: 'ses_1', stationId: 'CS-1' }] });
    await open();
    sessions = () => Promise.resolve({ data: [] });
    await settle(20_010);
    expect(screen.getByTestId('port-refusal').textContent).toBe('errors.EVSE_IN_USE');
  });
});
