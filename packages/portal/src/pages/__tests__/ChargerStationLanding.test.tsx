// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock },
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/components/AuthBranding', () => ({
  AuthBranding: () => null,
  AuthFooter: () => null,
  useAuthBranding: () => ({ companyName: null, companyLogo: null, branding: undefined }),
}));
vi.mock('@/hooks/use-station-events', () => ({ useStationEvents: vi.fn() }));

import { ChargerStationLanding } from '../ChargerStationLanding';

const connector = {
  connectorId: 1,
  connectorType: 'cType2',
  maxPowerKw: 22,
  maxCurrentAmps: 32,
  status: 'available',
};
const station = {
  stationId: 'CS-1',
  siteId: null,
  model: null,
  isOnline: true,
  siteName: 'Garage',
  siteAddress: null,
  siteCity: null,
  siteState: null,
  evses: [
    { evseId: 1, unitId: 'uni_1', connectors: [connector], reservationExpiresAt: null },
    { evseId: 2, unitId: 'uni_2', connectors: [connector], reservationExpiresAt: null },
  ],
  units: [
    { id: 'uni_1', name: 'Box Left', evseIds: [1], availableCount: 1 },
    { id: 'uni_2', name: 'Box Right', evseIds: [2], availableCount: 1 },
  ],
  maintenance: null,
  stationUnavailable: false,
};

function renderPage(path: string): void {
  getMock.mockResolvedValue(station);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/charge/:stationId" element={<ChargerStationLanding />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('the guest station page of a station with several boxes', () => {
  it('names the box of each port', async () => {
    renderPage('/charge/CS-1');
    const notes = await screen.findAllByTestId('port-card-note');
    expect(notes.map((note) => note.textContent)).toEqual(['Box Left', 'Box Right']);
  });

  it('leaves the name to the heading when the page shows one box', async () => {
    renderPage('/charge/CS-1?unit=uni_2');
    expect(await screen.findByText('Box Right')).toBeTruthy();
    expect(screen.queryByTestId('port-card-note')).toBeNull();
  });
});
