// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The delete question names what goes with the vehicle, and asks for it only when it opens.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const get = vi.hoisted(() => vi.fn());
vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
});
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

import { signInReadEverything, signOutTestViewer } from '@/__tests__/helpers/auth-state';
import { useAuth } from '@/lib/auth';
import { VehicleDetail } from '../VehicleDetail';

const USAGE = '/v1/drivers/drv_1/vehicles/veh_1/usage';

afterEach(() => {
  cleanup();
  signOutTestViewer();
  vi.clearAllMocks();
});

function openQuestion(usage: () => Promise<unknown>): void {
  signInReadEverything();
  useAuth.setState((s) => ({ permissions: [...s.permissions, 'drivers:write'] }));
  get.mockImplementation((url: string) => {
    if (url === USAGE) return usage();
    if (url === '/v1/drivers/drv_1/vehicles/veh_1') {
      return Promise.resolve({ id: 'veh_1', driverId: 'drv_1', make: 'BYD', model: 'K9' });
    }
    if (url === '/v1/drivers/drv_1') {
      return Promise.resolve({ id: 'drv_1', firstName: 'Rosa', lastName: 'Medina' });
    }
    return Promise.resolve({ data: [], total: 0, makes: [], models: [] });
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/drivers/drv_1/vehicles/veh_1']}>
        <Routes>
          <Route path="/drivers/:id/vehicles/:vehicleId" element={<VehicleDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function clickDelete(): Promise<void> {
  const button = await screen.findByRole('button', { name: /common\.delete|vehicles\.delete/ });
  // Not loaded with the page.
  expect(get).not.toHaveBeenCalledWith(USAGE);
  fireEvent.click(button);
}

describe('deleting a vehicle', () => {
  it('says so when it could not check what is planned', async () => {
    openQuestion(() => Promise.reject(new Error('down')));
    await clickDelete();
    expect(await screen.findByText('vehicles.deleteUsageUnknown')).toBeDefined();
  });

  it('loads what goes with it when the question opens, and warns about other sites', async () => {
    openQuestion(() =>
      Promise.resolve({ plannedDepartures: 1, schedules: 0, sessions: 3, usedAtOtherSites: true }),
    );
    await clickDelete();
    expect(await screen.findByText(/deleteTakesAlong .*"departures":1/)).toBeDefined();
    expect(screen.getByText(/deleteKeepsSessions .*"count":3/)).toBeDefined();
    expect(screen.getByText('vehicles.deleteOtherSites')).toBeDefined();
  });
});
