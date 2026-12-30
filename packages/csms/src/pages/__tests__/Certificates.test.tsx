// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/api', () => ({ api: { get: getMock } }));
vi.mock('@/lib/auth', () => ({
  useHasPermission: (permission: string) => permission === 'certificates:read',
}));
vi.mock('@/components/certificates/CaCertificatesTab', () => ({
  CaCertificatesTab: () => <div>ca-certificates-tab</div>,
}));
vi.mock('@/components/certificates/StationCertificatesTab', () => ({
  StationCertificatesTab: () => <div>station-certificates-tab</div>,
}));
vi.mock('@/components/certificates/CsrRequestsTab', () => ({
  CsrRequestsTab: () => <div>csr-requests-tab</div>,
  CsrRequests: ({ chargersOnly }: { chargersOnly?: boolean }) => (
    <div>{`requests, chargers only: ${String(chargersOnly)}`}</div>
  ),
}));
vi.mock('@/components/charger-certificates/DevicesTab', () => ({
  DevicesTab: () => <div>devices-tab</div>,
}));
vi.mock('@/components/EntityHistoryTab', () => ({ EntityHistoryTab: () => null }));

import { Certificates } from '../Certificates';

// The tabs measure themselves; jsdom has no ResizeObserver.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

function renderPage(path = '/certificates'): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Certificates />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Certificates', () => {
  it('shows the chargers and controllers whether Plug & Charge is on or off', async () => {
    for (const pncEnabled of [false, true]) {
      getMock.mockResolvedValue({ pncEnabled });
      renderPage();
      expect(await screen.findByText('devices-tab')).toBeDefined();
      expect(
        screen.queryByRole('tab', { name: 'chargerCertificates.plugAndChargeTab' }) != null,
      ).toBe(pncEnabled);
      cleanup();
    }
  });

  it.each([
    ['ca', 'pnc.caCertificates'],
    ['station', 'pnc.stationCertificates'],
    ['csr', 'pnc.csrRequests'],
  ])('opens an old link to %s in the Plug & Charge tab', async (tab, name) => {
    getMock.mockResolvedValue({ pncEnabled: true });
    renderPage(`/certificates?tab=${tab}`);
    const inner = await screen.findByRole('tab', { name });
    expect(inner.getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByText('devices-tab')).toBeNull();
  });

  it('opens the list for an old link while Plug & Charge is off, and asks its routes nothing', async () => {
    getMock.mockResolvedValue({ pncEnabled: false });
    renderPage('/certificates?tab=csr');
    expect(await screen.findByText('devices-tab')).toBeDefined();
    expect(screen.queryByText('csr-requests-tab')).toBeNull();
    expect(getMock.mock.calls.filter(([url]) => String(url).includes('/pnc/'))).toEqual([]);
  });

  it('has the requests while the operators sign by hand, also without Plug & Charge', async () => {
    const answers = (signsByHand: boolean) => (url: string) =>
      Promise.resolve(
        url.endsWith('/readiness')
          ? { ready: true, signsByHand, checks: [] }
          : url.includes('/csr-requests')
            ? { data: [], total: 3 }
            : { pncEnabled: false },
      );
    getMock.mockImplementation(answers(true));
    renderPage();
    await screen.findByText('chargerCertificates.requests.waiting');
    expect(getMock).toHaveBeenCalledWith(
      '/v1/pnc/csr-requests?status=pending&certificateType=ChargingStationCertificate&signable=true&limit=1',
    );
    cleanup();
    renderPage('/certificates?tab=requests');
    await screen.findByText('requests, chargers only: true');
    cleanup();
    getMock.mockImplementation(answers(false));
    renderPage();
    await screen.findByText('devices-tab');
    expect(screen.queryByRole('tab', { name: 'chargerCertificates.requestsTab' })).toBeNull();
  });
});
