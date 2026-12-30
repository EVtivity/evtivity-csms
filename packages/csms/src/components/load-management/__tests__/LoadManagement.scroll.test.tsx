// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return {
    apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { LoadManagement } from '../LoadManagement';

const station = {
  id: 'cs1',
  stationId: 'STATION-001',
  currentDrawKw: 7,
  allocatedLimitKw: 11,
  maxPowerKw: 22,
  loadPriority: 1,
  loadMinPowerKw: null,
  rateUnit: 'A',
  isOnline: true,
  hasActiveSession: false,
};

const panel = {
  id: 'p1',
  name: 'Main Switchboard',
  breakerRatingAmps: 400,
  voltageV: 400,
  phases: 1,
  maxContinuousKw: 100,
  safetyMarginKw: 5,
  oversubscriptionRatio: 1,
  currentDrawKw: 20,
  availableKw: 75,
  utilization: 0.2,
  totalConnectedKw: 22,
  phaseLoad: null,
  perPhaseCapacityKw: null,
  circuits: [
    {
      id: 'c1',
      name: 'Circuit A',
      breakerRatingAmps: 63,
      maxContinuousKw: 30,
      currentDrawKw: 7,
      availableKw: 23,
      stations: [station],
      unmanagedLoads: [],
    },
  ],
  childPanels: [],
  unmanagedLoads: [],
};

function renderTab(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <LoadManagement siteId="site1" />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('LoadManagement on narrow screens', () => {
  it('keeps the tree compact with the station rows under their circuit', async () => {
    apiMock.get.mockResolvedValue({
      config: { strategy: 'equal_share', isEnabled: true },
      hierarchy: [panel],
      stations: [station],
    });
    renderTab();

    const panelName = await screen.findByText('Main Switchboard');
    const tree = screen.getByTestId('panel-tree-scroll');
    expect(tree.contains(panelName)).toBe(true);
    // The rows wrap in the left pane instead of forcing a sideways-scrolling table.
    expect(tree.className).not.toContain('overflow-x-auto');

    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByTestId('circuit-station-STATION-001')).toBeTruthy();
    // The right pane waits for a selection.
    expect(screen.getByText('loadManagement.selectItem')).toBeTruthy();
  });

  it('renders no tree scroll container without panels', async () => {
    apiMock.get.mockResolvedValue({
      config: null,
      hierarchy: [],
      stations: [],
    });
    renderTab();

    await screen.findByText('loadManagement.noPanelsView');
    expect(screen.queryByTestId('panel-tree-scroll')).toBeNull();
  });
});
