// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A period without data shows the translated empty text in the monthly trend
// card and the site breakdown table (it was hard-coded English before).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
const get = vi.hoisted(() => vi.fn());
const chart = vi.hoisted(() =>
  vi.fn<(props: { options: { markers?: unknown } }) => null>(() => null),
);
vi.mock('@/components/ui/apex-chart', () => ({ ApexChart: chart }));
// jsdom has no matchMedia; the chart theme and phone checks read it at import.
vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
vi.mock('@/lib/api', () => ({ api: { get } }));

import { SustainabilityTab } from '../SustainabilityTab';

afterEach(() => {
  cleanup();
  get.mockReset();
});

describe('SustainabilityTab', () => {
  it('shows the translated empty text when the period has no data', async () => {
    get.mockResolvedValue({
      cumulativeTotal: { co2AvoidedKg: 0, energyWh: 0, sessionCount: 0, treesEquivalent: 0 },
      monthlySummary: [],
      siteBreakdown: [],
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SustainabilityTab />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const empties = await screen.findAllByText('sustainability.noData');
    expect(empties).toHaveLength(2);
    expect(screen.queryByText(/No data for selected period/)).toBeNull();
  });

  it.each([
    [['2026-12'], 5],
    [['2026-11', '2026-12'], 0],
  ])('draws a point for a single month, which has no line: %j', async (months, size) => {
    get.mockResolvedValue({
      cumulativeTotal: { co2AvoidedKg: 5, energyWh: 14, sessionCount: 2, treesEquivalent: 0 },
      monthlySummary: months.map((month) => ({
        month,
        co2AvoidedKg: 4.7,
        energyWh: 14,
        sessionCount: 2,
      })),
      siteBreakdown: [],
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <SustainabilityTab />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await vi.waitFor(() => {
      expect(chart.mock.lastCall?.[0].options.markers).toEqual({ size });
    });
  });

  it('says that the figures did not load, with Retry', async () => {
    get.mockRejectedValue(new Error('down'));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SustainabilityTab />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('button', { name: 'common.retry' })).toBeDefined();
    expect(screen.queryByText('sustainability.noData')).toBeNull();
  });

  it('says how many sessions have no CO₂ figure, and never shows 0 kg for them', async () => {
    get.mockResolvedValue({
      cumulativeTotal: {
        co2AvoidedKg: 0,
        energyWh: 0,
        sessionCount: 0,
        treesEquivalent: 0,
        notCountedSessionCount: 4,
      },
      monthlySummary: [],
      siteBreakdown: [],
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SustainabilityTab />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText('sustainability.notCounted');
    expect(screen.getByText('common.na')).toBeDefined();
    expect(screen.queryByText(/^0(\.0+)? kg/)).toBeNull();
  });
});
