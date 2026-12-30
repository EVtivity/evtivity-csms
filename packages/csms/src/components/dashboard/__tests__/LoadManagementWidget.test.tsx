// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Load Management health card of the Dashboard: the verdict per worst
// state, the color counts that filter the sites, the site slider and the
// Needs Action table, plus loading, error and empty states.

import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const getMock = vi.hoisted(() => vi.fn());

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', () => ({ api: { get: getMock } }));

import {
  LoadManagementWidget,
  siteTone,
  verdictTone,
  type DashboardLoadManagement,
  type DashboardLoadManagementSite,
} from '../LoadManagementWidget';
import { signInReadEverything, signOutTestViewer } from '@/__tests__/helpers/auth-state';

// Read access to every page, so the links render as links.
beforeEach(signInReadEverything);
afterEach(signOutTestViewer);

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});

const site = (
  siteId: string,
  counts: DashboardLoadManagementSite['counts'],
  extra: Partial<DashboardLoadManagementSite> = {},
): DashboardLoadManagementSite => ({
  siteId,
  siteName: siteId.toUpperCase(),
  at: '2026-12-11T12:00:00.000Z',
  outdated: false,
  drawKw: 10,
  capacityKw: 100,
  overCapacity: false,
  stationCount: counts.in_force + counts.waiting + counts.wrong + counts.unchecked,
  counts,
  tones: [
    ...Array<'wrong'>(counts.wrong).fill('wrong'),
    ...Array<'waiting'>(counts.waiting).fill('waiting'),
    ...Array<'unchecked'>(counts.unchecked).fill('unchecked'),
    ...Array<'in_force'>(counts.in_force).fill('in_force'),
  ],
  issues: [],
  issueStationCount: counts.waiting + counts.wrong,
  ...extra,
});

const RED = site(
  'sit_red',
  { in_force: 2, waiting: 1, wrong: 1, unchecked: 0 },
  {
    issues: [
      {
        id: 'sta_r',
        stationId: 'CS-R',
        limitStatus: [{ state: 'refused_retrying', severity: 'warning' }],
      },
      {
        id: 'sta_w',
        stationId: 'CS-W',
        limitStatus: [{ state: 'waiting_for_reading', severity: 'neutral' }],
      },
    ],
  },
);
const YELLOW = site('sit_yellow', { in_force: 3, waiting: 2, wrong: 0, unchecked: 0 });
const GREEN = site('sit_green', { in_force: 4, waiting: 0, wrong: 0, unchecked: 0 });

const reply = (
  sites: DashboardLoadManagementSite[],
  extra: Partial<DashboardLoadManagement> = {},
): DashboardLoadManagement => {
  const sum = (k: keyof DashboardLoadManagementSite['counts']): number =>
    sites.reduce((n, s) => n + s.counts[k], 0);
  return {
    totals: {
      in_force: sum('in_force'),
      waiting: sum('waiting'),
      wrong: sum('wrong'),
      unchecked: sum('unchecked'),
      stations: sites.reduce((n, s) => n + s.stationCount, 0),
      sites: sites.length,
      sitesNeedingAttention: sites.filter((s) => siteTone(s) === 'wrong').length,
      sitesNotChecked: sites.filter((s) => s.at == null || s.outdated).length,
      drawKw: 30,
      capacityKw: 300,
    },
    sites,
    needsAction: [],
    needsActionCount: 0,
    ...extra,
  };
};

function renderWidget(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <LoadManagementWidget />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
});

