// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const station = (id: string) => ({
  id,
  stationId: id.toUpperCase(),
  currentDrawKw: 7,
  allocatedLimitKw: 11,
  maxPowerKw: 11,
  loadPriority: 5,
  loadMinPowerKw: null,
  rateUnit: 'A',
  limitReserved: true,
  isOnline: true,
  hasActiveSession: true,
});

describe('LoadManagement unavoidable breach (I1)', () => {
  it('lists each station no limit bounds once, in natural order, and no components', async () => {
    const node = (nodeId: string, nodeName: string, nodeType: string, stationIds: string[]) => ({
      nodeId,
      nodeName,
      nodeType,
      stationIds,
    });
    apiMock.get.mockResolvedValue({
      config: { strategy: 'equal_share', isEnabled: true },
      hierarchy: [],
      stations: [station('cs-1')],
      unboundBreach: {
        since: '2026-11-27T10:00:00.000Z',
        nodes: [
          node('cir_1', 'EM4-MASTER-01', 'circuit', ['CS-10']),
          node('unt_10', 'Box 10', 'unit', ['CS-10']),
          node('pnl_1', 'Main Distribution Board', 'panel', ['CS-2', 'CS-10']),
          node('unt_2', 'Box 2', 'unit', ['CS-10']),
          node('tfm_1', 'Utility Transformer', 'transformer', ['CS-1', 'CS-2', 'CS-10']),
          node('unt_1', 'Box 1', 'unit', ['CS-10']),
        ],
      },
    });
    renderTab();

    const notice = await screen.findByTestId('unbound-breach');
    expect(notice.textContent).toContain('loadManagement.unboundBreachTitle');
    expect(notice.textContent).toContain('loadManagement.unboundBreachLead');
    expect(notice.textContent).not.toContain('loadManagement.unboundBreachWhy');
    const list = within(notice).getByTestId('unbound-breach-stations');
    expect(list.className).toContain('list-disc');
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'CS-1',
      'CS-2',
      'CS-10',
    ]);
    expect(notice.textContent).not.toContain('Utility Transformer');
    expect(notice.textContent).not.toContain('Box 1');
    const panel = notice.closest('[data-testid="tab-panel"]');
    expect(panel?.textContent).toContain('loadManagement.electricalInfrastructure');
    expect(panel?.textContent).not.toContain('loadManagement.electricalSafetyTitle');
  });

  it('shows nothing without a breach', async () => {
    apiMock.get.mockResolvedValue({
      config: { strategy: 'equal_share', isEnabled: true },
      hierarchy: [],
      stations: [station('cs-1')],
      unboundBreach: null,
    });
    renderTab();

    await screen.findByTestId('load-management-safety-notice');
    expect(screen.queryByTestId('unbound-breach')).toBeNull();
  });
});
