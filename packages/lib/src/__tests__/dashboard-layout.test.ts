// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  DASHBOARD_LAYOUT_MAX_ITEMS,
  DASHBOARD_SITE_ID_MAX_LENGTH,
  DASHBOARD_WIDGETS,
  dashboardLayoutProblem,
  defaultDashboardLayout,
  isDefaultDashboardLayout,
  resolveDashboardLayout,
} from '../dashboard-layout.js';

// The Local Controllers switch and the SIM providers are off by default, so their charts are in no
// default-audience layout.
const DEFAULT_AUDIENCE_WIDGETS = DASHBOARD_WIDGETS.filter(
  (w) => w.localController !== true && w.sim !== true,
).length;

describe('dashboard layout', () => {
  it('has unique ids and hides only the four new charts, the security events card and the worker charts by default', () => {
    const ids = DASHBOARD_WIDGETS.map((w) => w.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      // Fleet, load management, Local Controller and SIM items depend on the audience (their own tests).
      DASHBOARD_WIDGETS.filter(
        (w) =>
          w.defaultHidden &&
          w.fleet !== true &&
          w.loadManagement !== true &&
          w.localController !== true &&
          w.sim !== true,
      )
        .map((w) => w.id)
        .sort(),
    ).toEqual([
      'chart.cronJobs',
      'chart.evsesByConnectorType',
      'chart.freeVend',
      'chart.locationsByCity',
      'chart.plugAndCharge',
      'chart.securityEvents',
      'chart.workerJobDuration',
      'chart.workerJobThroughput',
      'chart.workerJobsByQueue',
    ]);
    for (const w of DASHBOARD_WIDGETS) {
      expect(w.id.startsWith('chart.')).toBe(true);
    }
  });

  it('accepts the default layout and a partial one, ignoring the stat cards of an earlier client', () => {
    expect(dashboardLayoutProblem(defaultDashboardLayout())).toBeNull();
    expect(
      dashboardLayoutProblem({ version: 1, charts: [{ id: 'chart.energy', hidden: true }] }),
    ).toBeNull();
    expect(
      dashboardLayoutProblem({
        version: 1,
        cards: [{ id: 'card.uptime', hidden: true }],
        charts: [],
      }),
    ).toBeNull();
  });

  it('refuses unknown ids, stat card ids, duplicates and oversized input', () => {
    expect(dashboardLayoutProblem({ version: 1, charts: [{ id: 'nope', hidden: false }] })).toMatch(
      /unknown/,
    );
    expect(
      dashboardLayoutProblem({ version: 1, charts: [{ id: 'card.totalStations', hidden: false }] }),
    ).toMatch(/unknown/);
    expect(
      dashboardLayoutProblem({
        version: 1,
        charts: [
          { id: 'chart.energy', hidden: false },
          { id: 'chart.energy', hidden: true },
        ],
      }),
    ).toMatch(/duplicate/);
    expect(
      dashboardLayoutProblem({
        version: 1,
        charts: Array.from({ length: DASHBOARD_LAYOUT_MAX_ITEMS + 1 }, () => ({
          id: 'chart.energy',
          hidden: false,
        })),
      }),
    ).toMatch(/more than/);
    expect(dashboardLayoutProblem({ version: 2, charts: [] })).toMatch(/version/);
    expect(dashboardLayoutProblem({ version: 1, charts: [{ id: 'chart.energy' }] })).toMatch(
      /id, hidden/,
    );
    expect(dashboardLayoutProblem(null)).toMatch(/object/);
    expect(dashboardLayoutProblem({ version: 1, charts: {} })).toMatch(/array/);
    expect(dashboardLayoutProblem({ version: 1 })).toMatch(/array/);
  });

  it('drops removed and stat card ids and appends missing charts at their default visibility', () => {
    const resolved = resolveDashboardLayout({
      version: 1,
      cards: [{ id: 'card.uptime', hidden: true }],
      charts: [
        { id: 'chart.freeVend', hidden: false },
        { id: 'chart.gone', hidden: false },
        { id: 'card.totalStations', hidden: true },
        { id: 'chart.freeVend', hidden: true },
        { id: 'chart.energy', hidden: true },
      ],
    });
    expect(Object.keys(resolved)).toEqual(['version', 'charts']);
    expect(resolved.charts[0]).toEqual({ id: 'chart.freeVend', hidden: false });
    expect(resolved.charts[1]).toEqual({ id: 'chart.energy', hidden: true });
    expect(resolved.charts.some((c) => !c.id.startsWith('chart.'))).toBe(false);
    expect(resolved.charts.some((c) => c.id === 'chart.gone')).toBe(false);
    expect(resolved.charts.filter((c) => c.id === 'chart.freeVend')).toHaveLength(1);
    expect(resolved.charts.find((c) => c.id === 'chart.plugAndCharge')?.hidden).toBe(true);
    expect(resolved.charts).toHaveLength(DEFAULT_AUDIENCE_WIDGETS);
    expect(resolveDashboardLayout(null)).toEqual(defaultDashboardLayout());
    expect(resolveDashboardLayout({ version: 7 })).toEqual(defaultDashboardLayout());
  });

  it('places the security events card hidden, full width, right after the station status chart', () => {
    const ids = defaultDashboardLayout().charts.map((c) => c.id);
    expect(ids.indexOf('chart.securityEvents')).toBe(ids.indexOf('chart.stationStatus') + 1);
    expect(DASHBOARD_WIDGETS.find((w) => w.id === 'chart.securityEvents')).toMatchObject({
      defaultHidden: true,
      span: 'full',
    });
    expect(defaultDashboardLayout().charts.find((c) => c.id === 'chart.securityEvents')).toEqual({
      id: 'chart.securityEvents',
      hidden: true,
    });
    // A layout saved before the card existed gets it, hidden, before the utilization chart.
    const saved = defaultDashboardLayout()
      .charts.filter((c) => c.id !== 'chart.securityEvents')
      .reverse();
    const resolved = resolveDashboardLayout({ version: 1, charts: saved }).charts;
    const at = resolved.findIndex((c) => c.id === 'chart.securityEvents');
    expect(resolved[at + 1]?.id).toBe('chart.utilization');
    expect(resolved[at]?.hidden).toBe(true);
    // A layout that saved the card shown keeps it shown.
    const shown = defaultDashboardLayout().charts.map((c) =>
      c.id === 'chart.securityEvents' ? { ...c, hidden: false } : c,
    );
    const kept = resolveDashboardLayout({ version: 1, charts: shown }).charts;
    expect(kept.find((c) => c.id === 'chart.securityEvents')?.hidden).toBe(false);
  });

  it('puts the 3D site layout above the map in the default layout and in a layout saved before it', () => {
    const ids = defaultDashboardLayout().charts.map((c) => c.id);
    expect(ids.indexOf('chart.siteLayout3d')).toBe(ids.indexOf('chart.stationMap') - 1);
    expect(defaultDashboardLayout().charts.find((c) => c.id === 'chart.siteLayout3d')).toEqual({
      id: 'chart.siteLayout3d',
      hidden: false,
    });

    // A layout saved before the widget existed, with the map moved to the top.
    const saved = defaultDashboardLayout()
      .charts.filter((c) => c.id !== 'chart.siteLayout3d')
      .reverse();
    const resolved = resolveDashboardLayout({ version: 1, charts: saved }).charts.map((c) => c.id);
    expect(resolved.indexOf('chart.siteLayout3d')).toBe(resolved.indexOf('chart.stationMap') - 1);
    expect(resolved).toHaveLength(DEFAULT_AUDIENCE_WIDGETS);

    // Every other missing chart is appended; the widget goes above the map.
    const partial = resolveDashboardLayout({
      version: 1,
      charts: [
        { id: 'chart.stationMap', hidden: false },
        { id: 'chart.energy', hidden: false },
      ],
    }).charts.map((c) => c.id);
    expect(partial.slice(0, 3)).toEqual(['chart.siteLayout3d', 'chart.stationMap', 'chart.energy']);
    expect(partial[3]).toBe('chart.aiInsights');
  });

  it('keeps the site of the 3D site layout and refuses a site on any other chart', () => {
    const withSite = {
      version: 1,
      charts: [
        { id: 'chart.siteLayout3d', hidden: false, siteId: 'sit_1' },
        { id: 'chart.energy', hidden: false, siteId: null },
      ],
    };
    expect(dashboardLayoutProblem(withSite)).toBeNull();
    // The load management chart enters right before the 3D site layout.
    const resolved = resolveDashboardLayout(withSite).charts.filter(
      (c) => c.id !== 'chart.loadManagement',
    );
    expect(resolved[0]).toEqual({ id: 'chart.siteLayout3d', hidden: false, siteId: 'sit_1' });
    expect(resolved[1]).toEqual({ id: 'chart.energy', hidden: false });

    expect(
      dashboardLayoutProblem({
        version: 1,
        charts: [{ id: 'chart.energy', hidden: false, siteId: 'sit_1' }],
      }),
    ).toMatch(/takes no siteId/);
    for (const siteId of ['', 5, 'x'.repeat(DASHBOARD_SITE_ID_MAX_LENGTH + 1)]) {
      expect(
        dashboardLayoutProblem({
          version: 1,
          charts: [{ id: 'chart.siteLayout3d', hidden: false, siteId }],
        }),
      ).toMatch(/siteId/);
    }
    // A stored site that is not a valid id is dropped on read.
    expect(
      resolveDashboardLayout({
        version: 1,
        charts: [{ id: 'chart.siteLayout3d', hidden: true, siteId: 42 }],
      }).charts.find((c) => c.id === 'chart.siteLayout3d'),
    ).toEqual({ id: 'chart.siteLayout3d', hidden: true });
  });

  it('tells the default layout from a customized one', () => {
    expect(isDefaultDashboardLayout(defaultDashboardLayout())).toBe(true);
    const moved = defaultDashboardLayout();
    moved.charts.reverse();
    expect(isDefaultDashboardLayout(moved)).toBe(false);
  });
});

