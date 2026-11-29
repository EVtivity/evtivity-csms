// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { LoadManagement } from '../LoadManagement';

interface AllocationLogRow {
  stationId: string;
  stationDbId: string | null;
  unitName: string | null;
  evseNumber: number | null;
  scope: 'station' | 'evse';
  allocatedKw: number;
  limitA: number | null;
  rateUnit: 'A' | 'W' | null;
  profileId: number | null;
  stackLevel: number | null;
  purpose: string | null;
  reason: string | null;
}

const STATION_ROW = (stationId: string, allocatedKw: number): AllocationLogRow => ({
  stationId,
  stationDbId: 'sta_1',
  unitName: null,
  evseNumber: null,
  scope: 'station',
  allocatedKw,
  limitA: null,
  rateUnit: 'W',
  profileId: 1000000000,
  stackLevel: 1,
  purpose: 'ChargingStationMaxProfile',
  reason: 'idle_allowance',
});

const EVSE_ROW = (
  stationId: string,
  unitName: string | null,
  evseNumber: number,
  allocatedKw: number,
  limitA: number | null,
): AllocationLogRow => ({
  stationId,
  stationDbId: 'sta_1',
  unitName,
  evseNumber,
  scope: 'evse',
  allocatedKw,
  limitA,
  rateUnit: limitA != null ? 'A' : 'W',
  profileId: 1000000002 + evseNumber,
  stackLevel: 1,
  purpose: 'TxDefaultProfile',
  reason: 'evse_default',
});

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

function mockHistory(history: { data: unknown[]; total: number }): void {
  apiMock.get.mockImplementation((url: string) => {
    if (url.includes('/load-management/history')) {
      return history;
    }
    return { config: { strategy: 'equal_share', isEnabled: true }, hierarchy: [], stations: [] };
  });
}

async function openHistory(): Promise<void> {
  renderTab();
  await screen.findByText('loadManagement.noPanels');
  fireEvent.click(screen.getByRole('button', { name: 'loadManagement.show' }));
  await screen.findByRole('button', { name: 'loadManagement.hide' });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('LoadManagement allocations history', () => {
  it('shows one row per station limit and one per EVSE limit with its box', async () => {
    mockHistory({
      data: [
        {
          id: 1,
          createdAt: '2026-11-28T10:00:00.000Z',
          strategy: 'equal_share',
          totalDrawKw: 12.5,
          availableKw: 7.5,
          siteLimitKw: 20,
          rows: [
            STATION_ROW('CS-1278', 5.5),
            STATION_ROW('CS-0912', 4.9),
            EVSE_ROW('CS-0912', 'Box 1', 1, 4.9, null),
            EVSE_ROW('CS-0912', 'Box 2', 3, 4.14, 6),
          ],
        },
        {
          id: 2,
          createdAt: '2026-11-28T09:00:00.000Z',
          strategy: 'priority_based',
          totalDrawKw: 10,
          availableKw: 10,
          siteLimitKw: 20,
          rows: [STATION_ROW('CS-3002', 3.3)],
        },
      ],
      total: 2,
    });
    await openHistory();

    const stationId = await screen.findByText('CS-1278');
    expect(stationId.textContent).toBe('CS-1278');
    expect(stationId.closest('div')?.textContent).toContain('5.5 kW');
    expect(screen.getByText('CS-0912').closest('div')?.textContent).toContain('4.9 kW');
    // The EVSE rows stay collapsed until the station opens.
    expect(screen.queryByText('Box 1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /CS-0912/ }));
    // The EVSE rows sit under their boxes with their limit in the sent unit.
    expect(screen.getByText('Box 1')).toBeTruthy();
    expect(screen.getByText('loadManagement.evse 1').closest('div')?.textContent).toContain(
      '4.9 kW',
    );
    expect(screen.getByText('Box 2')).toBeTruthy();
    expect(screen.getByText('loadManagement.evse 3').closest('div')?.textContent).toContain(
      '6.0 A',
    );
    expect(screen.getByText('CS-3002').closest('div')?.textContent).toContain('3.3 kW');
  });

  it('opens the charging profile dialog from a row eye button', async () => {
    mockHistory({
      data: [
        {
          id: 1,
          createdAt: '2026-11-28T10:00:00.000Z',
          strategy: 'equal_share',
          totalDrawKw: 0,
          availableKw: 10,
          siteLimitKw: 20,
          rows: [STATION_ROW('CS-1278', 5.5)],
        },
      ],
      total: 1,
    });
    await openHistory();
    await screen.findByText('CS-1278');
    fireEvent.click(screen.getByRole('button', { name: 'common.view' }));
    expect(screen.getByRole('heading', { name: 'stations.chargingProfileDetails' })).toBeTruthy();
    expect(screen.getByText(/chargingProfilePurpose/)).toBeTruthy();
  });

  it('keeps the strategy badge and the Draw, Available and Site Limit figures', async () => {
    mockHistory({
      data: [
        {
          id: 1,
          createdAt: '2026-11-28T10:00:00.000Z',
          strategy: 'priority_based',
          totalDrawKw: 12.5,
          availableKw: 7.5,
          siteLimitKw: 20,
          rows: [STATION_ROW('CS-1278', 5.5)],
        },
      ],
      total: 1,
    });
    await openHistory();

    expect(await screen.findByText('loadManagement.priorityBased')).toBeTruthy();
    expect(screen.getByText(/loadManagement\.historyDraw/).textContent).toContain('12.5');
    expect(screen.getByText(/loadManagement\.historyAvailable/).textContent).toContain('7.5');
    expect(screen.getByText(/loadManagement\.historyLimit/).textContent).toContain('20');
  });

  it('shows the empty state when there is no history', async () => {
    mockHistory({ data: [], total: 0 });
    await openHistory();

    expect(await screen.findByText('loadManagement.noAllocations')).toBeTruthy();
    expect(screen.queryByText(/common\.pageOf/)).toBeNull();
  });

  it('pages the history and fetches the next page', async () => {
    mockHistory({
      data: [
        {
          id: 1,
          createdAt: '2026-11-28T10:00:00.000Z',
          strategy: 'equal_share',
          totalDrawKw: 12.5,
          availableKw: 7.5,
          siteLimitKw: 20,
          rows: [STATION_ROW('CS-1278', 5.5)],
        },
      ],
      total: 25,
    });
    await openHistory();

    expect((await screen.findByText(/common\.pageOf/)).textContent).toContain('"totalPages":2');
    fireEvent.click(screen.getByRole('button', { name: 'common.next' }));
    await vi.waitFor(() => {
      expect(apiMock.get).toHaveBeenCalledWith(
        expect.stringContaining('/load-management/history?page=2'),
      );
    });
  });

  it('hides the history again on Hide', async () => {
    mockHistory({
      data: [
        {
          id: 1,
          createdAt: '2026-11-28T10:00:00.000Z',
          strategy: 'equal_share',
          totalDrawKw: 12.5,
          availableKw: 7.5,
          siteLimitKw: 20,
          rows: [STATION_ROW('CS-1278', 5.5)],
        },
      ],
      total: 1,
    });
    await openHistory();
    await screen.findByText('CS-1278');

    fireEvent.click(screen.getByRole('button', { name: 'loadManagement.hide' }));
    await vi.waitFor(() => {
      expect(screen.queryByText('CS-1278')).toBeNull();
    });
  });
});
