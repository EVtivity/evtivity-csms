// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

// Access to every site (useHasAllSiteAccess), set per test.
const siteAccess = vi.hoisted(() => ({ all: true }));
vi.mock('@/lib/auth', () => ({ useHasAllSiteAccess: () => siteAccess.all }));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock } };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// jsdom has no ResizeObserver; the Tabs list observes its width for scroll buttons.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

import { RoamingLayout } from '../RoamingLayout';

function Partners(): React.JSX.Element {
  return <p>partners page</p>;
}

function renderRoaming(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/roaming/partners']}>
        <Routes>
          <Route path="/roaming" element={<RoamingLayout />}>
            <Route path="partners" element={<Partners />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
  siteAccess.all = true;
});

describe('RoamingLayout', () => {
  it('shows the roaming-off state and no roaming page when roaming is disabled', async () => {
    getMock.mockResolvedValue({ roamingEnabled: false });
    renderRoaming();
    expect(await screen.findByText('roaming.disabled.title')).toBeTruthy();
    expect(screen.queryByText('partners page')).toBeNull();
    expect(getMock).toHaveBeenCalledTimes(1);
    expect(getMock).toHaveBeenCalledWith('/v1/portal/features');
  });

  it('renders the roaming pages when roaming is enabled', async () => {
    getMock.mockResolvedValue({ roamingEnabled: true });
    renderRoaming();
    expect(await screen.findByText('partners page')).toBeTruthy();
    expect(screen.queryByText('roaming.disabled.title')).toBeNull();
  });

  it('renders the roaming pages when the feature flags cannot be read', async () => {
    getMock.mockRejectedValue(new Error('forbidden'));
    renderRoaming();
    expect(await screen.findByText('partners page')).toBeTruthy();
  });

  it.each([
    [{ cardsPublished: true, chargesReceived: false }, true],
    [{ cardsPublished: false, chargesReceived: true }, true],
    [{ cardsPublished: false, chargesReceived: false }, false],
  ])('says that charges for own drivers are not billed: %j', async (charges, shown) => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(url === '/v1/ocpi/driver-charges' ? charges : { roamingEnabled: true }),
    );
    renderRoaming();
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/ocpi/driver-charges');
    });
    await screen.findByText('partners page');
    if (shown) expect(await screen.findByText('roaming.driverChargesNotBilled')).toBeTruthy();
    else expect(screen.queryByTestId('roaming-driver-charges')).toBeNull();
  });

  it('hides the company-wide partners, tariffs and history tabs from a site-restricted user', async () => {
    getMock.mockResolvedValue({ roamingEnabled: true });
    siteAccess.all = false;
    renderRoaming();
    expect(await screen.findByText('nav.roamingLocations')).toBeTruthy();
    expect(screen.queryByText('nav.roamingPartners')).toBeNull();
    expect(screen.queryByText('nav.roamingTariffs')).toBeNull();
    expect(screen.queryByText('audit.history')).toBeNull();
    // The introduction names only the tabs that are there.
    expect(screen.getByText('roaming.subtitleSomeSites')).toBeTruthy();
    expect(screen.queryByText('roaming.subtitle')).toBeNull();
  });

  it('shows the partners, tariffs and history tabs to an all-site user', async () => {
    getMock.mockResolvedValue({ roamingEnabled: true });
    renderRoaming();
    expect(await screen.findByText('nav.roamingPartners')).toBeTruthy();
    expect(screen.getByText('nav.roamingTariffs')).toBeTruthy();
    expect(screen.getByText('audit.history')).toBeTruthy();
  });
});
