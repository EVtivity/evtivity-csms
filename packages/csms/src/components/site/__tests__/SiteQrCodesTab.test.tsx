// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter, useLocation } from 'react-router';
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
vi.mock('../SiteDynamicQrPanel', () => ({
  SiteDynamicQrPanel: ({ siteId }: { siteId: string }) => (
    <div data-testid="dynamic-qr-panel">{siteId}</div>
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

/** The query string the browser shows (`useTab` reads and writes it). */
function Search(): React.JSX.Element {
  return <div data-testid="search">{useLocation().search}</div>;
}

function renderTab(url = '/', guestChargingEnabled = false): void {
  window.history.replaceState(null, '', url);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <BrowserRouter>
      <Search />
      <QueryClientProvider client={client}>
        <Tabs value="qr-codes" onValueChange={() => undefined}>
          <SiteQrCodesTab siteId="site-1" guestChargingEnabled={guestChargingEnabled} />
        </Tabs>
      </QueryClientProvider>
    </BrowserRouter>,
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

  it('shows the printable codes whatever the dynamic QR codes do, and never asks for them', async () => {
    serve(2);
    renderTab();
    expect(await screen.findByText('CS-1-1')).toBeTruthy();
    expect(await screen.findByText('CS-2-1')).toBeTruthy();
    expect(getMock.mock.calls.flat().filter((url) => String(url).includes('web-payments'))).toEqual(
      [],
    );
  });

  it('opens on Static and keeps the chosen tab in the URL', async () => {
    serve(1);
    renderTab();
    const [first, second] = screen.getAllByRole('tab');
    expect([first?.textContent, second?.textContent]).toEqual([
      'sites.qrTabStatic',
      'sites.qrTabDynamic',
    ]);
    expect(await screen.findByText('sites.staticQrCodes')).toBeTruthy();
    expect(screen.queryByTestId('dynamic-qr-panel')).toBeNull();
    fireEvent.click(screen.getByText('sites.qrTabDynamic'));
    expect(screen.getByTestId('dynamic-qr-panel').textContent).toBe('site-1');
    expect(screen.queryByText('sites.staticQrCodes')).toBeNull();
    expect(screen.getByTestId('search').textContent).toBe('?sub=dynamic');
    cleanup();
    renderTab('/?sub=dynamic');
    expect(screen.getByTestId('dynamic-qr-panel')).toBeTruthy();
    fireEvent.click(screen.getByText('sites.qrTabStatic'));
    expect(screen.getByTestId('search').textContent).toBe('');
  });

  it('shows the empty state without stations', async () => {
    serve(0);
    renderTab();
    expect(await screen.findByText('sites.noStationsAtSite')).toBeTruthy();
    expect(screen.queryByText('common.next')).toBeNull();
  });

  it('says that the EVSEs load or could not be loaded, and no EVSEs only when there are none', async () => {
    let answer: (value: unknown) => void = () => undefined;
    getMock.mockImplementation((url: string) =>
      url.includes('/connectors')
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : Promise.resolve({ data: [station(1)], total: 1 }),
    );
    renderTab();
    expect(await screen.findByText('CS-1')).toBeTruthy();
    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.queryByText('charts.noEvsesConfigured')).toBeNull();
    answer([]);
    expect(await screen.findByText('charts.noEvsesConfigured')).toBeTruthy();
    cleanup();

    getMock.mockImplementation((url: string) =>
      url.includes('/connectors')
        ? Promise.reject(new Error('down'))
        : Promise.resolve({ data: [station(1)], total: 1 }),
    );
    renderTab();
    expect(await screen.findByRole('button', { name: 'common.retry' })).toBeTruthy();
    expect(screen.queryByText('charts.noEvsesConfigured')).toBeNull();
  });

  it('says on the Static tab that guests cannot charge while guest charging is off', async () => {
    serve(1);
    renderTab();
    expect(await screen.findByText('sites.qrCodesGuestOff')).toBeTruthy();
    cleanup();
    renderTab('/', true);
    expect(await screen.findByText('CS-1-1')).toBeTruthy();
    expect(screen.queryByText('sites.qrCodesGuestOff')).toBeNull();
  });
});
