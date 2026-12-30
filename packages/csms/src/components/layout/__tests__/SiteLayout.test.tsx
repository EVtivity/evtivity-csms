// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { use } from 'react';

const { getMock, putMock, permissions, webgl, chunk } = vi.hoisted(() => {
  // jsdom has no matchMedia: every media query reads false (the desktop frame).
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
  return {
    getMock: vi.fn(),
    putMock: vi.fn(),
    permissions: new Set<string>(),
    webgl: { available: true },
    // While set, the 3D view suspends as if its lazy chunk were still loading.
    chunk: { loading: null as Promise<void> | null },
  };
});

vi.mock('react-i18next', () => ({
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown> | string) =>
      typeof opts === 'object' && 'id' in opts ? `${key}:${String(opts['id'])}` : key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/lib/api', () => ({
  api: { get: getMock, put: putMock, post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  ApiError: class ApiError extends Error {
    body: unknown = null;
  },
  getApiErrorCode: () => null,
}));

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (permission: string) => permissions.has(permission),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

vi.mock('@/lib/webgl', () => ({ webglAvailable: () => webgl.available }));

vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

// The 3D scene (three.js) is covered by SiteLayout3D.test.tsx; the tab only needs its props.
vi.mock('../SiteLayout3D', () => ({
  default: (props: {
    replaying?: boolean;
    replayedAt?: string;
    stations: Array<{ status: string; isOnline: boolean }>;
    currentDrawKw: (id: string) => number | undefined;
    hierarchy: unknown[] | null;
    loadManaged: boolean;
    liveOcppSiteId?: string;
    terminals: ReadonlyMap<string, unknown>;
    insights?: ReadonlyMap<string, unknown>;
    designed?: unknown;
  }) => {
    if (chunk.loading != null) use(chunk.loading);
    return (
      <div
        data-testid="site-layout-3d"
        data-replaying={String(props.replaying === true)}
        data-replayed-at={props.replayedAt ?? ''}
        data-statuses={props.stations.map((s) => `${s.status}:${String(s.isOnline)}`).join(',')}
        data-draw={String(props.currentDrawKw('sta_ac') ?? '')}
        data-panels={props.hierarchy == null ? 'none' : String(props.hierarchy.length)}
        data-load-managed={String(props.loadManaged)}
        data-live-ocpp={props.liveOcppSiteId ?? ''}
        data-insights={String(props.insights != null)}
        data-designed={String(props.designed != null)}
      >
        {props.stations.length}
      </div>
    );
  },
}));

import { effectiveLayoutSettings } from '@evtivity/lib/site-layout';
import { SiteLayout } from '../SiteLayout';

const connector = (overrides: Record<string, unknown> = {}) => ({
  connectorId: 1,
  connectorType: 'Type2',
  maxPowerKw: 22,
  status: 'available',
  isPluggedIn: false,
  energyDeliveredWh: null,
  ...overrides,
});

const STATIONS = [
  {
    id: 'sta_ac',
    stationId: 'CS-AC',
    model: null,
    status: 'faulted',
    statusReason: 'station_faulted',
    isOnline: true,
    securityProfile: 1,
    positionX: 20,
    positionY: 20,
    placed: true,
    chargingKind: 'ac',
    cellular: true,
    connectionType: 'cellular',
    signal: { bars: 2, dbm: -92 },
    inMaintenance: false,
    displayMessage: null,
    evses: [{ evseId: 1, connectors: [connector({ maxPowerKw: 60, status: 'faulted' })] }],
  },
  {
    id: 'sta_dc',
    stationId: 'CS-DC',
    model: 'Terra',
    status: 'available',
    statusReason: null,
    isOnline: true,
    securityProfile: 1,
    positionX: 220,
    positionY: 20,
    placed: false,
    chargingKind: 'dc',
    cellular: false,
    connectionType: 'wifi_or_wired',
    signal: null,
    inMaintenance: true,
    displayMessage: null,
    evses: [{ evseId: 1, connectors: [connector({ connectorType: 'CCS2', maxPowerKw: 150 })] }],
  },
];

