// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => <span>{i18nKey}</span>,
}));
vi.mock('@/navigation/route-access', () => ({ useCanOpenPath: () => () => true }));
vi.mock('@/lib/api', () => ({ api: { get: getMock } }));
vi.mock('@/components/QrCodeCard', () => ({ QrCodeCard: () => <div>printable</div> }));
vi.mock('@/components/station/StationPortalListingCard', () => ({
  StationPortalListingCard: () => null,
}));
vi.mock('@/components/station/StationWebPaymentsCard', () => ({
  StationWebPaymentsCard: () => <div>dynamic card</div>,
}));

import { StationQrTab } from '../station/StationQrTab';

function renderTab(): void {
  getMock.mockResolvedValue([{ evseId: 1, status: 'available', connectors: [] }]);
  render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <StationQrTab
          stationId="sta-1"
          stationOcppId="CS-1"
          guestChargingEnabled
          ocppProtocol="ocpp2.1"
          isOnline
          portalListed
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('StationQrTab', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows the printable codes whatever the dynamic QR codes do, and never asks for them', async () => {
    renderTab();
    expect(await screen.findByText('printable')).toBeTruthy();
    expect(screen.getByText('stations.qrCodesDescription')).toBeTruthy();
    expect(screen.getByText('dynamic card')).toBeTruthy();
    expect(getMock.mock.calls).toEqual([['/v1/stations/sta-1/connectors']]);
  });
});
