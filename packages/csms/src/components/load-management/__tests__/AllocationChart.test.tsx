// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import type { ApexOptions } from 'apexcharts';

const captured: { options?: ApexOptions; series?: Array<{ name: string }> } = {};
const get = vi.hoisted(() => vi.fn());
const perms = vi.hoisted(() => ({ sessions: true }));

vi.mock('@/components/ui/apex-chart', () => ({
  ApexChart: (props: { options: ApexOptions; series: Array<{ name: string }> }) => {
    captured.options = props.options;
    captured.series = props.series;
    return <div data-testid="apex" />;
  },
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values == null ? key : `${key}:${JSON.stringify(values)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useAuth: (select: (s: { theme: string }) => unknown) => select({ theme: 'light' }),
    useHasPermission: (perm: string) => (perm === 'sessions:read' ? perms.sessions : true),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/api', () => ({ api: { get } }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { AllocationChart } from '../AllocationChart';
import { buildAllocationChartData, type AllocationSeriesItem } from '../allocation-chart-data';

const T0 = Date.parse('2026-11-24T10:00:00.000Z');

function item(over: Partial<AllocationSeriesItem>): AllocationSeriesItem {
  return {
    key: 'station:sta_1',
    scope: 'station',
    stationId: 'sta_1',
    stationOcppId: 'CS-1',
    unitName: null,
    evseNumber: null,
    points: [
      { t: new Date(T0).toISOString(), limitKw: 22, reason: 'circuit_limit', reply: 'accepted' },
    ],
    ...over,
  };
}

function renderChart(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <AllocationChart siteId="sit_1" timezone="UTC" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.sessions = true;
  get.mockImplementation((url: string) =>
    Promise.resolve(
      url.includes('/series')
        ? {
            series: [item({ stationOcppId: '<img src=x onerror=alert(1)>' })],
            references: { siteLimitKw: 50, panels: [], transformers: [] },
            truncated: false,
          }
        : {
            parts: [
              {
                sessionId: 'ses_1',
                stationId: 'sta_1',
                stationOcppId: 'CS-1',
                evseNumber: 2,
                unitName: 'Box 1',
                from: new Date(T0).toISOString(),
                to: null,
                tariffName: 'Night',
                maxCurrentA: 16,
              },
            ],
          },
    ),
  );
});

afterEach(() => {
  cleanup();
  delete captured.options;
  delete captured.series;
});

describe('buildAllocationChartData', () => {
  it('holds each step to the range end and folds the series past the palette into Other', () => {
    const items = Array.from({ length: 4 }, (_, i) =>
      item({
        key: `station:sta_${String(i)}`,
        stationOcppId: `CS-${String(i)}`,
        points: [
          {
            t: new Date(T0 + i * 60_000).toISOString(),
            limitKw: 20 - i,
            reason: 'station_share',
            reply: 'accepted',
          },
        ],
      }),
    );
    const end = T0 + 600_000;
    const series = buildAllocationChartData(items, end, (s) => s.stationOcppId, 'Other', 3);
    expect(series.map((s) => s.name)).toEqual(['CS-0', 'CS-1', 'Other']);
    expect(series[0]?.data).toEqual([
      { x: T0, y: 20 },
      { x: end, y: 20 },
    ]);
    expect(series[0]?.points[1]).toBeNull();
    // Other sums CS-2 (18 kW from T0+2min) and CS-3 (17 kW from T0+3min) as steps.
    expect(series[2]?.data).toEqual([
      { x: T0 + 120_000, y: 18 },
      { x: T0 + 180_000, y: 35 },
      { x: end, y: 35 },
    ]);
    expect(series[2]?.other).toBe(true);
  });

  it('names the series with the highest peak limits, not the first in the log', () => {
    const peaks = [2, 0, 9, 4, 7];
    const items = peaks.map((peak, i) =>
      item({
        key: `evse:sta_1:${String(i + 1)}`,
        stationOcppId: `EVSE-${String(i + 1)}`,
        points: [
          { t: new Date(T0).toISOString(), limitKw: 1, reason: 'station_share', reply: 'accepted' },
          {
            t: new Date(T0 + 60_000).toISOString(),
            limitKw: peak,
            reason: 'station_share',
            reply: 'accepted',
          },
        ],
      }),
    );
    const end = T0 + 600_000;
    const series = buildAllocationChartData(items, end, (s) => s.stationOcppId, 'Other', 3);
    // EVSE 3 (9 kW) and EVSE 5 (7 kW) are named, in their EVSE order; the rest go to Other.
    expect(series.map((s) => s.name)).toEqual(['EVSE-3', 'EVSE-5', 'Other']);
    expect(series[2]?.data.at(-1)).toEqual({ x: end, y: 2 + 0 + 4 });
  });

  it('keeps the route order between series of the same peak', () => {
    const items = ['A', 'B', 'C'].map((name) =>
      item({
        key: `station:${name}`,
        stationOcppId: name,
        points: [
          { t: new Date(T0).toISOString(), limitKw: 5, reason: 'station_share', reply: 'accepted' },
        ],
      }),
    );
    const series = buildAllocationChartData(items, T0 + 60_000, (s) => s.stationOcppId, 'Other', 2);
    expect(series.map((s) => s.name)).toEqual(['A', 'Other']);
  });
});

describe('AllocationChart', () => {
  it('escapes series names and draws the site limit and the session timeline', async () => {
    renderChart();
    await waitFor(() => {
      expect(captured.series?.[0]?.name).toBe('&lt;img src=x onerror=alert(1)&gt;');
    });
    expect(captured.options?.annotations?.yaxis?.[0]?.y).toBe(50);
    // The axis reaches the site limit line, on a phone too, and one line shows its name.
    const phone = captured.options?.responsive?.at(-1) as { options: ApexOptions } | undefined;
    for (const axis of [captured.options?.yaxis, phone?.options.yaxis]) {
      const { max } = axis as { max: (dataMax: number) => number };
      expect(max(22)).toBeGreaterThan(50);
      expect(max(Number.NaN)).toBeGreaterThan(50);
      expect(max(80)).toBe(80);
    }
    expect(captured.options?.legend?.showForSingleSeries).toBe(true);
    const formatter = captured.options?.tooltip?.y as
      | { formatter: (v: number, o: { seriesIndex: number; dataPointIndex: number }) => string }
      | undefined;
    expect(formatter?.formatter(22, { seriesIndex: 0, dataPointIndex: 0 })).toContain(
      'loadManagement.reasons.circuit_limit',
    );
    expect(formatter?.formatter(22, { seriesIndex: 0, dataPointIndex: 0 })).toContain(
      'loadManagement.replyStates.accepted',
    );
    const link = await screen.findByRole('link', { name: /CS-1 \/ Box 1/ });
    expect(link.getAttribute('href')).toBe('/sessions/ses_1');
    expect(screen.getByText('Night')).toBeTruthy();
    expect(get.mock.calls.some(([url]) => String(url).includes('/allocations/sessions?'))).toBe(
      true,
    );
  });

  it('pages the session table and starts at page 1 for another range', async () => {
    const base = get.getMockImplementation();
    get.mockImplementation((url: string) =>
      url.includes('/allocations/sessions')
        ? Promise.resolve({
            parts: [
              {
                sessionId: 'ses_1',
                stationId: 'sta_1',
                stationOcppId: 'CS-1',
                evseNumber: 2,
                unitName: null,
                from: new Date(T0).toISOString(),
                to: null,
                tariffName: null,
                maxCurrentA: null,
              },
            ],
            total: 45,
          })
        : ((base?.(url) as Promise<unknown> | undefined) ?? Promise.resolve({})),
    );
    const sessionUrls = () =>
      get.mock.calls.map(([url]) => String(url)).filter((u) => u.includes('/allocations/sessions'));
    renderChart();
    expect(await screen.findByRole('button', { name: 'common.next' })).toBeTruthy();
    expect(sessionUrls().at(-1)).toContain('page=1&limit=10');
    fireEvent.click(screen.getByRole('button', { name: 'common.next' }));
    await waitFor(() => {
      expect(sessionUrls().at(-1)).toContain('page=2&limit=10');
    });
    fireEvent.change(screen.getByLabelText('loadManagement.chart.range'), {
      target: { value: '6h' },
    });
    await waitFor(() => {
      expect(sessionUrls().at(-1)).toContain('page=1&limit=10');
    });
  });

  it('reads no timeline without sessions:read', async () => {
    perms.sessions = false;
    renderChart();
    await waitFor(() => {
      expect(captured.series).toBeDefined();
    });
    expect(screen.queryByTestId('allocation-timeline')).toBeNull();
    expect(get.mock.calls.some(([url]) => String(url).includes('/allocations/sessions'))).toBe(
      false,
    );
  });

  it('says when the range holds more limits than the chart takes, and only then', async () => {
    const base = get.getMockImplementation();
    renderChart();
    await waitFor(() => {
      expect(captured.series).toBeDefined();
    });
    expect(screen.queryByText('loadManagement.chart.truncated')).toBeNull();
    cleanup();
    get.mockImplementation(async (url: string) => ({
      ...((await base?.(url)) as object),
      truncated: true,
    }));
    renderChart();
    expect(await screen.findByText('loadManagement.chart.truncated')).toBeTruthy();
  });

  it('shows the empty text when no limit was sent', async () => {
    get.mockImplementation(() =>
      Promise.resolve({
        series: [],
        references: { siteLimitKw: null, panels: [], transformers: [] },
        truncated: false,
        parts: [],
      }),
    );
    renderChart();
    expect(await screen.findByText('loadManagement.chart.empty')).toBeTruthy();
  });
});
