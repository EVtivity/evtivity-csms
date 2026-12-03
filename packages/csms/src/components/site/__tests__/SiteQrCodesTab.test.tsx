// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({ api: { get: getMock } }));
vi.mock('@/components/QrCodeCard', () => ({
  QrCodeCard: ({ stationOcppId, evseId }: { stationOcppId: string; evseId: number }) => (
    <div data-testid="qr-card">{`${stationOcppId}-${String(evseId)}`}</div>
  ),
}));

import { Tabs } from '@/components/ui/tabs';
import { SiteQrCodesTab } from '../SiteQrCodesTab';

function station(n: number) {
  return {
    id: `sta-${String(n)}`,
    stationId: `CS-${String(n)}`,
    model: null,
    securityProfile: 1,
    availability: 'operative',
    status: 'available',
    connectorCount: 1,
    connectorTypes: null,
    isOnline: true,
    lastHeartbeat: null,
  };
}

function serve(total: number): void {
  getMock.mockImplementation((url: string) => {
    if (url.includes('/connectors')) {
      return Promise.resolve([{ evseId: 1, status: 'available', connectors: [] }]);
    }
    const page = Number(new URL(url, 'http://x').searchParams.get('page'));
    const first = (page - 1) * 10 + 1;
    const count = Math.max(0, Math.min(10, total - first + 1));
    return Promise.resolve({
      data: Array.from({ length: count }, (_, i) => station(first + i)),
      total,
    });
  });
}

function renderTab(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Tabs value="qr-codes" onValueChange={() => undefined}>
        <SiteQrCodesTab siteId="site-1" guestChargingEnabled={false} />
      </Tabs>
    </QueryClientProvider>,
  );
}

describe('SiteQrCodesTab', () => {
  afterEach(() => {
    cleanup();
    getMock.mockReset();
  });

  it('reads its own station pages: Next asks for page 2 and shows its stations', async () => {
    serve(12);
    renderTab();
    expect(await screen.findByText('CS-1')).toBeTruthy();
    expect(getMock).toHaveBeenCalledWith('/v1/sites/site-1/stations?page=1&limit=10');
    fireEvent.click(screen.getByText('common.next'));
    expect(await screen.findByText('CS-11')).toBeTruthy();
    expect(screen.queryByText('CS-1')).toBeNull();
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/sites/site-1/stations?page=2&limit=10');
    });
  });

  it('shows the empty state without stations', async () => {
    serve(0);
    renderTab();
    expect(await screen.findByText('sites.noStationsAtSite')).toBeTruthy();
    expect(screen.queryByText('common.next')).toBeNull();
  });
});
