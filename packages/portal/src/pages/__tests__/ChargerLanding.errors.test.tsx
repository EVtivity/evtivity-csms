// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock, postMock, translation } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  translation: { t: (key: string) => key, i18n: { language: 'en' } },
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock },
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => translation,
}));
vi.mock('@/components/AuthBranding', () => ({
  AuthBranding: () => null,
  AuthFooter: () => null,
  useAuthBranding: () => ({ companyName: null, companyLogo: null, branding: undefined }),
}));
vi.mock('@/hooks/use-station-events', () => ({ useStationEvents: vi.fn() }));

import { ApiError } from '@/lib/api';
import { STATION_POLL_FALLBACK_MS } from '@/lib/live-refresh';
import { OWN_SESSION_WAIT_MS } from '@/hooks/use-guest-start';
import { ChargerLanding } from '../ChargerLanding';

const charger = {
  stationId: 'CS-1',
  siteId: null,
  model: null,
  isOnline: true,
  isSimulator: false,
  siteName: 'Garage',
  siteAddress: null,
  siteCity: null,
  siteState: null,
  evse: {
    evseId: 1,
    connectors: [
      {
        connectorId: 1,
        connectorType: 'cType2',
        maxPowerKw: 22,
        maxCurrentAmps: 32,
        status: 'available',
      },
    ],
    reservationExpiresAt: null,
  },
  maintenance: null,
  stationUnavailable: false,
};
const CHARGER = '/v1/portal/chargers/CS-1/evse/1';
const CONFIG = '/v1/portal/guest/charger-config/CS-1/1';
const busy = () => new ApiError(429, { code: 'RATE_LIMITED' });

let answers: Record<string, () => Promise<unknown>>;
let chargerRequests = 0;

function renderPage(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/charge/CS-1/1']}>
        <Routes>
          <Route path="/charge/:stationId/:evseId" element={<ChargerLanding />} />
          <Route path="/guest-session/:sessionToken" element={<p>guest session page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  chargerRequests = 0;
  answers = {
    [CHARGER]: () => Promise.resolve(charger),
    [CONFIG]: () => Promise.resolve({ isFree: false, paymentEnabled: true }),
  };
  getMock.mockImplementation((path: string) => {
    if (path === CHARGER) chargerRequests++;
    return answers[path]?.() ?? Promise.reject(new ApiError(404, null));
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the guest charger page', () => {
  it('keeps the charger it shows when a refresh is refused', async () => {
    renderPage();
    expect(await screen.findByText('CS-1')).toBeTruthy();
    answers[CHARGER] = () => Promise.reject(busy());
    await act(() => vi.advanceTimersByTimeAsync(STATION_POLL_FALLBACK_MS + 1000));
    expect(chargerRequests).toBe(2);
    expect(screen.getByText('CS-1')).toBeTruthy();
    expect(screen.queryByText('charger.notFound')).toBeNull();
  });

  it('asks by itself at most four times a minute', async () => {
    renderPage();
    await screen.findByText('CS-1');
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(chargerRequests).toBeLessThanOrEqual(4);
  });

  it('says "not found" only when the charger does not exist', async () => {
    answers[CHARGER] = () => Promise.reject(new ApiError(404, { code: 'STATION_NOT_FOUND' }));
    renderPage();
    expect(await screen.findByText('charger.notFound')).toBeTruthy();
  });

  it('offers Retry when the first load is refused by the busy limit', async () => {
    answers[CHARGER] = () => Promise.reject(busy());
    renderPage();
    expect(await screen.findByText('common.retry')).toBeTruthy();
    expect(screen.queryByText('charger.notFound')).toBeNull();
  });

  it('sends the guest to an account when guest charging is off', async () => {
    answers[CONFIG] = () => Promise.reject(new ApiError(403, { code: 'GUEST_CHARGING_DISABLED' }));
    renderPage();
    expect(await screen.findByTestId('guest-account-prompt')).toBeTruthy();
    expect(screen.queryByTestId('guest-config-error')).toBeNull();
  });

  it('names a reservation that begins soon before anything else is asked', async () => {
    const ask = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        Response.json(
          { code: 'RESERVATION_BUFFER_ACTIVE', error: 'Reserved soon' },
          { status: 409 },
        ),
      );
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'charger.payWithCard' }));
    expect(await screen.findByText('Reserved soon')).toBeTruthy();
    expect(
      ask.mock.calls.map(([url]) => (url instanceof Request ? url.url : url.toString())),
    ).toEqual([expect.stringMatching(/\/v1\/portal\/guest\/check-status\/CS-1\/1$/)]);
    // Neither the form for the credit card nor the question for the cable.
    expect(screen.getByRole('button', { name: 'charger.payWithCard' })).toBeTruthy();
    expect(screen.queryByText('charger.evNotDetectedTitle')).toBeNull();
    ask.mockRestore();
  });

  it('goes back to the running session when the code is scanned again', async () => {
    localStorage.setItem('evtivity.guestStart:CS-1:1', 'a'.repeat(64));
    postMock.mockResolvedValue({
      result: 'session',
      sessionToken: 'tok',
      sessionStatus: 'charging',
    });
    renderPage();
    expect(await screen.findByText('guest session page')).toBeTruthy();
    expect(postMock).toHaveBeenCalledWith('/v1/portal/guest/start-result/CS-1/1', {
      startKey: 'a'.repeat(64),
    });
  });

  it('goes on after some seconds when nobody answers about an earlier start, and asks again on demand', async () => {
    localStorage.setItem('evtivity.guestStart:CS-1:1', 'a'.repeat(64));
    postMock.mockReset().mockRejectedValue(new TypeError('Failed to fetch'));
    renderPage();
    await act(() => vi.advanceTimersByTimeAsync(OWN_SESSION_WAIT_MS - 1000));
    expect(screen.queryByTestId('charger-title')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1500));
    // The page works, and says that a session may still run.
    expect(screen.getByTestId('charger-title')).toBeTruthy();
    expect(screen.getByTestId('guest-own-unknown').textContent).toContain(
      'guest.ownSessionUnknown',
    );
    // The key stays: the answer may come.
    expect(localStorage.getItem('evtivity.guestStart:CS-1:1')).not.toBeNull();
    postMock.mockResolvedValue({
      result: 'session',
      sessionToken: 'tok',
      sessionStatus: 'charging',
    });
    fireEvent.click(screen.getByRole('button', { name: 'guest.askAgain' }));
    expect(await screen.findByText('guest session page')).toBeTruthy();
  });
});