describe('dashboard fleet items', () => {
  const FLEET_IDS = [
    'chart.fleetEnergy',
    'chart.fleetSessions',
    'chart.fleetCost',
    'chart.fleetInvoices',
    'chart.fleetChargingSessions',
  ];
  const shown = (layout: ReturnType<typeof defaultDashboardLayout>): string[] =>
    layout.charts.filter((c) => !c.hidden).map((c) => c.id);

  it('hides the fleet charts by default for operators and shows them to fleet users', () => {
    expect(DASHBOARD_WIDGETS.filter((w) => w.fleet === true).map((w) => w.id)).toEqual(FLEET_IDS);
    const operator = defaultDashboardLayout();
    for (const id of FLEET_IDS) {
      expect(operator.charts.find((c) => c.id === id)?.hidden, id).toBe(true);
    }
    const fleetUser = defaultDashboardLayout({ fleetUser: true });
    expect(shown(fleetUser)).toEqual(expect.arrayContaining(FLEET_IDS));
    expect(isDefaultDashboardLayout(fleetUser, { fleetUser: true })).toBe(true);
    expect(isDefaultDashboardLayout(fleetUser)).toBe(false);
  });

  it('adds the fleet charts to a layout saved before them with the audience default', () => {
    const saved = { version: 1, charts: [{ id: 'chart.energy', hidden: false }] };
    const forFleetUser = resolveDashboardLayout(saved, { fleetUser: true });
    expect(shown(forFleetUser)).toEqual(expect.arrayContaining(FLEET_IDS));
    const forOperator = resolveDashboardLayout(saved);
    expect(shown(forOperator).some((id) => FLEET_IDS.includes(id))).toBe(false);
  });

  it('skips the fleet items of a saved layout while Fleets is off, and keeps the rest', () => {
    const saved = {
      version: 1,
      charts: [
        { id: 'chart.fleetEnergy', hidden: false },
        { id: 'chart.energy', hidden: false },
      ],
    };
    expect(dashboardLayoutProblem(saved)).toBeNull();
    const off = resolveDashboardLayout(saved, { fleetsEnabled: false });
    expect(off.charts.some((c) => FLEET_IDS.includes(c.id))).toBe(false);
    expect(off.charts[0]).toEqual({ id: 'chart.energy', hidden: false });
    expect(
      defaultDashboardLayout({ fleetUser: true, fleetsEnabled: false }).charts.map((c) => c.id),
    ).not.toContain('chart.fleetEnergy');
    // On again: the saved place and visibility come back.
    expect(resolveDashboardLayout(saved).charts[0]).toEqual({
      id: 'chart.fleetEnergy',
      hidden: false,
    });
  });
});

