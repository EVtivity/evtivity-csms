// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Renders the main pages and every station and site tab as each limited role
// (the role's permission set as the code defines it) and fails when a write
// control the role cannot use is on screen (no
// create, edit, delete, command, assign or upload control without the write
// permission its API route checks).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
    }),
  });
});

/** Replies a test sets for one path (the write access audit cases below). */
const replyOverrides = vi.hoisted(() => new Map<string, unknown>());

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock('@/components/ui/apex-chart', () => ({ ApexChart: () => null }));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));
// WebGL and the map need a browser; their write controls are covered by their own tests.
vi.mock('@/components/layout/SiteLayout', () => ({ SiteLayout: () => null }));

const STATION = {
  id: 'st1',
  stationId: 'CS-1',
  siteId: 's1',
  siteName: 'Depot',
  siteTimezone: 'UTC',
  availability: 'available',
  status: 'available',
  statusReason: null,
  reportedStatus: 'available',
  disabledReason: null,
  firmwareState: null,
  isOnline: true,
  isSimulator: true,
  siteFreeVendEnabled: false,
  onboardingStatus: 'accepted',
  ocppProtocol: 'ocpp2.1',
  securityProfile: 1,
  pendingSecurityProfile: null,
  hasPassword: true,
  reservationsEnabled: false,
  portalListed: true,
  usesUnits: false,
  iccid: null,
  imsi: null,
  vendorName: 'Vendor',
  model: 'Model',
  serialNumber: 'SN-1',
  firmwareVersion: '1.0',
  simulatorConflictAt: null,
  lastHeartbeat: '2026-01-01T00:00:00Z',
  latitude: null,
  longitude: null,
  siteHoursOfOperation: null,
  dataPlan: null,
  effectiveDataPlan: 'wifi_or_wired',
  dataPlanSource: 'default',
  chargingKind: 'ac',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const SITE = {
  id: 's1',
  name: 'Depot',
  address: null,
  city: null,
  state: null,
  postalCode: null,
  country: null,
  latitude: null,
  longitude: null,
  timezone: 'UTC',
  contactName: null,
  contactEmail: null,
  contactPhone: null,
  contactIsPublic: false,
  hoursOfOperation: null,
  reservationsEnabled: false,
  freeVendEnabled: false,
  freeVendTemplateId21: null,
  freeVendTemplateId16: null,
  carbonRegionCode: null,
  stationMessageLanguage: null,
  aiInsightsEnabled: true,
  aiMonthlyTokenBudget: null,
  hasStations: false,
  stationCount: 0,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const FEATURES = {
  reservationEnabled: true,
  aiInsightsEnabled: true,
  simEnabled: true,
  simStationSignalEnabled: true,
  guestChargingEnabled: true,
  fleetEnabled: true,
  fleetChargingEnabled: true,
};

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  const answer = (url: string): unknown => {
    const path = url.split('?')[0] ?? '';
    if (replyOverrides.has(path)) return replyOverrides.get(path);
    if (path === '/v1/stations/st1') return STATION;
    if (path === '/v1/sites/s1') return SITE;
    if (path === '/v1/portal/features') return FEATURES;
    if (path === '/v1/sites/filter-options') return { locations: [] };
    if (path === '/v1/tokens/filter-options') return { tokenTypes: [] };
    if (path === '/v1/sites/s1/maintenance/status') return { current: null, upcoming: [] };
    if (path === '/v1/stations/st1/certificate-install') {
      return {
        device: {
          id: 'st1',
          name: 'CS-1',
          status: 'valid',
          validTo: null,
          renewedAt: null,
          nextRenewal: { kind: 'none', at: null },
        },
        activeCertificates: 1,
        run: null,
      };
    }
    if (path === '/v1/certificates/readiness') return { ready: false, checks: [] };
    if (path === '/v1/ai/alerts') return { providers: [], companyBudget: null };
    if (path === '/v1/settings/payments') {
      return {
        provider: 'none',
        preAuthAmountCents: 0,
        platformFeePercent: 0,
        simulated: { resultMode: 'sync', asyncDelaySeconds: 0, randomFailureRate: 0 },
        providers: [],
      };
    }
    // An empty list in both reply shapes: a page ({ data, total }) and a bare array.
    return Object.assign([], { data: [], total: 0 });
  };
  return {
    ...actual,
    api: {
      get: (url: string) => Promise.resolve(answer(url)),
      post: () => Promise.resolve({}),
      put: () => Promise.resolve({}),
      patch: () => Promise.resolve({}),
      delete: () => Promise.resolve({}),
    },
  };
});

