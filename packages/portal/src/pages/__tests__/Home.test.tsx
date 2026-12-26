// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: { get: getMock, post: vi.fn() } }));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/timezone', () => ({ useDriverTimezone: () => 'UTC' }));
vi.mock('@/components/fleet/FleetInvitationsNotice', () => ({
  FleetInvitationsNotice: () => null,
}));

import { Home } from '../Home';

const SESSION = {
  id: 'ses-1',
  stationName: 'Main Street 1',
  startedAt: '2026-10-11T10:00:00Z',
  energyDeliveredWh: '12000',
  finalCostCents: 500,
  taxCents: null,
  currentCostCents: null,
  status: 'completed',
  currency: 'USD',
};

function serve(sessions: unknown[]): void {
  getMock.mockImplementation((url: string) => {
    if (url.startsWith('/v1/portal/sessions')) {
      return Promise.resolve({ data: sessions, total: sessions.length });
    }
    if (url.startsWith('/v1/portal/chargers/sessions/active')) {
      return Promise.resolve({ data: [] });
    }
    return Promise.resolve({});
  });
}

function renderHome(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Home />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Home recent sessions', () => {
  afterEach(() => {
    cleanup();
    getMock.mockReset();
  });

  it('links View All to the Activity page, the full session history', async () => {
    serve([SESSION]);
    renderHome();
    const link = await screen.findByTestId('home-sessions-view-all');
    expect(link.getAttribute('href')).toBe('/activity');
    expect(link.textContent).toBe('home.viewAllSessions');
  });
});

describe('Home running session', () => {
  afterEach(() => {
    cleanup();
    getMock.mockReset();
  });

  it('shows what it costs so far', async () => {
    serve([]);
    const answer = getMock.getMockImplementation() as (url: string) => Promise<unknown>;
    getMock.mockImplementation((url: string) =>
      url === '/v1/portal/chargers/sessions/active'
        ? Promise.resolve({
            data: [{ id: 'ses-9', stationName: 'CS-1', currentCostCents: 321, currency: 'USD' }],
          })
        : answer(url),
    );
    renderHome();
    const card = (await screen.findByText('home.activeSession')).closest('a');
    expect(card?.textContent).toContain('$3.21');
  });
});