describe('dashboard load management chart', () => {
  const lm = (layout: { charts: Array<{ id: string; hidden: boolean }> }) =>
    layout.charts.find((c) => c.id === 'chart.loadManagement');

  it('is full width and shown by default only to a user with a site that has load management on', () => {
    expect(DASHBOARD_WIDGETS.find((w) => w.id === 'chart.loadManagement')?.span).toBe('full');
    expect(lm(defaultDashboardLayout())?.hidden).toBe(true);
    expect(lm(defaultDashboardLayout({ loadManagementSites: false }))?.hidden).toBe(true);
    expect(lm(defaultDashboardLayout({ loadManagementSites: true }))?.hidden).toBe(false);
  });

  it('stands right before the 3D site layout, also in a layout saved before it', () => {
    const ids = defaultDashboardLayout().charts.map((c) => c.id);
    expect(ids.indexOf('chart.loadManagement')).toBe(ids.indexOf('chart.siteLayout3d') - 1);
    const saved = resolveDashboardLayout(
      {
        version: 1,
        charts: [
          { id: 'chart.siteLayout3d', hidden: false },
          { id: 'chart.energy', hidden: false },
        ],
      },
      { loadManagementSites: true },
    );
    expect(saved.charts.slice(0, 2)).toEqual([
      { id: 'chart.loadManagement', hidden: false },
      { id: 'chart.siteLayout3d', hidden: false },
    ]);
  });

  it('keeps the choice a saved layout holds, whatever the audience', () => {
    const saved = { version: 1, charts: [{ id: 'chart.loadManagement', hidden: true }] };
    expect(lm(resolveDashboardLayout(saved, { loadManagementSites: true }))?.hidden).toBe(true);
    const shown = { version: 1, charts: [{ id: 'chart.loadManagement', hidden: false }] };
    expect(lm(resolveDashboardLayout(shown, {}))?.hidden).toBe(false);
  });
});