import {
  FINANCE_DEFAULTS,
  FLEET_MANAGER_DEFAULTS,
  permissionCatalog,
} from '@evtivity/lib/permissions';
import { FINANCE_ROLE_NAME, FLEET_MANAGER_ROLE_NAME } from '@evtivity/lib/user-access-scope';
import { useAuth } from '@/lib/auth';
import { canOpenPath, type ViewerAccess } from '@/navigation/route-access';
import { StationDetail } from '../StationDetail';
import { SiteDetail } from '../SiteDetail';
import { Stations } from '../Stations';
import { Sites } from '../Sites';
import { Drivers } from '../Drivers';
import { Tokens } from '../Tokens';
import { Fleets } from '../Fleets';
import { Pricing } from '../Pricing';
import { UsersPage } from '../Users';
import { Settings } from '../Settings';
import { Reports } from '../Reports';
import { Sessions } from '../Sessions';
import { Reservations } from '../Reservations';
import { Invoices } from '../Invoices';
import { Payments } from '../Payments';
import { Sims } from '../Sims';
import { PaymentTerminals } from '../PaymentTerminals';
import { SupportCases } from '../SupportCases';
import { AiInsights } from '../AiInsights';
import { Certificates } from '../Certificates';
import { NotificationRules } from '../NotificationRules';
import { SmartChargingTemplates } from '../SmartChargingTemplates';
import { PricingHolidays } from '../PricingHolidays';
import { InvoiceTemplates } from '../InvoiceTemplates';
import { UserDetail } from '../UserDetail';

// Metrics, sessions and history tabs read only.
const STATION_TABS = [
  'info',
  'images',
  'connectors',
  'commands',
  'simulate',
  'security',
  'connectivity',
  'certificates',
  'messages',
  'meter-values',
  'events',
  'configurations',
  'data-plan',
  'firmware-history',
  'smart-charging',
  'charging-needs',
  'qr',
  'pricing',
  'local-auth',
  'reservations',
];
const SITE_TABS = [
  'details',
  'stations',
  'load-management',
  'qr-codes',
  'pricing',
  'electricity-rates',
  'reservations',
  'ai',
  'free-vend',
  'autocharge',
  'data-plan',
  'carbon-region',
  'maintenance',
];
const SETTINGS_TABS = [
  'company',
  'marketing',
  'content',
  'notification',
  'sustainability',
  'payment',
  'integrations',
  'security',
  'apiKeys',
  'firmware',
  'configuration',
  'smart-charging',
  'ai',
  'dataRetention',
  'system',
  'conformance',
];
const REPORT_TABS = ['generate', 'schedules', 'sustainability', 'nevi', 'generated'];

interface Page {
  path: string;
  route: string;
  element: React.JSX.Element;
}

