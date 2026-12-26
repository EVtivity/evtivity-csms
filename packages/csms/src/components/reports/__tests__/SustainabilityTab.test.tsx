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
vi.mock('@/components/ui/apex-chart', () => ({ ApexChart: () => null }));
const get = vi.hoisted(() => vi.fn());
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
