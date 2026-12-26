// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock, post: vi.fn() } };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/components/AuthBranding', () => ({
  AuthBranding: () => null,
  AuthFooter: () => null,
  useAuthBranding: () => ({ companyName: null, companyLogo: null, branding: undefined }),
}));

vi.mock('@/components/SessionCharts', () => ({ SessionCharts: () => null }));

import { ApiError } from '@/lib/api';
import { GuestSession } from '../GuestSession';

function status(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    status: 'charging',
    stationOcppId: 'CS-1',
    evseId: 1,
    isSimulator: true,
    energyDeliveredWh: 54,
    currentCostCents: 55,
    finalCostCents: null,
    taxCents: 4,
    currency: 'USD',
    startedAt: new Date().toISOString(),
    endedAt: null,
    idleStartedAt: new Date().toISOString(),
    ...overrides,
  };
}

function renderSession(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/guest-session/tok1']}>
        <Routes>
          <Route path="/guest-session/:sessionToken" element={<GuestSession />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
});

describe('GuestSession limit reason', () => {
  it('tells the guest the hold amount was reached', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(url.includes('/status/') ? status({ limitReached: 'cost' }) : { data: [] }),
    );
    renderSession();
    expect(await screen.findByText('sessionDetail.limitReached.cost')).toBeTruthy();
  });

  it('shows no reason without a reached limit', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(url.includes('/status/') ? status({ limitReached: null }) : { data: [] }),
    );
    renderSession();
    expect(await screen.findByText('sessionDetail.idle')).toBeTruthy();
    expect(screen.queryByText(/sessionDetail\.limitReached/)).toBeNull();
  });

  it('says after the end that charging ended, not that it is paused', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes('/status/')
          ? status({ status: 'completed', limitReached: 'cost' })
          : { data: [] },
      ),
    );
    renderSession();
    expect(await screen.findByText('sessionDetail.limitEnded.cost')).toBeTruthy();
    expect(screen.queryByText('sessionDetail.limitReached.cost')).toBeNull();
  });
});

describe('GuestSession idle fee', () => {
  it.each([
    [60_000, 'sessionDetail.idleFeeFrom'],
    [-60_000, 'sessionDetail.idleFeeSince'],
  ])('says when the fee begins (%i ms from now)', async (fromNow, text) => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes('/status/')
          ? status({ idleFeeStartsAt: new Date(Date.now() + fromNow).toISOString() })
          : { data: [] },
      ),
    );
    renderSession();
    expect((await screen.findByTestId('idle-fee-note')).textContent).toBe(text);
  });
});

describe('GuestSession link that stopped working', () => {
  it('says the session is not found instead of a lost connection', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let known = true;
    getMock.mockImplementation((url: string) =>
      !url.includes('/status/')
        ? Promise.resolve({ data: [] })
        : known
          ? Promise.resolve(status({}))
          : Promise.reject(new ApiError(404, { code: 'SESSION_NOT_FOUND' })),
    );
    renderSession();
    expect(await screen.findByText('sessionDetail.idle')).toBeTruthy();
    known = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(await screen.findByText('guestSession.notFound')).toBeTruthy();
    expect(screen.queryByTestId('guest-connection-lost')).toBeNull();
    const asked = getMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(
      getMock.mock.calls.filter(([url]) => String(url).includes('/status/')).length,
    ).toBeLessThanOrEqual(asked);
    vi.useRealTimers();
  });
});
