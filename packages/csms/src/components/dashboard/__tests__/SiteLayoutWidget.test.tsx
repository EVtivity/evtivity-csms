// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { use } from 'react';

const { getMock, permissions, webgl, sceneProps, chunk, savedDesign, siteCountry } = vi.hoisted(
  () => ({
    siteCountry: { current: null as string | null },
    getMock: vi.fn(),
    // The saved layout design the API answers (null: the site has none).
    savedDesign: { document: null as Record<string, unknown> | null },
    permissions: new Set<string>(),
    webgl: { available: true },
    sceneProps: [] as Array<Record<string, unknown>>,
    // While set, the 3D view suspends as if its lazy chunk were still loading.
    chunk: { loading: null as Promise<void> | null },
  }),
);

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null && 'name' in opts ? `${key}:${String(opts['name'])}` : key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/lib/api', () => ({
  api: { get: getMock, put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (permission: string) => permissions.has(permission),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

vi.mock('@/lib/webgl', () => ({
  webglAvailable: () => webgl.available,
}));

// three.js does not run in jsdom: the 3D view is a stub that records its props.
vi.mock('@/components/layout/SiteLayout3D', () => ({
  default: (props: Record<string, unknown>) => {
    if (chunk.loading != null) use(chunk.loading);
    sceneProps.push(props);
    return <div data-testid="site-layout-3d-stub" />;
  },
}));

import { SiteLayoutWidget, defaultLayoutSite } from '../SiteLayoutWidget';

const SITES = [
  { id: 'sit_empty', name: 'Empty Lot', stationCount: 0 },
  { id: 'sit_main', name: 'Main Street', stationCount: 2 },
  { id: 'sit_depot', name: 'Depot', stationCount: 4 },
];

function station(id: string) {
  return {
    id,
    stationId: id.toUpperCase(),
    model: 'Terra 184',
    status: 'available',
    statusReason: null,
    isOnline: true,
    securityProfile: 1,
    positionX: 20,
    positionY: 20,
    placed: true,
    chargingKind: 'dc',
    cellular: false,
    inMaintenance: false,
    displayMessage: null,
    evses: [],
  };
}

function mockApi(): void {
  getMock.mockImplementation((url: string) => {
    if (url === '/v1/sites?limit=100') return Promise.resolve({ data: SITES, total: 3 });
    // The site picker's search results.
    if (url.startsWith('/v1/sites?page=1&limit=10'))
      return Promise.resolve({ data: SITES, total: 3 });
    if (url === '/v1/portal/branding') return Promise.resolve({});
    if (url === '/v1/portal/features') return Promise.resolve({});
    if (url.endsWith('/layout-design')) {
      return Promise.resolve({
        revision: savedDesign.document == null ? 0 : 2,
        document: savedDesign.document,
        updatedAt: null,
        updatedBy: null,
      });
    }
    const site = /^\/v1\/sites\/([^/]+)$/.exec(url);
    if (site != null) {
      const found = SITES.find((s) => s.id === site[1]);
      return Promise.resolve({
        name: found?.name ?? 'Far Away',
        layoutSettings: null,
        country: siteCountry.current,
      });
    }
    if (/\/v1\/sites\/[^/]+\/layout$/.test(url)) {
      return Promise.resolve([station('sta_1'), station('sta_2')]);
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  });
}

function renderWidget(props: Partial<{ siteId: string | null; siteUnavailable: boolean }> = {}): {
  onSiteChange: ReturnType<typeof vi.fn>;
} {
  const onSiteChange = vi.fn();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SiteLayoutWidget
          siteId={props.siteId ?? null}
          siteUnavailable={props.siteUnavailable ?? false}
          onSiteChange={onSiteChange}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { onSiteChange };
}

beforeEach(() => {
  mockApi();
  permissions.add('sites:read');
});

afterEach(() => {
  cleanup();
  permissions.clear();
  sceneProps.length = 0;
  webgl.available = true;
  savedDesign.document = null;
  siteCountry.current = null;
  vi.clearAllMocks();
});

describe('SiteLayoutWidget', () => {
  it('picks the first accessible site with stations by default', () => {
    expect(defaultLayoutSite(SITES)?.id).toBe('sit_main');
    expect(defaultLayoutSite(SITES.slice(0, 1))?.id).toBe('sit_empty');
    expect(defaultLayoutSite([])).toBeUndefined();
  });

  it('shows the default site view only, with the site picker and a link to its Layout tab', async () => {
    renderWidget();
    await screen.findByTestId('site-layout-3d-stub');

    const picked = screen.getByLabelText<HTMLInputElement>('dashboard.siteLayout.siteLabel');
    expect(picked.value).toBe('Main Street');
    // Clearing the pick opens the site search, which lists the sites.
    fireEvent.click(screen.getByRole('button', { name: 'common.clear' }));
    fireEvent.focus(screen.getByLabelText('dashboard.siteLayout.siteLabel'));
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Empty Lot', 'Main Street', 'Depot']);
    expect(
      screen.getByRole('link', { name: /dashboard.siteLayout.openLayout/ }).getAttribute('href'),
    ).toBe('/sites/sit_main?tab=layout');

    // View only: no edit controls, the front camera, the widget stage.
    const props = sceneProps.at(-1) ?? {};
    expect(props['viewOnly']).toBe(true);
    // The card is as wide as a phone: one finger on it must scroll the page.
    expect(props['pageScroll']).toBe(true);
    expect(props['cameraView']).toBe('front');
    expect(props['stageClassName']).toBe('h-[360px] sm:h-[460px]');
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
    expect(getMock).toHaveBeenCalledWith('/v1/sites/sit_main/layout');
    // Load management is read only with its permission.
    expect(getMock).not.toHaveBeenCalledWith('/v1/sites/sit_main/load-management');
  });

  it.each([
    ['France', 'eu', 'fr'],
    ['United Kingdom', 'us', 'uk'],
  ])('draws the road signs of the country of a site in %s', async (country, region, signs) => {
    siteCountry.current = country;
    renderWidget();
    await screen.findByTestId('site-layout-3d-stub');
    await waitFor(() => {
      expect(sceneProps.at(-1)).toMatchObject({ region, roadSigns: signs });
    });
  });

  it('shows the chosen site and saves another pick', async () => {
    const { onSiteChange } = renderWidget({ siteId: 'sit_depot' });
    await screen.findByTestId('site-layout-3d-stub');
    expect(
      screen.getByRole('link', { name: /dashboard.siteLayout.openLayout/ }).getAttribute('href'),
    ).toBe('/sites/sit_depot?tab=layout');

    expect(screen.getByLabelText<HTMLInputElement>('dashboard.siteLayout.siteLabel').value).toBe(
      'Depot',
    );
    fireEvent.click(screen.getByRole('button', { name: 'common.clear' }));
    // Clearing alone keeps the shown site.
    expect(onSiteChange).not.toHaveBeenCalled();
    fireEvent.focus(screen.getByLabelText('dashboard.siteLayout.siteLabel'));
    fireEvent.click(await screen.findByRole('option', { name: 'Empty Lot' }));
    expect(onSiteChange).toHaveBeenCalledWith('sit_empty');
  });

  it('lists a chosen site past the first page under its own name', async () => {
    renderWidget({ siteId: 'sit_far' });
    await screen.findByTestId('site-layout-3d-stub');
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('dashboard.siteLayout.siteLabel').value).toBe(
        'Far Away',
      );
    });
  });

  it('says quietly that a chosen site is gone and shows the default one', async () => {
    renderWidget({ siteId: null, siteUnavailable: true });
    expect(
      await screen.findByText('dashboard.siteLayout.siteUnavailable:Main Street'),
    ).toBeTruthy();
    await screen.findByTestId('site-layout-3d-stub');
  });

  it('shows the loading spinner, labeled and without text, while the 3D view loads', async () => {
    let finish: () => void = () => undefined;
    chunk.loading = new Promise<void>((resolve) => {
      finish = resolve;
    });
    renderWidget();
    const loading = await screen.findByTestId('site-layout-widget-3d-loading');
    const status = within(loading).getByRole('status', { name: 'sites.layoutView.loading3d' });
    expect(status.querySelector('img')?.getAttribute('src')).toBe('/evtivity-logo-animated.svg');
    expect(loading.textContent).toBe('');

    chunk.loading = null;
    finish();
    await screen.findByTestId('site-layout-3d-stub');
    expect(screen.queryByTestId('site-layout-widget-3d-loading')).toBeNull();
  });

  it('draws the saved design read only: its floor elements, no designer chrome', async () => {
    savedDesign.document = {
      v: 1,
      floors: [
        {
          id: 'level-0',
          name: 'Ground',
          level: 0,
          facingDeg: 0,
          elements: [
            {
              id: 'el-saved',
              v: 1,
              kind: 'label',
              geometry: { type: 'point', at: { x: 1, z: 2 }, angleDeg: 0 },
              text: 'Saved Sign',
            },
          ],
          equipment: [],
          evseSpaces: [],
          plan: null,
        },
      ],
    };
    renderWidget();
    await screen.findByTestId('site-layout-3d-stub');
    expect(getMock).toHaveBeenCalledWith('/v1/sites/sit_main/layout-design');
    await waitFor(() => {
      const designed = sceneProps.at(-1)?.['designed'] as { elements: Array<{ id: string }> };
      expect(designed.elements[0]?.id).toBe('el-saved');
    });
    const props = sceneProps.at(-1) ?? {};
    expect(props['viewOnly']).toBe(true);
    expect(props['cameraView']).toBe('front');
    expect(props['chargerStyles']).toBeInstanceOf(Map);
    // No designer toolbar, Browser or Save on the card.
    expect(screen.queryByRole('button', { name: /layoutDesigner\./ })).toBeNull();
    expect(screen.queryByRole('region', { name: 'layoutDesigner.browser.label' })).toBeNull();
  });

  it('draws the generated layout when the site has no saved design', async () => {
    renderWidget();
    await screen.findByTestId('site-layout-3d-stub');
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/sites/sit_main/layout-design');
    });
    const designed = sceneProps.at(-1)?.['designed'] as { elements: Array<{ kind: string }> };
    // The generator draws the parking lot around the two stations.
    expect(designed.elements.length).toBeGreaterThan(0);
    expect(designed.elements.some((e) => e.kind === 'label')).toBe(false);
  });

  it('resets the view with Reset View', async () => {
    renderWidget();
    await screen.findByTestId('site-layout-3d-stub');
    expect(sceneProps.at(-1)?.['fitKey']).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: /dashboard.siteLayout.resetView/ }));
    expect(sceneProps.at(-1)?.['fitKey']).toBe(1);
  });

  it('lists the stations and draws no 3D view without WebGL', async () => {
    webgl.available = false;
    renderWidget();
    expect(await screen.findByTestId('site-layout-widget-webgl-note')).toBeTruthy();
    expect(screen.getAllByTestId(/^site-layout-list-/).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('site-layout-3d-stub')).toBeNull();
    expect(screen.queryByRole('button', { name: /dashboard.siteLayout.resetView/ })).toBeNull();
  });

  it('polls load management only with its permission', async () => {
    permissions.add('loadManagement:read');
    renderWidget();
    await screen.findByTestId('site-layout-3d-stub');
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/sites/sit_main/load-management');
    });
  });

  // The equipment shows whether or not load
  // management is on; the cable runs only while it is on.
  it.each([
    [false, false],
    [true, true],
  ])(
    'passes the panels with load management on=%s and links shown=%s',
    async (isEnabled, linked) => {
      permissions.add('loadManagement:read');
      const hierarchy = [{ id: 'p1', name: 'Main', childPanels: [], circuits: [] }];
      mockApi();
      const base = getMock.getMockImplementation();
      getMock.mockImplementation((url: string) =>
        url === '/v1/sites/sit_main/load-management'
          ? Promise.resolve({ config: { isEnabled }, hierarchy, stations: [] })
          : (base?.(url) as Promise<unknown>),
      );
      renderWidget();
      await waitFor(() => {
        expect(sceneProps.at(-1)?.['hierarchy']).toEqual(hierarchy);
      });
      expect(sceneProps.at(-1)?.['loadManaged']).toBe(linked);
    },
  );

  it('passes no panels and no links without the load management permission', async () => {
    renderWidget();
    await screen.findByTestId('site-layout-3d-stub');
    expect(sceneProps.at(-1)?.['hierarchy']).toBeNull();
    expect(sceneProps.at(-1)?.['loadManaged']).toBe(false);
  });

  it('says so when the user has no site', async () => {
    getMock.mockImplementation((url: string) =>
      url === '/v1/sites?limit=100'
        ? Promise.resolve({ data: [], total: 0 })
        : Promise.reject(new Error(`unexpected ${url}`)),
    );
    renderWidget();
    expect(await screen.findByText('dashboard.siteLayout.noSites')).toBeTruthy();
    expect(screen.queryByLabelText('dashboard.siteLayout.siteLabel')).toBeNull();
  });
});