const PAGES: Page[] = [
  ...STATION_TABS.map((tab) => ({
    path: `/stations/st1?tab=${tab}`,
    route: '/stations/:id',
    element: <StationDetail />,
  })),
  ...SITE_TABS.map((tab) => ({
    path: `/sites/s1?tab=${tab}`,
    route: '/sites/:id',
    element: <SiteDetail />,
  })),
  { path: '/stations', route: '/stations', element: <Stations /> },
  { path: '/sites', route: '/sites', element: <Sites /> },
  { path: '/drivers', route: '/drivers', element: <Drivers /> },
  { path: '/tokens', route: '/tokens', element: <Tokens /> },
  { path: '/fleets', route: '/fleets', element: <Fleets /> },
  { path: '/pricing', route: '/pricing', element: <Pricing /> },
  { path: '/users', route: '/users', element: <UsersPage /> },
  ...SETTINGS_TABS.map((tab) => ({
    path: `/settings?tab=${tab}`,
    route: '/settings',
    element: <Settings />,
  })),
  ...REPORT_TABS.map((tab) => ({
    path: `/reports?tab=${tab}`,
    route: '/reports',
    element: <Reports />,
  })),
  { path: '/sessions', route: '/sessions', element: <Sessions /> },
  { path: '/reservations', route: '/reservations', element: <Reservations /> },
  { path: '/invoices', route: '/invoices', element: <Invoices /> },
  { path: '/payments', route: '/payments', element: <Payments /> },
  { path: '/sims', route: '/sims', element: <Sims /> },
  { path: '/payment-terminals', route: '/payment-terminals', element: <PaymentTerminals /> },
  { path: '/support-cases', route: '/support-cases', element: <SupportCases /> },
  { path: '/ai/insights', route: '/ai/insights', element: <AiInsights /> },
  { path: '/certificates', route: '/certificates', element: <Certificates /> },
  { path: '/notifications', route: '/notifications', element: <NotificationRules /> },
  { path: '/smart-charging', route: '/smart-charging', element: <SmartChargingTemplates /> },
  { path: '/pricing/holidays', route: '/pricing/holidays', element: <PricingHolidays /> },
  {
    path: '/settings/invoice-templates',
    route: '/settings/invoice-templates',
    element: <InvoiceTemplates />,
  },
];

/**
 * A button name that says it writes: an i18n key (the test renders keys) whose
 * last segment starts with a create, edit, delete, save, send, assign, upload
 * or command verb (`common.edit`, `stations.addEvse`, `settings.createApiKey`).
 */
const WRITE_VERB =
  /^(add|create|new|edit|save|delete|remove|clear|import|upload|push|send|assign|attach|pair|detach|retire|restore|enable|disable|approve|reject|block|unblock|rename|duplicate|install|rotate|change|reset|start|stop|plug|unplug|reboot|recalculate|refresh|set|generate|mark|void|confirm|verify|record|refund|run|apply|publish|resolve|reopen|dismiss|accept|link|unlink|invite|revoke|replace|update|move|archive|activate|deactivate|test|sync|request|trigger)(?![a-z])/;

/** Key segments that start with such a verb but only read or change the view. */
const READ_ONLY_SEGMENTS = new Set([
  'clear',
  'clearFilters',
  'clearDates',
  'clearSearch',
  'resetZoom',
  'resetView',
  'startDate',
  'startTime',
  'startedAt',
]);

function writesByName(name: string): boolean {
  return name.split(/\s+/).some((token) => {
    const segment = token.split('.').pop() ?? '';
    return WRITE_VERB.test(segment) && !READ_ONLY_SEGMENTS.has(segment);
  });
}

/**
 * The enabled write controls on screen: buttons named by a write verb, and
 * every enabled switch (a switch saves when flipped).
 */
function writeControls(): string[] {
  const names: string[] = [];
  for (const el of document.querySelectorAll('button, [role="switch"]')) {
    if (el.getAttribute('role') === 'tab') continue;
    if ((el as HTMLButtonElement).disabled) continue;
    const name = (el.getAttribute('aria-label') ?? el.textContent).trim();
    if (el.getAttribute('role') === 'switch') {
      names.push(`switch ${el.id !== '' ? el.id : name}`);
    } else if (writesByName(name)) {
      names.push(name);
    }
  }
  return names;
}

/**
 * Actions whose API route a reader may call, so a read-only role keeps them,
 * as `<page path>: <control>`, with the route check that allows them.
 */
const READER_ACTIONS: Record<string, string> = {
  // POST /v1/stations/:id/sim/refresh: authorizeStationWrite('stations:read'), a reader
  // within a role ceiling that reaches station writes (not the Finance Manager or a fleet user).
  'stations.sim.refresh': 'stations:read within the station write ceiling',
};