const LOAD = {
  config: { isEnabled: true, strategy: 'equal_share' },
  hierarchy: [],
  stations: [{ id: 'sta_ac', currentDrawKw: 7, allocatedLimitKw: 11 }],
};

function wrap(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SiteLayout siteId="sit_1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const DAY_FROM = '2026-01-10T05:00:00.000Z';
const minute = (m: number): string => new Date(Date.parse(DAY_FROM) + m * 60_000).toISOString();
const REPLAY = {
  date: '2026-01-10',
  timezone: 'America/New_York',
  from: DAY_FROM,
  to: '2026-01-11T04:59:59.999Z',
  stations: [
    {
      id: 'sta_ac',
      initialOnline: true,
      onlineChanges: [],
      connectors: [
        {
          evseId: 1,
          connectorId: 1,
          initialStatus: 'Available',
          changes: [{ at: minute(600), status: 'Charging' }],
        },
      ],
      sessions: [{ startedAt: minute(600), endedAt: minute(700), energyWh: 10_000 }],
      power: [{ at: minute(600), kw: 11 }],
    },
  ],
};

function serve(site: Record<string, unknown> = { id: 'sit_1', name: 'Main' }): void {
  getMock.mockImplementation((url: string) =>
    Promise.resolve(
      url.endsWith('/layout')
        ? STATIONS
        : url.endsWith('/layout-design')
          ? { revision: 0, document: null, updatedAt: null, updatedBy: null }
          : url.includes('/layout/replay?date=')
            ? REPLAY
            : url.endsWith('/load-management')
              ? LOAD
              : url === '/v1/sites/sit_1'
                ? site
                : {},
    ),
  );
}

const saveButton = () => screen.queryByRole('button', { name: 'layoutDesigner.ribbon.save' });
const viewModeButton = () =>
  screen.queryByRole('button', { name: 'layoutDesigner.ribbon.viewMode' });

// The tab loads the designer with React.lazy: load its module graph once up
// front, so the first test's wait measures the tab, not the module import.
beforeAll(async () => {
  await import('../designer/DesignerEditor');
}, 60_000);

beforeEach(() => {
  serve();
  webgl.available = true;
});

afterEach(() => {
  cleanup();
  permissions.clear();
  vi.clearAllMocks();
});

describe('SiteLayout designer view', () => {
  it('shows the designer in View mode with the live data and no Edit or Save for a viewer', async () => {
    wrap();
    const view = await screen.findByTestId('site-layout-3d');
    await waitFor(() => {
      expect(view.getAttribute('data-live-ocpp')).toBe('sit_1');
    });
    expect(view.getAttribute('data-designed')).toBe('true');
    expect(view.getAttribute('data-load-managed')).toBe('true');
    expect(view.getAttribute('data-insights')).toBe('true');
    expect(view.getAttribute('data-draw')).toBe('7');
    expect(saveButton()).toBeNull();
    expect(viewModeButton()).toBeNull();
    expect(screen.queryByRole('button', { name: 'layoutDesigner.ribbon.editMode' })).toBeNull();
    expect(putMock).not.toHaveBeenCalled();
  });

  it('opens a writer in View mode with Edit, Save in Edit mode; Edit mode draws without the live data', async () => {
    permissions.add('sites:write');
    wrap();
    const view = await screen.findByTestId('site-layout-3d');
    await waitFor(() => {
      expect(view.getAttribute('data-live-ocpp')).toBe('sit_1');
    });
    // The small View menu: Save shows once there is something to save.
    expect(saveButton()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.ribbon.editMode' }));
    expect(saveButton()).not.toBeNull();
    expect(viewModeButton()).not.toBeNull();
    await waitFor(() => {
      expect(screen.getByTestId('site-layout-3d').getAttribute('data-live-ocpp')).toBe('');
    });
    expect(screen.getByTestId('site-layout-3d').getAttribute('data-draw')).toBe('');
  });

  it('shows only the designer, even when the browser kept the old 2D view choice', async () => {
    permissions.add('sites:write');
    // The old Layout tab opened its 2D card board when this was stored.
    localStorage.setItem('site-layout-view', '2d');
    try {
      wrap();
      await screen.findByTestId('site-layout-3d');
      expect(document.querySelectorAll('[data-designer-stage]')).toHaveLength(1);
      // The 2D board was the tab's only `role="application"` outside the 3D stage.
      expect(document.querySelectorAll('[role="application"]')).toHaveLength(0);
      expect(screen.getAllByTestId('site-layout-3d')).toHaveLength(1);
    } finally {
      localStorage.removeItem('site-layout-view');
    }
  });

  it('shows the loading spinner, labeled and without text, while the designer loads', async () => {
    let finish: () => void = () => undefined;
    chunk.loading = new Promise<void>((resolve) => {
      finish = resolve;
    });
    wrap();
    const loading = await screen.findByTestId('site-layout-3d-loading');
    expect(
      within(loading).getByRole('status', { name: 'sites.layoutView.loading3d' }),
    ).toBeDefined();
    expect(loading.textContent).toBe('');
    chunk.loading = null;
    finish();
    expect(await screen.findByTestId('site-layout-3d')).toBeDefined();
  });

  it('lists the stations with their state when WebGL is unavailable', async () => {
    webgl.available = false;
    wrap();
    expect(await screen.findByTestId('site-layout-webgl-note')).toBeDefined();
    expect(screen.queryByTestId('site-layout-3d')).toBeNull();
    const list = screen.getByRole('list', { name: 'sites.layoutView.stationList' });
    expect(within(list).getAllByRole('button')).toHaveLength(STATIONS.length);
    expect(within(list).getByText(STATIONS[0]?.stationId ?? '')).toBeDefined();
  });

  it('opens the editor of a site with a saved layout and no station, to change its type', async () => {
    permissions.add('sites:write');
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/layout')
          ? []
          : url === '/v1/sites/sit_1'
            ? { id: 'sit_1', name: 'Main', siteType: 'depot', layoutDesignType: 'depot' }
            : url.endsWith('/layout-design')
              ? { revision: 0, document: null, updatedAt: null, updatedBy: null }
              : {},
      ),
    );
    wrap();
    expect(await screen.findByTestId('site-layout-3d')).toBeDefined();
    // The layout, not the start page of an empty site (the station list still says there is none).
    expect(screen.queryByText('sites.layoutEmptyHint')).toBeNull();
    expect(screen.getByRole('button', { name: 'layoutDesigner.ribbon.editMode' })).toBeDefined();
  });

  it('says what a saved depot gives up before its layout gets another type', async () => {
    permissions.add('sites:write');
    // The stored settings stay those of the first layout: a parking lot.
    serve({ id: 'sit_1', name: 'Main', siteType: 'depot', layoutDesignType: 'depot' });
    wrap();
    await screen.findByTestId('site-layout-3d');
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.ribbon.editMode' }));
    const [siteType] = screen.getAllByRole('button', { name: 'layoutDesigner.ribbon.siteType' });
    fireEvent.click(siteType as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: 'layoutDesigner.siteTypes.campus' }));
    expect(await screen.findByText('layoutDesigner.confirm.typeDepot')).not.toBeNull();
  });

  it('leads on from a site without stations: add one, or draw the layout first', async () => {
    permissions.add('stations:write');
    permissions.add('sites:write');
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/layout')
          ? []
          : url.endsWith('/layout-design')
            ? { revision: 0, document: null, updatedAt: null, updatedBy: null }
            : {},
      ),
    );
    wrap();
    expect(await screen.findByText('sites.noStationsAtSite')).toBeDefined();
    expect(screen.queryByTestId('site-layout-replay-toggle')).toBeNull();
    expect(screen.getByRole('button', { name: 'stations.createStation' })).toBeDefined();
    // The layout can be drawn before the stations are there: the editor opens in Edit mode.
    fireEvent.click(screen.getByRole('button', { name: 'sites.drawLayout' }));
    expect(
      await screen.findByRole('button', { name: 'layoutDesigner.ribbon.viewMode' }),
    ).toBeDefined();
  });

  it('passes no panels and no links when load management cannot be read', async () => {
    getMock.mockImplementation((url: string) =>
      url.endsWith('/layout')
        ? Promise.resolve(STATIONS)
        : url.endsWith('/load-management')
          ? Promise.reject(new Error('403'))
          : url.endsWith('/layout-design')
            ? Promise.resolve({ revision: 0, document: null })
            : Promise.resolve({}),
    );
    wrap();
    const view = await screen.findByTestId('site-layout-3d');
    expect(view.getAttribute('data-panels')).toBe('none');
    expect(view.getAttribute('data-load-managed')).toBe('false');
  });

  it('replays a day: the frame draws in View mode without Edit or live commands, then back to live', async () => {
    permissions.add('sites:write');
    wrap();
    await screen.findByTestId('site-layout-3d');
    fireEvent.click(screen.getByTestId('site-layout-replay-toggle'));
    expect(await screen.findByTestId('site-layout-replay')).toBeDefined();
    await waitFor(() => {
      expect(screen.getByTestId('site-layout-3d').getAttribute('data-replaying')).toBe('true');
    });
    // Move to 10:03: the replayed station charges at 11 kW (the live one was faulted).
    fireEvent.change(screen.getByTestId('site-layout-replay-slider'), { target: { value: '603' } });
    await waitFor(() => {
      expect(screen.getByTestId('site-layout-3d').getAttribute('data-statuses')).toContain(
        'charging:true',
      );
    });
    const view = screen.getByTestId('site-layout-3d');
    expect(view.getAttribute('data-draw')).toBe('11');
    expect(view.getAttribute('data-replayed-at')).toMatch(/T\d\d:03:00\.000Z$/);
    expect(view.getAttribute('data-live-ocpp')).toBe('');
    // A replay shows in View mode only: no Edit and no Save.
    expect(viewModeButton()).toBeNull();
    expect(screen.queryByRole('button', { name: 'layoutDesigner.ribbon.editMode' })).toBeNull();
    expect(saveButton()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /sites\.layoutView\.replayBackToLive/ }));
    expect(screen.queryByTestId('site-layout-replay')).toBeNull();
    await waitFor(() => {
      expect(screen.getByTestId('site-layout-3d').getAttribute('data-replaying')).toBe('false');
    });
    expect(screen.getByTestId('site-layout-3d').getAttribute('data-statuses')).toContain(
      'faulted:true',
    );
    expect(screen.getByRole('button', { name: 'layoutDesigner.ribbon.editMode' })).toBeTruthy();
  });
});