// The dashboard chunk must not carry three.js: only SiteLayout3D (loaded
// with React.lazy) imports the scene, and nothing on the dashboard imports
// SiteLayout3D or three statically.
const SOURCES = import.meta.glob<string>(
  [
    '../../../pages/Dashboard.tsx',
    '../SiteLayoutWidget.tsx',
    '../../layout/site-layout-data.ts',
    '../../../hooks/use-dashboard-layout.ts',
    '../../layout/designer/designer-site.ts',
    '../../layout/designer/use-site-controllers.ts',
  ],
  { query: '?raw', import: 'default', eager: true },
);

describe('dashboard bundle split', () => {
  it('keeps three.js and the 3D scene out of the dashboard entry', () => {
    expect(Object.keys(SOURCES)).toHaveLength(6);
    for (const [file, source] of Object.entries(SOURCES)) {
      expect(source, file).not.toMatch(/from ['"]three(\/|['"])/);
      expect(source, file).not.toMatch(/site-layout-scene/);
      expect(source, file).not.toMatch(/import [^;]*from ['"][^'"]*SiteLayout3D['"]/);
    }
    expect(SOURCES['../SiteLayoutWidget.tsx']).toMatch(
      /lazy\(\(\) =>\s*import\('@\/components\/layout\/designer\/DesignerViewer'\)/,
    );
  });
});
