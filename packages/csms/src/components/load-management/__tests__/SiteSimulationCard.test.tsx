// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock, permissions } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return {
    apiMock: { get: vi.fn(), post: vi.fn() },
    permissions: new Set<string>(['stations:write', 'loadManagement:write']),
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return { ...actual, useHasPermission: (perm: string) => permissions.has(perm) };
});

import { SiteSimulationCard, carsError, type SiteSimulationState } from '../SiteSimulationCard';

const available: SiteSimulationState = {
  available: true,
  reason: null,
  simulatorStations: 2,
  onlineSimulatorStations: 2,
  evses: 4,
  run: null,
};

function renderCard(state: SiteSimulationState): void {
  apiMock.get.mockResolvedValue(state);
  apiMock.post.mockResolvedValue({});
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SiteSimulationCard siteId="sit_a" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  permissions.clear();
  permissions.add('stations:write');
  permissions.add('loadManagement:write');
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('carsError', () => {
  it('takes a whole number from 1 to the EVSE count', () => {
    expect(carsError('1', 4)).toBeNull();
    expect(carsError('4', 4)).toBeNull();
    for (const bad of ['', '0', '5', '1.5', 'x']) expect(carsError(bad, 4)).not.toBeNull();
  });
});

describe('SiteSimulationCard', () => {
  it('shows nothing without both permissions and reads nothing', () => {
    permissions.delete('loadManagement:write');
    renderCard(available);
    expect(screen.queryByTestId('site-simulation')).toBeNull();
    expect(apiMock.get).not.toHaveBeenCalled();
  });

  it('shows nothing on a site without simulator stations', async () => {
    renderCard({
      ...available,
      available: false,
      reason: 'no_simulator_stations',
      simulatorStations: 0,
    });
    await vi.waitFor(() => {
      expect(apiMock.get).toHaveBeenCalled();
    });
    expect(screen.queryByTestId('site-simulation')).toBeNull();
  });

  it('names why no run can start and keeps Start disabled', async () => {
    renderCard({ ...available, available: false, reason: 'live_payments' });
    await screen.findByText('loadManagement.simulation.reasonLivePayments');
    const start = screen.getByRole('button', { name: /loadManagement.simulation.start/ });
    expect(start.hasAttribute('disabled')).toBe(true);
  });

  it('starts a run with the car count and run length', async () => {
    renderCard(available);
    const cars = await screen.findByLabelText('loadManagement.simulation.cars');
    fireEvent.change(cars, { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('loadManagement.simulation.runLength'), {
      target: { value: '30' },
    });
    fireEvent.click(screen.getByRole('button', { name: /loadManagement.simulation.start/ }));
    await vi.waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sites/sit_a/simulation', {
        cars: 3,
        runMinutes: 30,
      });
    });
  });

  it('refuses more cars than EVSEs without a request', async () => {
    renderCard(available);
    const cars = await screen.findByLabelText('loadManagement.simulation.cars');
    fireEvent.change(cars, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /loadManagement.simulation.start/ }));
    expect(await screen.findByText(/loadManagement.simulation.carsRange/)).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('stops a running run after the confirmation', async () => {
    renderCard({
      ...available,
      available: false,
      run: {
        id: 'ssr_1',
        status: 'running',
        cars: 2,
        startsAt: '2026-12-02T10:00:00.000Z',
        endsAt: '2026-12-02T12:00:00.000Z',
      },
    });
    const running = await screen.findByTestId('site-simulation-running');
    fireEvent.click(
      within(running).getByRole('button', { name: /loadManagement.simulation.stop/ }),
    );
    expect(apiMock.post).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /loadManagement.simulation.stop/ }));
    await vi.waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sites/sit_a/simulation/stop', {});
    });
  });
});
