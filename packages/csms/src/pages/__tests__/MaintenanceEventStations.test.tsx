// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn<(url: string) => Promise<unknown>>() }));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock },
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => null, useHasPermission: () => true }));

import { ApiError } from '@/lib/api';
import { MaintenanceEventStations } from '../MaintenanceEventStations';

function show(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/sites/sit_1/maintenance/mnt_1']}>
        <Routes>
          <Route
            path="/sites/:siteId/maintenance/:eventId"
            element={<MaintenanceEventStations />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('the station results of a maintenance window', () => {
  it('names an unknown window, and offers Retry when they cannot be loaded', async () => {
    getMock.mockRejectedValue(new ApiError(404, { code: 'MAINTENANCE_NOT_FOUND', error: 'Gone' }));
    show();
    expect((await screen.findByTestId('error-state')).textContent).toContain('Gone');
    expect(screen.queryByText('maintenance.noStationResults')).toBeNull();
    cleanup();
    getMock.mockRejectedValue(new ApiError(500, null));
    show();
    expect(await screen.findByRole('button', { name: 'common.retry' })).toBeTruthy();
  });

  it('says that there are none yet only for a window that has none', async () => {
    getMock.mockImplementation((url) =>
      url.includes('/stations?')
        ? Promise.resolve({ data: [], total: 0 })
        : Promise.reject(new ApiError(500, null)),
    );
    show();
    expect(await screen.findByText('maintenance.noStationResults')).toBeTruthy();
  });
});