describe('LoadManagementWidget verdict', () => {
  it('is red with the sites needing attention and the red and yellow station counts', async () => {
    getMock.mockResolvedValue(reply([RED, YELLOW, GREEN]));
    renderWidget();
    const verdict = await screen.findByTestId('dashboard-lm-verdict');
    expect(verdict.getAttribute('role')).toBe('status');
    expect(verdict.dataset['tone']).toBe('wrong');
    expect(verdict.textContent).toContain('dashboard.loadManagement.verdictRed:{"count":1}');
    expect(verdict.textContent).toContain('verdictRedStations:{"count":1}');
    expect(verdict.textContent).toContain('verdictWaitingStations:{"count":3}');
  });

  it('is red for a site over its capacity without a red station', () => {
    const over = site(
      'sit_over',
      { in_force: 1, waiting: 0, wrong: 0, unchecked: 0 },
      { overCapacity: true },
    );
    expect(siteTone(over)).toBe('wrong');
    expect(verdictTone(reply([over, GREEN]))).toBe('wrong');
  });

  it('is yellow with the waiting stations, green when all hold', async () => {
    getMock.mockResolvedValue(reply([YELLOW, GREEN]));
    renderWidget();
    const verdict = await screen.findByTestId('dashboard-lm-verdict');
    expect(verdict.dataset['tone']).toBe('waiting');
    expect(verdict.textContent).toContain('verdictYellow:{"count":2}');
    cleanup();
    getMock.mockResolvedValue(reply([GREEN]));
    renderWidget();
    const green = await screen.findByTestId('dashboard-lm-verdict');
    expect(green.dataset['tone']).toBe('in_force');
    expect(green.textContent).toContain('dashboard.loadManagement.verdictGreen');
  });
});