interface Role {
  name: string;
  /** The role name the auth store holds: the Finance Manager's decides its role ceiling. */
  roleName: string;
  viewer: ViewerAccess;
  /** The fewest pages the role opens, so a broken route check cannot pass the test empty. */
  minPages: number;
  /** Whether the role may use the reader actions (its ceiling reaches station writes). */
  readerActions: boolean;
  /** The write controls the role holds the permission for, with that permission. */
  mayUse: Record<string, string>;
}

const ROLES: Role[] = [
  {
    name: 'Finance Manager',
    roleName: FINANCE_ROLE_NAME,
    viewer: {
      permissions: [...FINANCE_DEFAULTS],
      hasAllSiteAccess: true,
      isFleetUser: false,
      fleetIds: [],
    },
    minPages: 5,
    readerActions: false,
    mayUse: {
      'reports.createSchedule': 'reports:write',
      'finance.payments.recordPayment': 'payments:write',
    },
  },
  {
    name: 'viewer',
    roleName: 'viewer',
    viewer: {
      permissions: permissionCatalog.defaultsFor('viewer'),
      hasAllSiteAccess: true,
      isFleetUser: false,
      fleetIds: [],
    },
    minPages: 40,
    readerActions: true,
    mayUse: {},
  },
  {
    name: 'custom read-only',
    roleName: 'Auditors',
    viewer: {
      permissions: permissionCatalog.all().filter((p) => p.endsWith(':read')),
      hasAllSiteAccess: true,
      isFleetUser: false,
      fleetIds: [],
    },
    minPages: 60,
    readerActions: true,
    mayUse: {},
  },
  {
    name: 'fleet user',
    roleName: FLEET_MANAGER_ROLE_NAME,
    viewer: {
      permissions: [...FLEET_MANAGER_DEFAULTS],
      hasAllSiteAccess: false,
      isFleetUser: true,
      fleetIds: ['flt_1'],
    },
    minPages: 1,
    readerActions: false,
    // Settings shows a fleet user its one tab, API keys, whatever tab the link names.
    mayUse: { 'settings.createApiKey': 'settings.apiKeys:write' },
  },
];

function signIn(viewer: ViewerAccess, roleName: string): void {
  useAuth.setState({
    role: roleName,
    permissions: [...viewer.permissions],
    hasAllSiteAccess: viewer.hasAllSiteAccess,
    accessScope: viewer.isFleetUser ? 'fleets' : 'sites',
    fleetIds: [...viewer.fleetIds],
  });
}

async function renderPage(page: Page): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[page.path]}>
        <Routes>
          <Route path={page.route} element={page.element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(client.isFetching()).toBe(0);
  });
  await waitFor(() => {
    expect(document.querySelector('[role="status"][aria-label="common.loading"]')).toBeNull();
  });
  // A page that crashed renders nothing and would hide its controls.
  expect(document.querySelector('h1')).not.toBeNull();
}

function pageAt(path: string): Page {
  const page = PAGES.find((p) => p.path === path);
  if (page == null) throw new Error(`No page ${path}`);
  return page;
}

/** Pages whose every write is company-wide: the API checks `requireAllSiteAccess`. */
const COMPANY_WIDE_PAGES = ['/pricing', '/pricing/holidays', '/settings/invoice-templates'];

/**
 * The write controls an admin sees on each page with the fixtures above, so
 * the checks hide nothing an admin can use.
 */