describe('SiteLayout legend', () => {
  it('lists the states a station can reach and those shown, each with its icon, once', async () => {
    wrap();
    const legend = await screen.findByTestId('site-layout-state-legend');
    for (const state of [
      'faulted',
      'unavailable',
      'maintenance',
      'offline',
      'charging',
      'available',
    ]) {
      expect(
        within(legend).getAllByRole('img', { name: `sites.layoutState.${state}` }),
      ).toHaveLength(1);
    }
    expect(within(legend).queryByRole('img', { name: 'sites.layoutState.reserved' })).toBeNull();
    expect(within(legend).getByTestId('site-layout-ac-legend')).toBeDefined();
    expect(within(legend).getByTestId('site-layout-dc-legend')).toBeDefined();
    expect(within(legend).queryByTestId('site-layout-bus-bay-legend')).toBeNull();
  });

  it('names the AC chargers by site type and shows energy assets on a parking lot only', async () => {
    serve({
      id: 'sit_1',
      name: 'Main Street',
      layoutSettings: {
        ...effectiveLayoutSettings(null),
        siteType: 'curbside',
        energyAssets: [{ id: 'bat-1', x: -4, z: 2 }],
      },
    });
    wrap();
    const legend = await screen.findByTestId('site-layout-state-legend');
    expect(await within(legend).findByText('sites.layoutView.acPost')).toBeDefined();
    expect(within(legend).queryByTestId('site-layout-battery-legend')).toBeNull();
  });
});
