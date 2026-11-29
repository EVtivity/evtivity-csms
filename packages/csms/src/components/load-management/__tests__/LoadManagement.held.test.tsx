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

const HELD = 'held-charging-stations';
const station = (id: string, held: boolean) => ({
  id,
  stationId: id.toUpperCase(),
  currentDrawKw: 7,
  allocatedLimitKw: 11,
  maxPowerKw: 11,
  loadPriority: 5,
  loadMinPowerKw: null,
  rateUnit: 'A',
  limitReserved: true,
  heldUntilSessionsEnd: held,
  isOnline: true,
  hasActiveSession: true,
});

describe('LoadManagement charging stations held until their sessions end (I10)', () => {
  it('names the count and every held station on the site page', async () => {
    apiMock.get.mockResolvedValue({
      config: { strategy: 'equal_share', isEnabled: true },
      hierarchy: [],
      stations: [station('cs-1', true), station('cs-2', false), station('cs-3', true)],
    });
    renderTab();

    const notice = await screen.findByTestId(HELD);
    expect(notice.textContent).toContain('loadManagement.heldStationsTitle {"count":2}');
    expect(notice.textContent).toContain('"stations":"CS-1, CS-3"');
    expect(notice.textContent).not.toContain('CS-2');
  });

  it('shows them in the enable step, as soon as the operator checks Enable Load Management', async () => {
    apiMock.get.mockResolvedValue({
      config: null,
      hierarchy: [],
      stations: [station('cs-1', true)],
    });
    renderTab();

    await screen.findByText('loadManagement.noPanels');
    expect(screen.queryByTestId(HELD)).toBeNull();
    fireEvent.click(screen.getByLabelText('loadManagement.enableLoadManagement'));
    expect(screen.getByTestId(HELD).textContent).toContain('"count":1');
  });

  it('shows nothing when no station is held', async () => {
    apiMock.get.mockResolvedValue({
      config: { strategy: 'equal_share', isEnabled: true },
      hierarchy: [],
      stations: [station('cs-1', false)],
    });
    renderTab();

    await screen.findByTestId('load-management-safety-notice');
    expect(screen.queryByTestId(HELD)).toBeNull();
  });
});

describe('LoadManagement unavoidable breach (I1)', () => {
  it('names the node and the stations no limit bounds that put it over its limit', async () => {
    apiMock.get.mockResolvedValue({
      config: { strategy: 'equal_share', isEnabled: true },
      hierarchy: [],
      stations: [station('cs-1', true)],
      unboundBreach: {
        since: '2026-11-27T10:00:00.000Z',
        nodes: [
          { nodeId: 'cir_1', nodeName: 'Circuit 1', nodeType: 'circuit', stationIds: ['CS-1'] },
        ],
      },
    });
    renderTab();

    const notice = await screen.findByTestId('unbound-breach');
    expect(notice.textContent).toContain('loadManagement.unboundBreachTitle');
    expect(notice.textContent).toContain('"node":"Circuit 1"');
    expect(notice.textContent).toContain('"stations":"CS-1"');
  });

  it('shows nothing without a breach', async () => {
    apiMock.get.mockResolvedValue({
      config: { strategy: 'equal_share', isEnabled: true },
      hierarchy: [],
      stations: [station('cs-1', true)],
      unboundBreach: null,
    });
    renderTab();

    await screen.findByTestId(HELD);
    expect(screen.queryByTestId('unbound-breach')).toBeNull();
  });
});
