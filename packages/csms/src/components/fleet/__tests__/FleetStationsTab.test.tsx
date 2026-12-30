// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, deleteMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return { getMock: vi.fn(), deleteMock: vi.fn() };
});

vi.mock('@/lib/auth', async (importOriginal) => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: () => true,
    useHasAllSiteAccess: () => true,
    useIsFleetUser: () => false,
  };
  return {
    ...(await importOriginal<typeof import('@/lib/auth')>()),
    ...mocked,
    useAuth: mockUseAuth(mocked),
  };
});
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock, delete: deleteMock } };
});

import { ApiError } from '@/lib/api';
import { FleetStationsTab } from '../FleetStationsTab';

function station(stationId: string): Record<string, unknown> {
  return {
    id: `sta_${stationId}`,
    stationId,
    siteId: 'sit_1',
    siteName: 'North Depot',
    model: null,
    securityProfile: 1,
    ocppProtocol: 'ocpp2.1',
    status: 'available',
    statusReason: null,
    connectorCount: 1,
    connectorTypes: [],
    isOnline: true,
    lastHeartbeat: null,
    createdAt: '2026-12-01T10:00:00Z',
  };
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
  deleteMock.mockReset();
});

function listCalls(): string[] {
  return getMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.startsWith('/v1/fleets/flt_1/stations?'));
}

describe('FleetStationsTab', () => {
  it('pages the fleet stations on the server: Next asks for page 2', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.startsWith('/v1/fleets/flt_1/stations?')
          ? { data: [station(url.includes('page=2') ? 'CS-B' : 'CS-A')], total: 15 }
          : { data: [], total: 0 },
      ),
    );
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <FleetStationsTab fleetId="flt_1" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect((await screen.findAllByText('CS-A')).length).toBeGreaterThan(0);
    expect(listCalls()[0]).toMatch(/[?&]page=1&limit=10/);
    fireEvent.click(screen.getByRole('button', { name: /common\.next/ }));
    await waitFor(() => {
      expect(listCalls().some((url) => /[?&]page=2(&|$)/.test(url))).toBe(true);
    });
    expect((await screen.findAllByText('CS-B')).length).toBeGreaterThan(0);
  });

  it('keeps the question open with the reason of a refusal, and closes it once removed', async () => {
    getMock.mockResolvedValue({ data: [station('CS-A')], total: 1 });
    deleteMock.mockRejectedValueOnce(
      new ApiError(404, { error: 'Station not in fleet', code: 'STATION_NOT_FOUND' }),
    );
    deleteMock.mockResolvedValueOnce({});
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <FleetStationsTab fleetId="flt_1" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const ask = async (): Promise<HTMLElement> => {
      expect(await screen.findByText('North Depot')).toBeTruthy();
      fireEvent.click(
        (await screen.findAllByRole('button', { name: /removeStation/ }))[0] as HTMLElement,
      );
      return screen.findByRole('dialog');
    };
    let dialog = await ask();
    fireEvent.click(within(dialog).getByRole('button', { name: 'fleets.removeStation' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(deleteMock).toHaveBeenCalledWith('/v1/fleets/flt_1/stations/sta_CS-A');

    // Cancelled and asked again, the old reason is gone.
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    dialog = await ask();
    expect(within(dialog).queryByRole('alert')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'fleets.removeStation' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(deleteMock).toHaveBeenCalledTimes(2);
  });
});
