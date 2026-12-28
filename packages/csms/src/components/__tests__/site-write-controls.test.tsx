// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, postMock, putMock, permissions, allSites } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
  putMock: vi.fn(),
  permissions: new Set<string>(),
  allSites: { value: true },
}));

vi.mock('react-i18next', () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    api: { get: getMock, post: postMock, put: putMock, patch: vi.fn(), delete: vi.fn() },
  };
});

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (permission: string) => permissions.has(permission),
    useHasAllSiteAccess: () => allSites.value,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

vi.mock('@/hooks/use-company-currency', () => ({
  useCompanyCurrency: () => ({ currency: 'USD', isError: false, refetch: vi.fn() }),
}));

// Covered by electricity-cost-notices.test.tsx.
vi.mock('@/components/ElectricityCostNotices', () => ({
  RecalculateElectricityCostAction: () => null,
}));

vi.mock('@/lib/webgl', () => ({ webglAvailable: () => true }));

// The designer has its own tests; the Layout tab decides who may edit.
vi.mock('@/components/layout/designer/DesignerEditor', () => ({
  DesignerEditor: (props: { canEdit?: boolean }) => (
    <div data-testid="designer" data-can-edit={String(props.canEdit === true)}>
      <input aria-label="drawing" />
    </div>
  ),
}));

import { Tabs } from '@/components/ui/tabs';
import { SiteFreeVendTab } from '../site/SiteFreeVendTab';
import { SiteElectricityRatesTab } from '../SiteElectricityRatesTab';
import { SiteLayout } from '../layout/SiteLayout';

function wrap(node: React.ReactNode): QueryClient {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
  return queryClient;
}

const FREE_VEND_SITE = {
  id: 'sit_1',
  freeVendEnabled: false,
  freeVendTemplateId21: null,
  freeVendTemplateId16: null,
};

function renderFreeVend(site = FREE_VEND_SITE): void {
  wrap(
    <Tabs value="free-vend" onValueChange={() => undefined}>
      <SiteFreeVendTab site={site} siteId={site.id} />
    </Tabs>,
  );
}

beforeEach(() => {
  permissions.clear();
  allSites.value = true;
  getMock.mockResolvedValue([]);
  postMock.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SiteFreeVendTab', () => {
  it('locks the switch without sites:write', () => {
    renderFreeVend();
    expect(screen.getByLabelText('sites.freeVend')).toHaveProperty('disabled', true);
  });

  it('locks the switch without payments:write', () => {
    permissions.add('sites:write');
    renderFreeVend();
    expect(screen.getByLabelText('sites.freeVend')).toHaveProperty('disabled', true);
  });

  it('turns free vend on only after the confirmation', async () => {
    permissions.add('sites:write');
    permissions.add('payments:write');
    renderFreeVend();
    fireEvent.click(screen.getByLabelText('sites.freeVend'));
    expect(postMock).not.toHaveBeenCalled();
    expect(screen.getByText('sites.confirmEnableFreeVend')).toBeDefined();
    const dialog = screen.getByRole('dialog');
    const confirm = Array.from(dialog.querySelectorAll('button')).find(
      (button) => button.textContent === 'sites.enableFreeVend',
    );
    fireEvent.click(confirm as HTMLButtonElement);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/sites/sit_1/free-vend', { enabled: true });
    });
  });

  it('locks turning it on for a site user at a site with a platform fee', () => {
    permissions.add('sites:write');
    permissions.add('payments:write');
    allSites.value = false;
    renderFreeVend({ ...FREE_VEND_SITE, platformFeePercent: 5 } as typeof FREE_VEND_SITE);
    expect(screen.getByLabelText('sites.freeVend')).toHaveProperty('disabled', true);
    expect(screen.getByText('sites.freeVendPlatformFeeAllSites')).toBeDefined();
  });

  it('lets a site user turn it on at a site without a platform fee, and off at any site', () => {
    permissions.add('sites:write');
    permissions.add('payments:write');
    allSites.value = false;
    renderFreeVend({ ...FREE_VEND_SITE, platformFeePercent: 0 } as typeof FREE_VEND_SITE);
    expect(screen.getByLabelText('sites.freeVend')).toHaveProperty('disabled', false);
    cleanup();
    renderFreeVend({
      ...FREE_VEND_SITE,
      freeVendEnabled: true,
      platformFeePercent: 5,
    } as typeof FREE_VEND_SITE);
    expect(screen.getByLabelText('sites.freeVend')).toHaveProperty('disabled', false);
  });

  it('asks before turning free vend off', () => {
    permissions.add('sites:write');
    permissions.add('payments:write');
    renderFreeVend({ ...FREE_VEND_SITE, freeVendEnabled: true });
    fireEvent.click(screen.getByLabelText('sites.freeVend'));
    expect(screen.getByText('sites.confirmDisableFreeVend')).toBeDefined();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('shows no template link without settings.stationConfig:read', () => {
    renderFreeVend({
      ...FREE_VEND_SITE,
      freeVendRestoreTemplateId21: 'tpl_r21',
    } as typeof FREE_VEND_SITE);
    expect(screen.getByText('sites.freeVendRestoreTitle')).toBeDefined();
    expect(screen.queryByText('sites.freeVendViewTemplate')).toBeNull();
  });

  it('links the authorization restore templates once they exist', () => {
    permissions.add('settings.stationConfig:read');
    renderFreeVend({
      ...FREE_VEND_SITE,
      freeVendRestoreTemplateId21: 'tpl_r21',
      freeVendRestoreTemplateId16: 'tpl_r16',
    } as typeof FREE_VEND_SITE);
    expect(screen.getByText('sites.freeVendRestoreTitle')).toBeDefined();
    const hrefs = screen
      .getAllByText('sites.freeVendViewTemplate')
      .map((link) => link.getAttribute('href'));
    expect(hrefs).toEqual(['/station-configurations/tpl_r21', '/station-configurations/tpl_r16']);
    expect(screen.getByText('sites.freeVendDisabledNote')).toBeDefined();
  });
});