describe('LoadManagementWidget counts and sites', () => {
  it('filters the sites to those with stations of the pressed color, and clears it again', async () => {
    getMock.mockResolvedValue(reply([RED, YELLOW, GREEN]));
    renderWidget();
    const yellow = await screen.findByTestId('dashboard-lm-count-waiting');
    const sites = (): string[] =>
      [...screen.getByTestId('dashboard-lm-sites').querySelectorAll('article')].map(
        (a) => a.dataset['testid'] ?? a.getAttribute('data-testid') ?? '',
      );
    expect(sites()).toEqual([
      'dashboard-lm-site-sit_red',
      'dashboard-lm-site-sit_yellow',
      'dashboard-lm-site-sit_green',
    ]);
    fireEvent.click(yellow);
    expect(yellow.getAttribute('aria-pressed')).toBe('true');
    expect(sites()).toEqual(['dashboard-lm-site-sit_red', 'dashboard-lm-site-sit_yellow']);
    fireEvent.click(screen.getByTestId('dashboard-lm-count-wrong'));
    expect(sites()).toEqual(['dashboard-lm-site-sit_red']);
    fireEvent.click(screen.getByTestId('dashboard-lm-count-wrong'));
    expect(screen.getByTestId('dashboard-lm-count-wrong').getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(sites()).toHaveLength(3);
  });

  it('colors each card by its worst station and lists its issues with links', async () => {
    getMock.mockResolvedValue(reply([RED, GREEN]));
    renderWidget();
    const red = await screen.findByTestId('dashboard-lm-site-sit_red');
    expect(red.dataset['tone']).toBe('wrong');
    expect(red.className).toContain('border-t-destructive');
    expect(red.textContent).toContain('pillRed:{"count":1}');
    const issues = within(screen.getByTestId('dashboard-lm-issues-sit_red'));
    expect(issues.getByText('CS-R').getAttribute('href')).toBe(
      '/sites/sit_red?tab=load-management&station=sta_r',
    );
    expect(red.textContent).toContain('loadManagement.limitStatus.refused_retrying.label');
    // Four squares in their colors, red first.
    const squares = [
      ...screen.getByTestId('dashboard-lm-squares-sit_red').querySelectorAll('[data-tone]'),
    ].map((s) => s.getAttribute('data-tone'));
    expect(squares).toEqual(['wrong', 'waiting', 'in_force', 'in_force']);
    // Two of two issues shown: no "+N more".
    expect(red.textContent).not.toContain('moreIssues');
    const green = screen.getByTestId('dashboard-lm-site-sit_green');
    expect(green.dataset['tone']).toBe('in_force');
    expect(green.textContent).toContain('allHold:{"count":4,"stations":"4"}');
  });

  it('names a site over its capacity in its pill before its waiting stations', async () => {
    const over = site(
      'sit_over',
      { in_force: 1, waiting: 2, wrong: 0, unchecked: 0 },
      { overCapacity: true, drawKw: 21, capacityKw: 20 },
    );
    getMock.mockResolvedValue(reply([over]));
    renderWidget();
    const card = await screen.findByTestId('dashboard-lm-site-sit_over');
    expect(card.dataset['tone']).toBe('wrong');
    expect(card.textContent).toContain('dashboard.loadManagement.overCapacity');
    expect(card.textContent).not.toContain('pillWaiting');
  });

  it('counts the issues and squares beyond what the card lists', async () => {
    const big = site(
      'sit_big',
      { in_force: 50, waiting: 5, wrong: 0, unchecked: 0 },
      {
        tones: Array<'in_force'>(40).fill('in_force'),
        issues: [
          {
            id: 'sta_1',
            stationId: 'CS-1',
            limitStatus: [{ state: 'waiting_for_reply', severity: 'neutral' }],
          },
        ],
      },
    );
    getMock.mockResolvedValue(reply([big]));
    renderWidget();
    const card = await screen.findByTestId('dashboard-lm-site-sit_big');
    expect(card.textContent).toContain('+15');
    expect(card.textContent).toContain('moreIssues:{"count":4,"more":"4"}');
  });
});

describe('LoadManagementWidget Needs Action', () => {
  const red = (n: number, siteName = 'Alpha') => ({
    id: `sta_${String(n)}`,
    stationId: `CS-${String(n)}`,
    siteId: 'sit_a',
    siteName,
    limitStatus: [{ state: 'offline_power_kept' as const, severity: 'warning' as const }],
  });

  it('lists the red stations in the order the API sends, with the problem and links', async () => {
    getMock.mockResolvedValue(
      reply([RED], { needsAction: [red(7), red(3, 'Bravo')], needsActionCount: 2 }),
    );
    renderWidget();
    const table = await screen.findByTestId('dashboard-lm-needs-action');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual([
      'dashboard-lm-red-CS-7',
      'dashboard-lm-red-CS-3',
    ]);
    expect(rows[0]?.textContent).toContain('loadManagement.limitStatus.offline_power_kept.summary');
    expect(
      within(table)
        .getAllByRole('link', { name: 'dashboard.loadManagement.openStation' })[0]
        ?.getAttribute('href'),
    ).toBe('/stations/sta_7');
    expect(screen.queryByTestId('dashboard-lm-needs-action-capped')).toBeNull();
  });

  it('pages ten rows at a time and names the cap', async () => {
    const all = Array.from({ length: 12 }, (_, i) => red(i + 1));
    getMock.mockResolvedValue(reply([RED], { needsAction: all, needsActionCount: 130 }));
    renderWidget();
    const table = await screen.findByTestId('dashboard-lm-needs-action');
    expect(within(table).getAllByRole('row')).toHaveLength(11);
    fireEvent.click(screen.getByText('common.next'));
    expect(
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((r) => r.getAttribute('data-testid')),
    ).toEqual(['dashboard-lm-red-CS-11', 'dashboard-lm-red-CS-12']);
    expect(screen.getByTestId('dashboard-lm-needs-action-capped').textContent).toContain(
      '"total":"130"',
    );
  });

  it('says no station needs action without a red one', async () => {
    getMock.mockResolvedValue(reply([GREEN]));
    renderWidget();
    expect(await screen.findByText('dashboard.loadManagement.needsActionNone')).toBeTruthy();
  });
});

describe('LoadManagementWidget states', () => {
  it('shows the empty state with a link to the sites', async () => {
    getMock.mockResolvedValue(reply([]));
    renderWidget();
    expect(await screen.findByTestId('dashboard-lm-empty')).toBeTruthy();
  });

  it('shows a site the cycle has not checked yet', async () => {
    getMock.mockResolvedValue(
      reply([site('sit_new', { in_force: 0, waiting: 0, wrong: 0, unchecked: 0 }, { at: null })]),
    );
    renderWidget();
    expect(await screen.findByText('dashboard.loadManagement.noHealthYet')).toBeTruthy();
    // Never a green all-clear for a site nobody checked.
    const card = screen.getByTestId('dashboard-lm-site-sit_new');
    expect(card.dataset['tone']).toBe('unchecked');
    expect(card.textContent).toContain('dashboard.loadManagement.pillNotChecked');
    expect(card.textContent).not.toContain('pillInForce');
    const verdict = screen.getByTestId('dashboard-lm-verdict');
    expect(verdict.dataset['tone']).toBe('unchecked');
    expect(verdict.textContent).toContain('verdictNotChecked:{"count":1}');
    expect(verdict.textContent).not.toContain('verdictGreen');
  });

  it('gives no all-clear for a site load management stopped checking', async () => {
    const stopped = site(
      'sit_old',
      { in_force: 0, waiting: 0, wrong: 0, unchecked: 2 },
      { outdated: true },
    );
    getMock.mockResolvedValue(reply([stopped, YELLOW]));
    renderWidget();
    const card = await screen.findByTestId('dashboard-lm-site-sit_old');
    expect(card.dataset['tone']).toBe('unchecked');
    expect(card.textContent).toContain('dashboard.loadManagement.lastChecked');
    // It was checked once, so never the pill of a site without a check.
    expect(card.textContent).toContain('dashboard.loadManagement.pillOutdated');
    expect(card.textContent).not.toContain('pillNotChecked');
    expect(card.textContent).not.toContain('allHold');
    // Its stations are gray in the squares, the bar and the legend, and count as no green one.
    const toneOf = (testId: string) =>
      [...screen.getByTestId(testId).querySelectorAll('[data-tone]')].map((s) =>
        s.getAttribute('data-tone'),
      );
    expect(toneOf('dashboard-lm-squares-sit_old')).toEqual(['unchecked', 'unchecked']);
    expect(toneOf('dashboard-lm-stack')).toEqual(['in_force', 'waiting', 'unchecked']);
    expect(screen.getByTestId('dashboard-lm-count-in_force').textContent).toContain('3');
    expect(screen.getByText('dashboard.loadManagement.legend.unchecked')).toBeTruthy();
    // A yellow verdict still tells of the site without a check.
    const verdict = screen.getByTestId('dashboard-lm-verdict');
    expect(verdict.dataset['tone']).toBe('waiting');
    expect(verdict.textContent).toContain('verdictNotChecked:{"count":1}');
    // An old alarm stays an alarm.
    expect(
      siteTone(site('a', { in_force: 0, waiting: 0, wrong: 1, unchecked: 0 }, { outdated: true })),
    ).toBe('wrong');
  });

  it('never says that all of 0 stations hold their limits', async () => {
    const empty = { in_force: 0, waiting: 0, wrong: 0, unchecked: 0 };
    getMock.mockResolvedValue(
      reply([site('sit_over', empty, { overCapacity: true }), site('sit_none', empty)]),
    );
    renderWidget();
    const over = await screen.findByTestId('dashboard-lm-site-sit_over');
    expect(over.textContent).toContain('dashboard.loadManagement.noStations');
    expect(over.textContent).not.toContain('allHold');
    expect(over.dataset['tone']).toBe('wrong');
    const none = screen.getByTestId('dashboard-lm-site-sit_none');
    expect(none.dataset['tone']).toBe('unchecked');
    expect(none.textContent).toContain('pillNoStations');
    expect(verdictTone(reply([site('sit_none', empty)]))).toBe('unchecked');
  });

  it('shows the load error with Retry, and loads again', async () => {
    getMock.mockRejectedValueOnce(new Error('down'));
    renderWidget();
    const retry = await screen.findByRole('button', { name: 'common.retry' });
    getMock.mockResolvedValue(reply([GREEN]));
    fireEvent.click(retry);
    await waitFor(() => {
      expect(screen.getByTestId('dashboard-lm-verdict')).toBeTruthy();
    });
  });
});
