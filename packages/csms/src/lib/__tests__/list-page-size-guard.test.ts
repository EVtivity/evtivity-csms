// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

/**
 * Every paged list in the CSMS and the driver portal takes its rows per page
 * from Settings > System > List Page Size through the shared paging hooks
 * (`useListPage`, `usePaginatedQuery`, `useClientPage`; owner 2026-12-15,
 * `frontend/ui.md`). This scans every source file of both apps for a page
 * size or `limit` written as a number, a page count divided by a fixed size,
 * and a `Pagination` driven by page state outside the shared hooks. A
 * Dashboard card that draws a `Table` pages it through a shared hook, or is a
 * named preview with a View All link to the full list.
 */

const CSMS_SOURCES = import.meta.glob<string>(['../../**/*.{ts,tsx}', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});
const PORTAL_SOURCES = import.meta.glob<string>(
  ['../../../../portal/src/**/*.{ts,tsx}', '!**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true },
);

const FORBIDDEN: Array<{ name: string; pattern: RegExp }> = [
  // `limit=1` is an existence probe, never a page.
  { name: 'limit in a URL', pattern: /[?&]limit=(?!1\b)\d+/g },
  { name: 'limit param', pattern: /\blimit['"]?\s*[:,]\s*(?:String\(\s*)?['"]?(?!1\b)\d+/g },
  {
    name: 'page size constant',
    pattern:
      /\bconst\s+(?:\w*(?:PAGE_SIZE|PageSize|PER_PAGE|PerPage|_ROWS)\w*|pageSize|limit|\w+Limit|\w+_LIMIT)\s*=\s*\d+/g,
  },
  // A default parameter, such as `pageSize = 20,`.
  { name: 'page size default', pattern: /^\s*(?:pageSize|limit)\s*=\s*\d+(?=\s*[,)])/gm },
  {
    name: 'page count by a fixed size',
    pattern: /Math\.ceil\([^;]*?(?:total|Total|length)[^;]*?\/\s*(?:\d+|[A-Z][A-Z0-9_]+)\s*\)/g,
  },
];

/**
 * Each allowed match, as `file: match`, with the reason. Only what is not a
 * paged list: an existence probe, a preview of a few rows with a link to the
 * full list, an option or search loader, a fixed result set, a poll window.
 */
const ALLOWED: Record<string, string> = {
  '../../pages/RoamingPartnerDetail.tsx: &limit=20':
    'the poll window for the result of a registration, not a list',
  "../session-label.ts: limit: '5":
    'search as you type picker: the first five sessions of the driver of a support case',
  '../../components/layout/designer/use-site-controllers.ts: ?limit=100':
    'option loader: the local controllers of one site for the layout designer (a site has a few)',
  '../../components/local-controllers/StationLocalController.tsx: ?limit=100':
    'option loader: the local controllers of one site (a site has a few)',
  '../../components/SiteMaintenanceTab.tsx: &limit=100':
    "the station picker of a maintenance event loads the site's stations as options",
  '../../components/StationChargingProfilesTab.tsx: ?limit=100':
    'the profile template picker loads its options',
  '../../components/StationConfigurationsTab.tsx: ?limit=100':
    'the configuration template picker loads its options',
  '../../components/ai/insights/ActiveInsightsWidget.tsx: const WIDGET_ROWS = 12':
    'the Dashboard Active Insights preview with View All to the paged Insights page',
  "../../components/ai/insights/insight-api.ts: limit', '10":
    'the default of the unpaged insight reads (previews and the site layout overlay); the Insights list sends its page size',
  '../../components/dashboard/SiteLayoutWidget.tsx: ?limit=100':
    'the site picker of the Site Layout widget loads its options',
  '../../components/dashboard/finance-panels.ts: const FINANCE_TABLE_ROWS = 5':
    'the Dashboard finance previews with a link to the full list',
  '../../components/depot-systems/DepotSystemFields.tsx: const SITES_PAGE_SIZE = 100':
    'the site picker loads every site as options, page by page at the API maximum',
  '../../components/depot-systems/DepotSystemFields.tsx: Math.ceil(first.total / SITES_PAGE_SIZE)':
    'counts the option pages to load, not a list page',
  '../../components/entity-combobox.tsx: const ENTITY_COMBOBOX_LIMIT = 10':
    'the search matches a combobox offers, not a list page',
  '../../components/fleet/FleetDeparturesTab.tsx: &limit=100':
    'the vehicle picker of a departure loads its options',
  '../../components/invoice-template/PreviewSourcePicker.tsx: &limit=10':
    'the search matches of the preview invoice picker',
  '../../components/layout/designer/history.ts: const HISTORY_LIMIT = 50':
    'the undo steps the layout designer keeps, not a list',
  '../../components/layout/layout-terminals.ts: &limit=100':
    'the payment terminals of one site drawn in the site layout, not a list',
  '../../components/layout/live-ocpp-buffer.ts: const LIVE_OCPP_POLL_LIMIT = 200':
    'the poll window of the live OCPP message stream, not a list page',
  '../../components/layout/site-layout-data.ts: limit: 100':
    'the live insights drawn on the site layout, not a list',
  '../../components/payment-terminals/StationPaymentTerminalsCard.tsx: &limit=100':
    'the terminal picker loads the unpaired terminals as options',
  '../../components/pricing/TariffScopeFields.tsx: const SITE_SEARCH_LIMIT = 50':
    'the search matches of the tariff site picker',
  '../../components/settings/PaymentSettings.tsx: ?limit=100':
    'the site picker loads every site as options, page by page at the API maximum',
  '../../components/settings/PaymentSettings.tsx: Math.ceil((first.total - 100) / 100)':
    'counts the option pages to load, not a list page',
  '../../hooks/use-simulate-action.ts: &limit=10':
    'looks up the RFID card the simulator presents by its value',
  '../../../../portal/src/components/StationSearchList.tsx: &limit=10':
    'the nearest chargers to a location, a fixed result set',
  '../../../../portal/src/pages/Home.tsx: ?limit=3':
    'the home page preview of the latest sessions with a link to the Sessions list',
};

/** Files that draw a `Pagination` for page props their parent passes from a shared hook. */
const PAGE_PROP_COMPONENTS: Record<string, string> = {
  '../../components/VehiclesTable.tsx': 'the vehicles list pages its parent passes',
  '../../components/OcppLogTable.tsx': 'the OCPP message log pages OcppMessageLog passes',
  '../../components/load-management/AllocationTimeline.tsx':
    'the allocation sessions AllocationChart passes',
  '../../components/support/MessageThread.tsx': 'the case messages SupportCaseDetail passes',
};

const SHARED_HOOK = /\b(?:useListPage|usePaginatedQuery|useClientPage)\b/;

/** The Dashboard card files: the Dashboard page and its card and chart components. */
const DASHBOARD_CARD_FILE =
  /^\.\.\/\.\.\/(?:pages\/Dashboard\.tsx|components\/(?:dashboard|charts)\/[^/]+\.tsx)$/;

/**
 * Dashboard cards that draw a `Table` without paging: previews of a few rows
 * with a View All link to the paged list. Each still needs its View All link.
 */
const DASHBOARD_PREVIEW_CARDS: Record<string, string> = {
  '../../components/dashboard/FinanceOverdueInvoicesCard.tsx':
    'a preview of the oldest overdue invoices with View All to the paged Invoices list',
  '../../components/dashboard/FinancePaymentsToAssignCard.tsx':
    'a preview of the newest payments to assign with View All to the paged Payments list',
};

/** A link to the full list: the `viewAll` text key or the `viewAllTo` link target. */
const VIEW_ALL_LINK = /\bt\(\s*['"][\w.]*\.viewAll\w*['"]|\bto=\{viewAllTo\}/;

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function matches(source: string): string[] {
  const found: string[] = [];
  for (const { pattern } of FORBIDDEN) {
    for (const match of code(source).matchAll(pattern)) found.push(match[0]);
  }
  return found;
}

function findings(sources: Record<string, string>): string[] {
  const found: string[] = [];
  for (const [file, source] of Object.entries(sources)) {
    if (/\/hooks\/use-(?:list-page|page-size|paginated-query|client-page)\.ts$/.test(file))
      continue;
    for (const match of matches(source)) {
      if (!Object.hasOwn(ALLOWED, `${file}: ${match}`)) found.push(`${file}: ${match}`);
    }
    const body = code(source);
    if (
      /<Pagination\b/.test(body) &&
      !SHARED_HOOK.test(body) &&
      !Object.hasOwn(PAGE_PROP_COMPONENTS, file) &&
      !file.endsWith('/components/ui/pagination.tsx')
    ) {
      found.push(`${file}: Pagination without useListPage, usePaginatedQuery or useClientPage`);
    }
  }
  return found;
}

/** A Dashboard card file that draws a `Table` with neither paging nor an allowed preview. */
function dashboardCardFindings(sources: Record<string, string>): string[] {
  const found: string[] = [];
  for (const [file, source] of Object.entries(sources)) {
    if (!DASHBOARD_CARD_FILE.test(file)) continue;
    const body = code(source);
    if (!/<Table\b/.test(body) || SHARED_HOOK.test(body)) continue;
    if (!Object.hasOwn(DASHBOARD_PREVIEW_CARDS, file)) {
      found.push(`${file}: Table without useListPage, usePaginatedQuery or useClientPage`);
    } else if (!VIEW_ALL_LINK.test(body)) {
      found.push(`${file}: preview Table without a View All link`);
    }
  }
  return found;
}

describe('list page size', () => {
  it('detects a fixed page size, limit or page count', () => {
    expect(matches('const limit = 25;')).toEqual(['const limit = 25']);
    expect(matches('const SESSIONS_PAGE_SIZE = 20;')).toEqual(['const SESSIONS_PAGE_SIZE = 20']);
    expect(matches('const stationsLimit = 10;')).toEqual(['const stationsLimit = 10']);
    expect(matches('const pageSize = 50;')).toEqual(['const pageSize = 50']);
    expect(matches('`/v1/x?page=1&limit=20`')).toEqual(['&limit=20']);
    expect(matches("params.set('limit', '25')")).toEqual(["limit', '25"]);
    expect(matches('{ limit: String(20) }')).toEqual(['limit: String(20']);
    expect(matches('  pageSize = 20,')).toEqual(['  pageSize = 20']);
    expect(matches('Math.ceil(data.total / PAGE_SIZE)')).toEqual([
      'Math.ceil(data.total / PAGE_SIZE)',
    ]);
    expect(matches('Math.ceil((data?.total ?? 0) / 25)')).toEqual([
      'Math.ceil((data?.total ?? 0) / 25)',
    ]);
  });

  it('lets a probe and the shared page size through', () => {
    expect(matches('`/v1/x?limit=1`')).toEqual([]);
    expect(matches('limit: String(pageSize)')).toEqual([]);
    expect(matches('const { page, setPage, pageSize: limit, pageCount } = useListPage();')).toEqual(
      [],
    );
    expect(matches('pageCount(data?.total ?? 0)')).toEqual([]);
  });

  it('finds the source files to scan', () => {
    expect(Object.keys(CSMS_SOURCES).length).toBeGreaterThan(100);
    expect(Object.keys(PORTAL_SOURCES).length).toBeGreaterThan(20);
  });

  it('pages every list at the list page size through the shared hooks', () => {
    expect(findings({ ...CSMS_SOURCES, ...PORTAL_SOURCES })).toEqual([]);
  });

  it('pages every Dashboard list card, or names it as a preview with View All', () => {
    expect(dashboardCardFindings(CSMS_SOURCES)).toEqual([]);
  });

  it('flags a Dashboard card Table without paging, and a preview without View All', () => {
    const table = '<Table data-testid="rows"><TableBody /></Table>';
    expect(
      dashboardCardFindings({
        '../../components/dashboard/NewCard.tsx': `export const A = () => ${table};`,
        '../../components/charts/OtherCard.tsx': `const p = useListPage(); ${table}`,
        '../../components/dashboard/FinanceOverdueInvoicesCard.tsx': table,
        '../../components/dashboard/FinancePaymentsToAssignCard.tsx': `<Link to={viewAllTo}>{t('dashboard.finance.viewAllInPayments')}</Link>${table}`,
        '../../components/fleet/FleetCardsTab.tsx': table,
      }),
    ).toEqual([
      '../../components/dashboard/NewCard.tsx: Table without useListPage, usePaginatedQuery or useClientPage',
      '../../components/dashboard/FinanceOverdueInvoicesCard.tsx: preview Table without a View All link',
    ]);
  });

  it('lists only allowed matches that still exist', () => {
    const all: Record<string, string> = { ...CSMS_SOURCES, ...PORTAL_SOURCES };
    const stale = Object.keys(ALLOWED).filter((entry) => {
      const [file = '', ...rest] = entry.split(': ');
      const source = all[file];
      return source == null || !matches(source).includes(rest.join(': '));
    });
    expect(stale).toEqual([]);
    expect(Object.keys(PAGE_PROP_COMPONENTS).filter((file) => !Object.hasOwn(all, file))).toEqual(
      [],
    );
    expect(
      Object.keys(DASHBOARD_PREVIEW_CARDS).filter((file) => !/<Table\b/.test(all[file] ?? '')),
    ).toEqual([]);
  });
});