describe('dashboard finance panels', () => {
  const FINANCE = [
    'chart.financeRevenue',
    'chart.financeOutstandingByAge',
    'chart.financeOverdueInvoices',
    'chart.financePaymentsToAssign',
  ];

  it('ends the default layout with the four finance panels, half width and shown, before the worker charts', () => {
    const def = defaultDashboardLayout();
    // The four worker charts, hidden, follow them (their own describe).
    expect(def.charts.slice(-8, -4)).toEqual(FINANCE.map((id) => ({ id, hidden: false })));
    for (const id of FINANCE) {
      expect(DASHBOARD_WIDGETS.find((w) => w.id === id)?.span).toBe('half');
    }
  });

  it('adds the finance panels shown to a layout saved before them, after the user order', () => {
    const saved = {
      version: 1,
      charts: [
        { id: 'chart.peakUsage', hidden: false },
        { id: 'chart.energy', hidden: true },
      ],
    };
    const resolved = resolveDashboardLayout(saved);
    expect(resolved.charts.slice(0, 2)).toEqual(saved.charts);
    expect(resolved.charts.slice(-8, -4)).toEqual(FINANCE.map((id) => ({ id, hidden: false })));
  });
});

describe('dashboard Local Controller charts', () => {
  const LC = [
    'chart.localControllerStatus',
    'chart.localControllerHeldMessages',
    'chart.localControllerBudget',
  ];
  const ids = (layout: { charts: Array<{ id: string }> }): string[] =>
    layout.charts.map((c) => c.id);

  it('leaves the Local Controller charts out of the default layout while the switch is off', () => {
    expect(DASHBOARD_WIDGETS.filter((w) => w.localController === true).map((w) => w.id)).toEqual(
      LC,
    );
    for (const layout of [
      defaultDashboardLayout(),
      defaultDashboardLayout({ localControllersEnabled: false }),
    ]) {
      for (const id of LC) expect(ids(layout)).not.toContain(id);
    }
  });

  it('puts the Local Controller charts, hidden, before the worker charts while the switch is on', () => {
    const on = defaultDashboardLayout({ localControllersEnabled: true });
    expect(on.charts.slice(-7, -4)).toEqual(LC.map((id) => ({ id, hidden: true })));
    expect(DASHBOARD_WIDGETS.find((w) => w.id === 'chart.localControllerBudget')?.span).toBe(
      'full',
    );
    expect(isDefaultDashboardLayout(on, { localControllersEnabled: true })).toBe(true);
    expect(isDefaultDashboardLayout(on)).toBe(false);
  });

  it('adds them hidden at the end of a layout saved before them, after the user order', () => {
    const saved = {
      version: 1,
      charts: [
        { id: 'chart.peakUsage', hidden: false },
        { id: 'chart.energy', hidden: true },
      ],
    };
    const resolved = resolveDashboardLayout(saved, { localControllersEnabled: true });
    expect(resolved.charts.slice(0, 2)).toEqual(saved.charts);
    expect(resolved.charts.slice(-7, -4)).toEqual(LC.map((id) => ({ id, hidden: true })));
  });

  it('skips the saved Local Controller items while the switch is off, without refusing them', () => {
    const saved = {
      version: 1,
      charts: [
        { id: 'chart.localControllerBudget', hidden: false },
        { id: 'chart.energy', hidden: false },
      ],
    };
    expect(dashboardLayoutProblem(saved)).toBeNull();
    const off = resolveDashboardLayout(saved, { localControllersEnabled: false });
    for (const id of LC) expect(ids(off)).not.toContain(id);
    expect(off.charts[0]).toEqual({ id: 'chart.energy', hidden: false });
    // On again: the saved place and visibility come back.
    expect(resolveDashboardLayout(saved, { localControllersEnabled: true }).charts[0]).toEqual({
      id: 'chart.localControllerBudget',
      hidden: false,
    });
  });
});