const ADMIN_CONTROLS: Record<string, string[]> = {
  '/stations/st1?tab=info': ['common.edit', 'stations.blockStation', 'stations.disableStation'],
  '/stations/st1?tab=images': ['stations.disableStation', 'stations.uploadImages'],
  '/stations/st1?tab=connectors': ['stations.addEvse', 'stations.disableStation'],
  '/stations/st1?tab=commands': [
    'commands.changeAvailability',
    'commands.clearCache',
    'commands.reset',
    'commands.setVariables',
    'commands.startSession',
    'commands.stopSession',
    'commands.triggerMessage',
    'commands.updateFirmware',
    'stations.disableStation',
  ],
  '/stations/st1?tab=simulate': [
    'simulate.clearFault',
    'simulate.plugIn',
    'simulate.sendSecurityEvent',
    'simulate.startCharging',
    'simulate.stopCharging',
    'simulate.unplug',
    'stations.disableStation',
  ],
  '/stations/st1?tab=security': [
    'stations.changePassword',
    'stations.disableStation',
    'stations.rotateCredentials',
  ],
  '/stations/st1?tab=connectivity': ['stations.disableStation', 'stations.sim.refresh'],
  '/stations/st1?tab=certificates': [
    'chargerCertificates.installCertificate',
    'chargerCertificates.installRoot',
    'chargerCertificates.revokeCertificate',
    'stations.disableStation',
    'stations.refreshConfigurations',
  ],
  '/stations/st1?tab=messages': [
    'stations.disableStation',
    'stations.refreshMessages',
    'stations.sendMessage',
  ],
  '/stations/st1?tab=meter-values': ['stations.disableStation'],
  '/stations/st1?tab=events': ['stations.disableStation'],
  '/stations/st1?tab=configurations': [
    'stations.disableStation',
    'stations.pushConfiguration',
    'stations.refreshConfigurations',
  ],
  '/stations/st1?tab=data-plan': ['stations.disableStation'],
  '/stations/st1?tab=firmware-history': ['stations.disableStation'],
  '/stations/st1?tab=smart-charging': [
    'stations.clearAllProfiles',
    'stations.disableStation',
    'stations.pushChargingProfile',
    'stations.refreshProfiles',
  ],
  '/stations/st1?tab=charging-needs': [
    'stationChargingNeeds.addMonitor',
    'stations.disableStation',
  ],
  '/stations/st1?tab=qr': ['stations.disableStation', 'switch station-portal-listing'],
  '/stations/st1?tab=pricing': [
    'pricing.removeGroup',
    'stations.changePricingGroup',
    'stations.disableStation',
  ],
  '/stations/st1?tab=local-auth': [
    'stations.addTokens',
    'stations.disableStation',
    'stations.pushToStation',
  ],
  '/stations/st1?tab=reservations': [
    'stations.disableStation',
    'switch stations-reservations-enabled',
  ],
  '/sites/s1?tab=details': ['common.delete', 'common.edit'],
  '/sites/s1?tab=stations': ['stations.addStation'],
  '/sites/s1?tab=load-management': [
    'common.save',
    'loadManagement.addPanel',
    'loadManagement.addTransformer',
  ],
  '/sites/s1?tab=pricing': ['pricing.removeGroup', 'sites.changePricingGroup'],
  '/sites/s1?tab=electricity-rates': ['sites.addElectricityRate'],
  '/sites/s1?tab=reservations': ['switch sites-reservations-enabled'],
  '/sites/s1?tab=free-vend': ['switch sites-free-vend'],
  '/stations': ['stations.addStation'],
  '/sites': ['sites.addSite', 'sites.importCsv'],
  '/drivers': ['drivers.addDriver'],
  '/tokens': ['tokens.addToken', 'tokens.importCsv'],
  '/fleets': ['fleets.createFleet'],
  '/pricing': ['pricing.createPricingGroup'],
  '/users': ['users.addUser'],
  '/settings?tab=company': [
    'common.save',
    'settings.uploadFavicon',
    'settings.uploadLogo',
    'settings.uploadOgImage',
    'settings.uploadSvg',
  ],
  '/settings?tab=marketing': ['common.save'],
  '/settings?tab=content': ['legalDocuments.documents.add'],
  '/settings?tab=notification': ['common.save'],
  '/settings?tab=sustainability': ['common.save'],
  '/settings?tab=integrations': ['common.save', 'switch ocpp-approval-required'],
  '/settings?tab=security': ['common.save', 'switch'],
  '/settings?tab=apiKeys': ['settings.createApiKey'],
  '/settings?tab=firmware': ['common.create'],
  '/settings?tab=configuration': ['common.create'],
  '/settings?tab=smart-charging': ['smartCharging.createTemplate', 'switch'],
  '/settings?tab=ai': ['common.save'],
  '/settings?tab=system': ['switch'],
  '/settings?tab=conformance': ['conformance.runTests'],
  '/reports?tab=schedules': ['reports.createSchedule'],
  '/reservations': ['reservations.create'],
  '/payments': ['finance.payments.recordPayment'],
  '/sims': ['sites.importCsv'],
  '/support-cases': ['supportCases.createCase'],
  '/smart-charging': ['smartCharging.createTemplate'],
  '/pricing/holidays': ['pricing.addHoliday'],
  '/settings/invoice-templates': ['invoiceTemplates.newTemplate'],
};

