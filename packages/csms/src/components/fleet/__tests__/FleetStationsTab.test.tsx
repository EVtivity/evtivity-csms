// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return { getMock: vi.fn() };
});

vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  useHasPermission: () => true,
  useHasAllSiteAccess: () => true,
  useIsFleetUser: () => false,
}));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock, delete: vi.fn() } };
});

import { FleetStationsTab } from '../FleetStationsTab';

function station(stationId: string): Record<string, unknown> {
  return {
    id: `sta_${stationId}`,
    stationId,
    siteId: null,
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
});
