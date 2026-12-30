// Copyright (c) 2024-2027 EVtivity. All rights reserved.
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
import { resolveLoadManagementTab } from '../load-management-tabs';

function renderTab(path = '/sites/site1?tab=load-management'): void {
  apiMock.get.mockImplementation((url: string) => {
    if (url.includes('/load-management/history')) return { data: [], total: 0 };
    if (url.includes('/energy-assets') || url.includes('/transformers')) return [];
    return { config: { strategy: 'equal_share', isEnabled: true }, hierarchy: [], stations: [] };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter initialEntries={[path]}>
      <QueryClientProvider client={client}>
        <LoadManagement siteId="site1" />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

function selected(): string | null {
  return (
    screen
      .getAllByRole('tab')
      .find((tab) => tab.getAttribute('aria-selected') === 'true')
      ?.textContent.trim() ?? null
  );
}

const historyCalls = (): number =>
  apiMock.get.mock.calls.filter(([url]) => String(url).includes('/load-management/history')).length;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('resolveLoadManagementTab', () => {
  it('takes a known tab, else the Electrical Infrastructure tab', () => {
    const none = new URLSearchParams();
    // The chart moved into the Allocation tab: an old link to it opens that tab.
    expect(resolveLoadManagementTab('chart', none)).toBe('allocations');
    expect(resolveLoadManagementTab('allocations', none)).toBe('allocations');
    expect(resolveLoadManagementTab(null, none)).toBe('infrastructure');
    expect(resolveLoadManagementTab('bogus', none)).toBe('infrastructure');
  });

  it('opens the tree for a link to a station or its Charging Limit Check', () => {
    expect(resolveLoadManagementTab('chart', new URLSearchParams('station=sta_1'))).toBe(
      'infrastructure',
    );
    expect(resolveLoadManagementTab('energy', new URLSearchParams('check=1'))).toBe(
      'infrastructure',
    );
  });
});

describe('Load Management tabs', () => {
  it('lists the four tabs and opens Electrical Infrastructure first', async () => {
    renderTab();
    await screen.findByText('loadManagement.noPanelsView');
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent.trim())).toEqual([
      'loadManagement.electricalInfrastructure',
      'loadManagement.tabs.live',
      'loadManagement.tabs.allocation',
      'loadManagement.energyAssets',
    ]);
    expect(selected()).toBe('loadManagement.electricalInfrastructure');
  });

  it('opens the tab a link names, and the default tab for an unknown one', async () => {
    renderTab('/sites/site1?tab=load-management&sub=allocations');
    await screen.findByTestId('allocations-history');
    expect(selected()).toBe('loadManagement.tabs.allocation');
    cleanup();
    renderTab('/sites/site1?tab=load-management&sub=nope');
    await screen.findByText('loadManagement.noPanelsView');
    expect(selected()).toBe('loadManagement.electricalInfrastructure');
  });

  it('loads the allocation history only once its tab opens', async () => {
    renderTab();
    await screen.findByText('loadManagement.noPanelsView');
    expect(historyCalls()).toBe(0);
    fireEvent.click(screen.getByRole('tab', { name: 'loadManagement.tabs.allocation' }));
    await screen.findByText('loadManagement.noAllocations');
    expect(historyCalls()).toBeGreaterThan(0);
    // The chart shares the tab with the allocation list.
    expect(screen.getAllByText('loadManagement.chart.title').length).toBeGreaterThan(0);
  });
});