describe('SiteElectricityRatesTab', () => {
  const RATE = { id: 1, siteId: 'sit_1', name: 'Flat', ratePerKwh: 0.12, restrictions: null };

  it('shows the rates without write controls to a reader', async () => {
    getMock.mockResolvedValue({ data: [RATE], total: 1, hasDefault: true });
    wrap(<SiteElectricityRatesTab siteId="sit_1" siteName="Main" />);
    expect(await screen.findByText('Flat')).toBeDefined();
    expect(screen.queryByText('sites.addElectricityRate')).toBeNull();
    expect(screen.queryByLabelText('sites.deleteElectricityRate')).toBeNull();
  });

  it('pages the rates on the server: Next asks for page 2', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve({
        data: [{ ...RATE, name: url.includes('page=2') ? 'Night' : 'Flat' }],
        total: 12,
        hasDefault: true,
      }),
    );
    wrap(<SiteElectricityRatesTab siteId="sit_1" siteName="Main" />);
    expect(await screen.findByText('Flat')).toBeDefined();
    expect(getMock).toHaveBeenCalledWith('/v1/sites/sit_1/electricity-rates?page=1&limit=10');
    fireEvent.click(screen.getByRole('button', { name: /common\.next/ }));
    expect(await screen.findByText('Night')).toBeDefined();
  });

  it('offers the write controls with sites:write', async () => {
    permissions.add('sites:write');
    getMock.mockResolvedValue({ data: [RATE], total: 1, hasDefault: true });
    wrap(<SiteElectricityRatesTab siteId="sit_1" siteName="Main" />);
    expect(await screen.findByText('Flat')).toBeDefined();
    expect(screen.getByText('sites.addElectricityRate')).toBeDefined();
    expect(screen.getByLabelText('sites.deleteElectricityRate')).toBeDefined();
  });

  it('refuses an empty rate and saves a typed 0', async () => {
    permissions.add('sites:write');
    getMock.mockResolvedValue({ data: [], total: 0, hasDefault: false });
    postMock.mockResolvedValue({});
    wrap(<SiteElectricityRatesTab siteId="sit_1" siteName="Main" />);
    fireEvent.click(await screen.findByText('sites.addElectricityRate'));
    fireEvent.change(await screen.findByLabelText('sites.electricityRateName'), {
      target: { value: 'Night' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(await screen.findByText('validation.required')).toBeDefined();
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('sites.ratePerKwh'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await vi.waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/v1/sites/sit_1/electricity-rates', {
        name: 'Night',
        ratePerKwh: 0,
        restrictions: null,
      });
    });
  });
});

describe('SiteLayout', () => {
  const STATION = {
    id: 'sta_1',
    stationId: 'CS-1',
    model: null,
    status: 'available',
    statusReason: null,
    isOnline: true,
    securityProfile: 1,
    positionX: 0,
    positionY: 0,
    displayMessage: null,
    evses: [
      {
        evseId: 1,
        connectors: [
          {
            connectorId: 1,
            connectorType: 'CCS2',
            maxPowerKw: 150,
            status: 'available',
            isPluggedIn: false,
            energyDeliveredWh: null,
          },
        ],
      },
    ],
  };

  beforeEach(() => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/layout') ? [STATION] : { config: null, hierarchy: [], stations: [] },
      ),
    );
  });

  it('labels the layout in the user language and opens the designer view only without sites:write', async () => {
    wrap(<SiteLayout siteId="sit_1" />);
    expect(await screen.findByText('sites.layout')).toBeDefined();
    expect(await screen.findByTestId('site-layout-state-legend')).toBeDefined();
    expect((await screen.findByTestId('designer')).getAttribute('data-can-edit')).toBe('false');
    expect(screen.queryByText('common.save')).toBeNull();
  });

  it('lets the designer edit and save with sites:write', async () => {
    permissions.add('sites:write');
    wrap(<SiteLayout siteId="sit_1" />);
    expect((await screen.findByTestId('designer')).getAttribute('data-can-edit')).toBe('true');
  });

  it('keeps the open drawing when a refresh of the site fails', async () => {
    permissions.add('sites:write');
    const client = wrap(<SiteLayout siteId="sit_1" />);
    await screen.findByTestId('designer');
    fireEvent.change(screen.getByLabelText('drawing'), { target: { value: 'not saved' } });
    getMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await act(async () => {
      await client.invalidateQueries();
      // The queries tell the page in a timer of their own, set before this one.
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(client.getQueryState(['sites', 'sit_1'])?.status).toBe('error');
    expect(screen.queryByTestId('error-state')).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('drawing').value).toBe('not saved');
  });
});
