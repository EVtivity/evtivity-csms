// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  // Read access to every page.
  const mocked = { useHasPermission: (p: string) => p.endsWith(':read') };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/timezone', () => ({ formatDateTime: (value: string) => value }));

import { BilledSessionsCard, billedSessions, type BilledSessionLine } from '../BilledSessionsCard';

const LINES: BilledSessionLine[] = [
  {
    sessionId: 'ses_a',
    sessionStationOcppId: 'CP-001',
    sessionStartedAt: '2026-06-01T08:00:00.000Z',
    sessionEnergyWh: 18250,
    totalCents: 700,
  },
  { sessionId: null, totalCents: 300 },
  {
    sessionId: 'ses_b',
    sessionStationOcppId: null,
    sessionStartedAt: null,
    sessionEnergyWh: null,
    totalCents: 250,
  },
  {
    sessionId: 'ses_a',
    sessionStationOcppId: 'CP-001',
    sessionStartedAt: '2026-06-01T08:00:00.000Z',
    sessionEnergyWh: 18250,
    totalCents: 150,
  },
];

function renderCard(lines: BilledSessionLine[] = LINES): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/invoices/inv_1']}>
        <Routes>
          <Route
            path="/invoices/:id"
            element={
              <BilledSessionsCard invoiceId="inv_1" lines={lines} currency="EUR" timezone="UTC" />
            }
          />
          <Route path="/sessions/:id" element={<div>session page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe('billedSessions', () => {
  it('gives each session one row with the net of all its lines, skipping lines without one', () => {
    expect(billedSessions(LINES)).toEqual([
      {
        sessionId: 'ses_a',
        stationOcppId: 'CP-001',
        startedAt: '2026-06-01T08:00:00.000Z',
        energyWh: 18250,
        netCents: 850,
      },
      { sessionId: 'ses_b', stationOcppId: null, startedAt: null, energyWh: null, netCents: 250 },
    ]);
  });
});

describe('BilledSessionsCard', () => {
  it('lists station, start, energy and amount of each billed session', () => {
    renderCard();
    const row = screen.getByTestId('billed-session-row-ses_a');
    expect(within(row).getByText('CP-001')).toBeDefined();
    expect(within(row).getByText('2026-06-01T08:00:00.000Z')).toBeDefined();
    expect(row.textContent).toContain('18.3 kWh');
    expect(row.textContent).toContain('8.50');
    expect(
      within(screen.getByTestId('billed-session-row-ses_b')).getByText('common.unnamedStation'),
    ).toBeDefined();
  });

  it('opens the session page from a row', async () => {
    renderCard();
    fireEvent.click(
      within(screen.getByTestId('billed-session-row-ses_a')).getByTestId('row-click-target'),
    );
    expect(await screen.findByText('session page')).toBeDefined();
  });

  it('renders nothing for an invoice without session lines', () => {
    renderCard([{ sessionId: null, totalCents: 100 }]);
    expect(screen.queryByTestId('billed-sessions-card')).toBeNull();
  });
});