describe('dashboard SIM charts', () => {
  const SIM = ['chart.simStates', 'chart.simDataLimit', 'chart.simDataUsage', 'chart.simAlerts'];
  const ids = (layout: { charts: Array<{ id: string }> }): string[] =>
    layout.charts.map((c) => c.id);

  it('leaves the SIM charts out of the default layout while no SIM provider is on', () => {
    expect(DASHBOARD_WIDGETS.filter((w) => w.sim === true).map((w) => w.id)).toEqual(SIM);
    for (const layout of [
      defaultDashboardLayout(),
      defaultDashboardLayout({ simProvidersEnabled: false }),
      defaultDashboardLayout({ localControllersEnabled: true }),
    ]) {
      for (const id of SIM) expect(ids(layout)).not.toContain(id);
    }
  });

  it('puts the SIM charts, hidden, before the worker charts while a SIM provider is on', () => {
    const on = defaultDashboardLayout({ simProvidersEnabled: true });
    // The four worker charts close the registry, right after the SIM charts.
    expect(on.charts.slice(-8, -4)).toEqual(SIM.map((id) => ({ id, hidden: true })));
    for (const id of SIM) {
      expect(DASHBOARD_WIDGETS.find((w) => w.id === id)?.defaultHidden).toBe(true);
    }
    expect(isDefaultDashboardLayout(on, { simProvidersEnabled: true })).toBe(true);
    expect(isDefaultDashboardLayout(on)).toBe(false);
  });

  it('adds them hidden at the end of a layout saved before them, after the user order', () => {
    const saved = {
      version: 1,
      charts: [
        { id: 'chart.peakUsage', hidden: false },
        { id: 'chart.energy', hidden: true },
      ],
    };
    const resolved = resolveDashboardLayout(saved, { simProvidersEnabled: true });
    expect(resolved.charts.slice(0, 2)).toEqual(saved.charts);
    expect(resolved.charts.slice(-8, -4)).toEqual(SIM.map((id) => ({ id, hidden: true })));
  });

  it('skips the saved SIM items while no SIM provider is on, without refusing them', () => {
    const saved = {
      version: 1,
      charts: [
        { id: 'chart.simDataLimit', hidden: false },
        { id: 'chart.energy', hidden: false },
      ],
    };
    expect(dashboardLayoutProblem(saved)).toBeNull();
    const off = resolveDashboardLayout(saved, { simProvidersEnabled: false });
    for (const id of SIM) expect(ids(off)).not.toContain(id);
    expect(off.charts[0]).toEqual({ id: 'chart.energy', hidden: false });
    expect(resolveDashboardLayout(saved, { simProvidersEnabled: true }).charts[0]).toEqual({
      id: 'chart.simDataLimit',
      hidden: false,
    });
  });
});