afterEach(() => {
  cleanup();
  replyOverrides.clear();
});

describe('no write control a role cannot use', () => {
  for (const role of ROLES) {
    // These roles hold no write permission any of these pages checks.
    it(`${role.name}: no write control on the station, site and main pages`, async () => {
      signIn(role.viewer, role.roleName);
      const found: string[] = [];
      let rendered = 0;
      for (const page of PAGES) {
        if (!canOpenPath(page.path, role.viewer)) continue;
        rendered += 1;
        try {
          await renderPage(page);
        } catch (err: unknown) {
          throw new Error(`${page.path} did not render`, { cause: err });
        }
        found.push(
          ...writeControls()
            .filter((name) => !role.readerActions || READER_ACTIONS[name] == null)
            .filter((name) => role.mayUse[name] == null)
            .map((name) => `${page.path}: ${name}`),
        );
        cleanup();
      }
      expect(found).toEqual([]);
      expect(rendered).toBeGreaterThanOrEqual(role.minPages);
    }, 240_000);
  }

  it('site-restricted operator: station and site writes, no company-wide write', async () => {
    const viewer: ViewerAccess = {
      permissions: permissionCatalog.defaultsFor('operator'),
      hasAllSiteAccess: false,
      isFleetUser: false,
      fleetIds: [],
    };
    signIn(viewer, 'operator');
    await renderPage(pageAt('/stations/st1?tab=info'));
    expect(writeControls()).toEqual(
      expect.arrayContaining(['common.edit', 'stations.blockStation']),
    );
    cleanup();
    await renderPage(pageAt('/stations/st1?tab=connectors'));
    expect(writeControls()).toContain('stations.addEvse');
    cleanup();
    const found: string[] = [];
    let rendered = 0;
    for (const path of COMPANY_WIDE_PAGES) {
      if (!canOpenPath(path, viewer)) continue;
      rendered += 1;
      await renderPage(pageAt(path));
      found.push(...writeControls().map((name) => `${path}: ${name}`));
      cleanup();
    }
    expect(found).toEqual([]);
    expect(rendered).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it('admin: every write control is on screen', async () => {
    signIn(
      {
        permissions: permissionCatalog.defaultsFor('admin'),
        hasAllSiteAccess: true,
        isFleetUser: false,
        fleetIds: [],
      },
      'admin',
    );
    const missing: string[] = [];
    for (const [path, expected] of Object.entries(ADMIN_CONTROLS)) {
      await renderPage(pageAt(path));
      // An unnamed switch (a React id) counts as `switch`.
      const shown = new Set(
        writeControls().map((n) => (n.startsWith('switch _r_') ? 'switch' : n)),
      );
      missing.push(...expected.filter((c) => !shown.has(c)).map((c) => `${path}: ${c}`));
      cleanup();
    }
    expect(missing).toEqual([]);
  }, 240_000);

  describe('gates of the write access audit (2026-12-14)', () => {
    const page = (data: unknown[]): unknown =>
      Object.assign([...data], { data, total: data.length });

    it('shows Resend Invite only with users:write', async () => {
      replyOverrides.set(
        '/v1/users',
        page([
          {
            id: 'usr_1',
            email: 'new@example.com',
            firstName: 'New',
            lastName: 'User',
            roleId: 'rol_1',
            isActive: true,
            mustResetPassword: true,
            lastLoginAt: null,
            createdAt: '2026-01-01T00:00:00Z',
            permissions: [],
          },
        ]),
      );
      const reader: ViewerAccess = {
        permissions: ['users:read'],
        hasAllSiteAccess: true,
        isFleetUser: false,
        fleetIds: [],
      };
      signIn(reader, 'Auditors');
      await renderPage(pageAt('/users'));
      await waitFor(() => {
        expect(document.body.textContent).toContain('new@example.com');
      });
      expect(document.body.textContent).not.toContain('users.resendInvite');
      cleanup();
      signIn({ ...reader, permissions: ['users:read', 'users:write'] }, 'admin');
      await renderPage(pageAt('/users'));
      await waitFor(() => {
        expect(document.body.textContent).toContain('users.resendInvite');
      });
    });

    it('shows a users:read viewer the SSO link state with no change and no password reset', async () => {
      replyOverrides.set('/v1/security/public', { ssoEnabled: true });
      replyOverrides.set('/v1/users/usr_2', {
        id: 'usr_2',
        email: 'other@example.com',
        firstName: 'Other',
        lastName: 'User',
        roleId: 'rol_1',
        isActive: true,
        permissions: [],
        ssoLinked: false,
        ssoLinkAllowed: true,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      });
      const userPage: Page = {
        path: '/users/usr_2?tab=security',
        route: '/users/:id',
        element: <UserDetail />,
      };
      const reader: ViewerAccess = {
        permissions: ['users:read'],
        hasAllSiteAccess: true,
        isFleetUser: false,
        fleetIds: [],
      };
      signIn(reader, 'Auditors');
      await renderPage(userPage);
      await waitFor(() => {
        expect(document.body.textContent).toContain('users.ssoLinkPending');
      });
      expect(document.body.textContent).not.toContain('users.ssoLinkWithdraw');
      expect(document.body.textContent).not.toContain('users.resetPassword');
      cleanup();
      signIn({ ...reader, permissions: ['users:read', 'users:write'] }, 'admin');
      await renderPage(userPage);
      await waitFor(() => {
        expect(document.body.textContent).toContain('users.ssoLinkWithdraw');
      });
    });

    it('keeps the free vend switch off for a site user at a site with a platform fee', async () => {
      replyOverrides.set('/v1/sites/s1', { ...SITE, platformFeePercent: 5 });
      const operator: ViewerAccess = {
        permissions: permissionCatalog.defaultsFor('operator'),
        hasAllSiteAccess: false,
        isFleetUser: false,
        fleetIds: [],
      };
      signIn(operator, 'operator');
      await renderPage(pageAt('/sites/s1?tab=free-vend'));
      expect(writeControls()).not.toContain('switch sites-free-vend');
      expect(document.body.textContent).toContain('sites.freeVendPlatformFeeAllSites');
      cleanup();
      signIn({ ...operator, hasAllSiteAccess: true }, 'operator');
      await renderPage(pageAt('/sites/s1?tab=free-vend'));
      expect(writeControls()).toContain('switch sites-free-vend');
    });

    it('offers a site user no delete of a template for every site', async () => {
      const template = {
        id: 'ctm_1',
        name: 'Company Template',
        description: null,
        variables: [],
        matchingStationsCount: 0,
        createdAt: '2026-01-01T00:00:00Z',
        stationId: null,
        targetFilter: null,
      };
      replyOverrides.set('/v1/config-templates', page([template]));
      const operator: ViewerAccess = {
        permissions: [...permissionCatalog.defaultsFor('operator'), 'settings.stationConfig:write'],
        hasAllSiteAccess: false,
        isFleetUser: false,
        fleetIds: [],
      };
      signIn(operator, 'operator');
      await renderPage(pageAt('/settings?tab=configuration'));
      await waitFor(() => {
        expect(document.body.textContent).toContain('Company Template');
      });
      expect(writeControls()).not.toContain('common.delete');
      cleanup();
      replyOverrides.set(
        '/v1/config-templates',
        page([{ ...template, targetFilter: { siteId: 's1' } }]),
      );
      signIn(operator, 'operator');
      await renderPage(pageAt('/settings?tab=configuration'));
      await waitFor(() => {
        expect(writeControls()).toContain('common.delete');
      });
    });
  });
});
