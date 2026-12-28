// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A record that does not exist, or that the user may not open, is named when the page
// opens, on all four Assign Pricing Group pages; the form shows only for a record that loads.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock } = vi.hoisted(() => ({
  getMock: vi.fn<(url: string) => Promise<unknown>>(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: vi.fn() },
}));

import { permissionCatalog } from '@evtivity/lib/permissions';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { DriverAssignPricing } from '@/pages/DriverAssignPricing';
import { FleetAssignPricing } from '@/pages/FleetAssignPricing';
import { SiteAssignPricing } from '@/pages/SiteAssignPricing';
import { StationAssignPricing } from '@/pages/StationAssignPricing';

useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

const PAGES = [
  ['sites', SiteAssignPricing, 'sites.siteNotFound'],
  ['stations', StationAssignPricing, 'stations.stationNotFound'],
  ['drivers', DriverAssignPricing, 'drivers.driverNotFound'],
  ['fleets', FleetAssignPricing, 'fleets.fleetNotFound'],
] as const;

function open(resource: string, Page: () => React.JSX.Element): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[`/${resource}/x_1/pricing/add`]}>
        <Routes>
          <Route path={`/${resource}/:id/pricing/add`} element={<Page />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getMock.mockReset();
});
afterEach(cleanup);

describe.each(PAGES)('Assign Pricing Group of %s', (resource, Page, notFound) => {
  it('names a missing record at once and shows no form', async () => {
    getMock.mockRejectedValue(new ApiError(404, { code: 'NOT_FOUND' }));
    open(resource, Page);
    expect(await screen.findByText(notFound)).toBeTruthy();
    expect(getMock.mock.calls).toEqual([[`/v1/${resource}/x_1`]]);
    expect(screen.queryByLabelText('pricing.pricingGroup')).toBeNull();
  });

  it('offers Retry when the record cannot be loaded', async () => {
    getMock.mockRejectedValue(new ApiError(500, null));
    open(resource, Page);
    expect(await screen.findByRole('button', { name: 'common.retry' })).toBeTruthy();
    expect(screen.queryByText(notFound)).toBeNull();
  });

  it('shows the form for a record that loads', async () => {
    getMock.mockImplementation((url) =>
      Promise.resolve(
        url === `/v1/${resource}/x_1`
          ? { id: 'x_1' }
          : url.endsWith('/pricing-groups')
            ? null
            : { data: [], total: 0 },
      ),
    );
    open(resource, Page);
    expect(await screen.findByLabelText('pricing.pricingGroup')).toBeTruthy();
    expect(screen.getByRole('button', { name: `${resource}.assignPricingGroup` })).toBeTruthy();
  });
});
