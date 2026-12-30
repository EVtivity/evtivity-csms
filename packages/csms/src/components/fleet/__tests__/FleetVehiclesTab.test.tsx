// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const h = vi.hoisted(() => ({
  get: vi.fn(),
  del: vi.fn(),
  perms: new Set<string>(),
  fleetUser: false,
  allSites: true,
}));

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (p: string) => h.perms.has(p),
    useIsFleetUser: () => h.fleetUser,
    useHasAllSiteAccess: () => h.allSites,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, o?: { name?: string }) => (o?.name != null ? `${key} ${o.name}` : key),
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return { api: { get: h.get, post: vi.fn(), patch: vi.fn(), delete: h.del }, ApiError };
});
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDate: (value: string) => value,
  formatDateTime: (value: string) => value,
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { ApiError } from '@/lib/api';
import { FleetVehiclesTab } from '../FleetVehiclesTab';

afterEach(() => {
  cleanup();
});

describe('FleetVehiclesTab', () => {
  it('says that Remove takes the driver out of the fleet, shows a refusal in the question, and does that', async () => {
    h.perms = new Set(['fleets:read', 'fleets:write']);
    h.del.mockRejectedValueOnce(
      new ApiError(404, { error: 'Driver not in fleet', code: 'DRIVER_NOT_FOUND' }),
    );
    h.del.mockResolvedValueOnce({});
    h.get.mockResolvedValue({
      data: [
        {
          id: 'veh_1',
          driverId: 'drv_1',
          driverName: 'Ana Lee',
          make: 'BYD',
          model: 'K9',
          year: '2024',
          vin: null,
          licensePlate: 'BUS-12',
        },
      ],
      total: 1,
    });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter initialEntries={['/fleets/flt_1']}>
          <FleetVehiclesTab fleetId="flt_1" canManageMembers />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'fleets.removeDriver' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('fleets.removeDriverTitle')).toBeTruthy();
    expect(within(dialog).getByText('fleets.confirmRemoveDriver Ana Lee')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'fleets.removeDriver' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(h.del).toHaveBeenCalledWith('/v1/fleets/flt_1/drivers/drv_1');
    expect(within(dialog).getByText('fleets.confirmRemoveDriver Ana Lee')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'fleets.removeDriver' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(h.del).toHaveBeenCalledTimes(2);
  });
});
