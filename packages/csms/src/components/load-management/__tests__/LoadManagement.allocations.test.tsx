// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { TFunction } from 'i18next';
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

import { LoadManagement, awaitingReadingStations, historyProfileLabel } from '../LoadManagement';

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
  reply?: 'accepted' | 'rejected' | 'not_sent' | null;
  notSentCause?: 'awaiting_reading' | null;
  awaitingReadingFrom?: string[] | null;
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
  reason: 'idle',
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
  await screen.findByText('loadManagement.noPanelsView');
  fireEvent.click(screen.getByRole('tab', { name: 'loadManagement.tabs.allocation' }));
  await screen.findByTestId('allocations-history');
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
    // The toggle holds no other button, and a station without EVSE rows has no toggle.
    expect(document.querySelectorAll('button button')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'CS-1278' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'CS-0912' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    // The EVSE rows sit under their boxes with their limit in the sent unit.
    expect(screen.getByText('Box 1')).toBeTruthy();
    expect(screen.getByText('loadManagement.evse 1').closest('div')?.textContent).toContain(
      '4.9 kW',
    );
    // Each EVSE row names the profile it sent.
    expect(screen.getByText('loadManagement.evse 1').closest('div')?.textContent).toContain(
      'loadManagement.limitMethodTxDefault {"level":1}',
    );
    expect(screen.getByText('Box 2')).toBeTruthy();
    expect(screen.getByText('loadManagement.evse 3').closest('div')?.textContent).toContain(
      '6.0 A',
    );
    expect(screen.getByText('CS-3002').closest('div')?.textContent).toContain('3.3 kW');
  });

  it('says a held raise was not sent while it waits for a reading from another station', async () => {
    mockHistory({
      data: [
        {
          id: 1,
          createdAt: '2026-11-28T10:00:00.000Z',
          strategy: 'equal_share',
          totalDrawKw: 0,
          availableKw: 10,
          siteLimitKw: 20,
          rows: [
            {
              ...EVSE_ROW('CS-HELD', 'Box 1', 1, 4.1, 6),
              reply: 'not_sent',
              notSentCause: 'awaiting_reading',
              awaitingReadingFrom: ['CS-LOWERED'],
            },
            { ...STATION_ROW('CS-OTHER', 3.3), reply: 'not_sent', notSentCause: null },
          ],
        },
      ],
      total: 1,
    });
    await openHistory();
    const line = await screen.findByTestId('allocation-not-sent-CS-HELD');
    expect(line.textContent).toContain('loadManagement.replyStates.not_sent_awaiting_reading');
    expect(line.textContent).toContain('CS-LOWERED');
    // A limit not sent for another cause names no reading.
    expect(screen.queryByTestId('allocation-not-sent-CS-OTHER')).toBeNull();
  });

  it('lists each station a group waits for once, only from held raises', () => {
    const held = (from: string[]): AllocationLogRow => ({
      ...EVSE_ROW('CS-HELD', null, 1, 4.1, 6),
      reply: 'not_sent',
      notSentCause: 'awaiting_reading',
      awaitingReadingFrom: from,
    });
    expect(
      awaitingReadingStations([
        held(['CS-A']),
        held(['CS-A', 'CS-B']),
        { ...held(['CS-C']), reply: 'accepted' },
        { ...held(['CS-D']), notSentCause: null },
      ]),
    ).toEqual(['CS-A', 'CS-B']);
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
    fireEvent.click(
      screen.getByRole('button', { name: 'loadManagement.viewProfileFor {"target":"CS-1278"}' }),
    );
    expect(screen.getByRole('heading', { name: 'stations.chargingProfileDetails' })).toBeTruthy();
    expect(screen.getByText(/chargingProfilePurpose/)).toBeTruthy();
  });

  it.each([
    ['equal_share', 'loadManagement.equalShare'],
    ['priority_based', 'loadManagement.priorityBased'],
    ['departure_aware', 'loadManagement.departureAware'],
  ])(
    'keeps the strategy badge and the Draw, Available and Site Limit figures (%s)',
    async (strategy, badge) => {
      mockHistory({
        data: [
          {
            id: 1,
            createdAt: '2026-11-28T10:00:00.000Z',
            strategy,
            totalDrawKw: 12.5,
            availableKw: 7.5,
            siteLimitKw: 20,
            rows: [STATION_ROW('CS-1278', 5.5)],
          },
        ],
        total: 1,
      });
      await openHistory();

      const panel = await screen.findByTestId('allocations-history');
      expect(await within(panel).findByText(badge)).toBeTruthy();
      const text = document.body.textContent;
      expect(text).toContain('loadManagement.barDraw12.5 kW');
      expect(text).toContain('loadManagement.historyAvailableLabel7.5 kW');
      expect(text).toContain('loadManagement.historySiteLimitLabel20.0 kW');
    },
  );

  it('shows loading, then an error with Retry, never the empty text', async () => {
    let fail: (err: Error) => void = () => undefined;
    apiMock.get.mockImplementation((url: string) => {
      if (url.includes('/load-management/history')) {
        return new Promise((_resolve, reject) => {
          fail = reject;
        });
      }
      return { config: { strategy: 'equal_share', isEnabled: true }, hierarchy: [], stations: [] };
    });
    renderTab();
    await screen.findByText('loadManagement.noPanelsView');
    fireEvent.click(screen.getByRole('tab', { name: 'loadManagement.tabs.allocation' }));
    const panel = await screen.findByTestId('allocations-history');
    expect(await within(panel).findByRole('status')).toBeTruthy();
    expect(within(panel).queryByText('loadManagement.noAllocations')).toBeNull();
    fail(new Error('down'));
    expect(await within(panel).findByTestId('error-state')).toBeTruthy();
    expect(within(panel).queryByText('loadManagement.noAllocations')).toBeNull();
  });

  it('names the whole-station profile in the station protocol', () => {
    const t = ((key: string, o?: Record<string, unknown>) =>
      o == null ? key : `${key}:${JSON.stringify(o)}`) as unknown as TFunction;
    const row = STATION_ROW('CS-1', 1);
    expect(historyProfileLabel(t, row, false)).toBe('ChargingStationMaxProfile');
    expect(historyProfileLabel(t, row, true)).toBe('ChargePointMaxProfile');
    expect(historyProfileLabel(t, { ...row, purpose: 'TxProfile' }, false)).toBe('TxProfile');
    expect(historyProfileLabel(t, { ...row, purpose: null }, false)).toBeNull();
    const tx = { ...row, purpose: 'TxDefaultProfile' };
    expect(historyProfileLabel(t, { ...tx, stackLevel: 0 }, false)).toBe(
      'loadManagement.limitMethodTxDefault:{"level":0}',
    );
    // An unknown stack level is not labelled level 0.
    expect(historyProfileLabel(t, { ...tx, stackLevel: null }, false)).toBe('TxDefaultProfile');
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
      total: 15,
    });
    await openHistory();

    // 15 rows at the default list page size of 10.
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

    // Another tab hides the list; it stays mounted so the open page is kept.
    fireEvent.click(screen.getByRole('tab', { name: 'loadManagement.electricalInfrastructure' }));
    await vi.waitFor(() => {
      expect(screen.getByTestId('allocations-history').closest('[hidden]')).not.toBeNull();
    });
  });
});