describe('dashboard worker charts', () => {
  const WORKER = [
    'chart.workerJobsByQueue',
    'chart.workerJobThroughput',
    'chart.workerJobDuration',
    'chart.cronJobs',
  ];

  it('closes every default layout with the worker charts, hidden, whatever the audience', () => {
    expect(DASHBOARD_WIDGETS.slice(-4).map((w) => w.id)).toEqual(WORKER);
    for (const audience of [
      {},
      { fleetUser: true },
      { simProvidersEnabled: true, localControllersEnabled: true },
      { fleetsEnabled: false },
    ]) {
      expect(defaultDashboardLayout(audience).charts.slice(-4)).toEqual(
        WORKER.map((id) => ({ id, hidden: true })),
      );
    }
    expect(DASHBOARD_WIDGETS.find((w) => w.id === 'chart.cronJobs')?.span).toBe('full');
  });

  it('adds them hidden at the end of a layout saved before them and keeps a shown one', () => {
    const saved = {
      version: 1,
      charts: [
        { id: 'chart.cronJobs', hidden: false },
        { id: 'chart.energy', hidden: true },
      ],
    };
    expect(dashboardLayoutProblem(saved)).toBeNull();
    const resolved = resolveDashboardLayout(saved);
    expect(resolved.charts[0]).toEqual({ id: 'chart.cronJobs', hidden: false });
    expect(resolved.charts.slice(-3)).toEqual(
      WORKER.slice(0, 3).map((id) => ({ id, hidden: true })),
    );
    const before = resolveDashboardLayout({
      version: 1,
      charts: [{ id: 'chart.energy', hidden: false }],
    });
    expect(before.charts.slice(-4)).toEqual(WORKER.map((id) => ({ id, hidden: true })));
  });
});

describe('dashboard layout visibility (owner report 2026-12-12)', () => {
  /** The ids a layout shows, in order. */
  const shown = (layout: { charts: Array<{ id: string; hidden: boolean }> }): string[] =>
    layout.charts.filter((c) => !c.hidden).map((c) => c.id);

  it('keeps a chart hidden by default hidden in a layout saved before it existed', () => {
    // Saved before the security events card, the four new charts and the fleet items.
    const saved = {
      version: 1,
      charts: [
        { id: 'chart.stationStatus', hidden: false },
        { id: 'chart.energy', hidden: false },
      ],
    };
    const ids = shown(resolveDashboardLayout(saved, { loadManagementSites: false }));
    for (const id of [
      'chart.securityEvents',
      'chart.locationsByCity',
      'chart.evsesByConnectorType',
      'chart.plugAndCharge',
      'chart.freeVend',
      'chart.loadManagement',
      'chart.fleetEnergy',
      'chart.fleetChargingSessions',
    ]) {
      expect(ids).not.toContain(id);
    }
  });

  it('never shows a default-hidden chart in the default layout', () => {
    const ids = shown(defaultDashboardLayout());
    for (const w of DASHBOARD_WIDGETS.filter((x) => x.defaultHidden)) {
      expect(ids).not.toContain(w.id);
    }
  });

  it('keeps a chart the user hid hidden, wherever it stands', () => {
    const saved = {
      version: 1,
      charts: [
        { id: 'chart.financeRevenue', hidden: true },
        { id: 'chart.energy', hidden: true },
      ],
    };
    const ids = shown(resolveDashboardLayout(saved));
    expect(ids).not.toContain('chart.financeRevenue');
    expect(ids).not.toContain('chart.energy');
  });
});
