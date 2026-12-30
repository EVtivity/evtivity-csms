// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Dashboard finance cards and the four finance panels: values, the change
// against the previous period, the payments:read cards, links, empty and error states.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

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

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key} ${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

const apex = vi.hoisted(() => ({ series: [] as unknown[] }));
vi.mock('@/components/ui/apex-chart', () => ({
  ApexChart: (props: { series: unknown }) => {
    apex.series.push(props.series);
    return <div data-testid="apex" />;
  },
}));

/** The reply of each request; pending until a test answers. */
interface Answer {
  fn: (path: string) => Promise<unknown>;
}
const { answer, requested } = vi.hoisted(() => {
  const pending: Answer = { fn: () => new Promise(() => {}) };
  return { answer: pending, requested: [] as string[] };
});
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    api: {
      get: (path: string) => {
        requested.push(path);
        return answer.fn(path);
      },
    },
  };
});

// The stat values count up over 400 ms of animation frames: end each count-up in its first
// frame, so a busy machine cannot outlast the waitFor timeout.
vi.stubGlobal('requestAnimationFrame', (tick: FrameRequestCallback) => {
  tick(performance.now() + 1000);
  return 0;
});

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

import { useAuth } from '@/lib/auth';
import { FinanceSection, type FinanceSummary } from '../FinanceSection';
import { FinanceRevenueWidget } from '../FinanceRevenueWidget';
import { FinanceOutstandingByAgeWidget } from '../FinanceOutstandingByAgeWidget';
import {
  FinanceOverdueInvoicesWidget,
  OVERDUE_INVOICES_URL,
} from '../FinanceOverdueInvoicesWidget';
import {
  FinancePaymentsToAssignWidget,
  PAYMENTS_TO_ASSIGN_URL,
} from '../FinancePaymentsToAssignWidget';
import { openPart, sessionRevenueUrl, type FinanceSessionRevenue } from '../FinanceRevenueCards';
import { statGridClass } from '@/components/dashboard/StatCard';
import { presetRange } from '@/lib/date-range';
import { financeLinks, previousPeriod } from '@/lib/finance-dashboard';
import { formatCents } from '@/lib/formatting';

const period = presetRange(30, 'America/New_York');
const before = previousPeriod(period.from, period.to);
const CURRENT_URL = `/v1/finance/summary?from=${period.from}&to=${period.to}`;
const PREVIOUS_URL = `/v1/finance/summary?from=${before.from}&to=${before.to}`;
const SESSION_REVENUE_URL = `/v1/finance/session-revenue?from=${period.from}&to=${period.to}`;

const SESSION_REVENUE: FinanceSessionRevenue = {
  currency: 'EUR',
  revenueCents: 30_000,
  revenuePerSessionCents: 3_000,
  transactions: 10,
  netRevenueCents: 25_000,
  taxCents: 5_000,
  electricityCostCents: 6_000,
  profitCents: 18_000,
  uncollectedCents: 440,
  owedCents: 2016,
  owedSessionCount: 1,
  waitingCents: 0,
  waitingSessionCount: 0,
};

/** The revenue card keys per row: the money flow, then the result and volume. */
const REVENUE_CARD_ROWS = [
  ['revenue', 'tax', 'netRevenue', 'electricityCost'],
  ['profit', 'transactions', 'revenuePerSession', 'uncollected'],
];

function summary(over: Partial<FinanceSummary> = {}): FinanceSummary {
  return {
    currency: 'EUR',
    issuedCount: 7,
    invoiced: { grossCents: 12000 },
    creditNotes: { count: 2, grossCents: 2380 },
    received: { totalCents: 5000, otherCurrencyCount: 1 },
    outstandingCents: 10250,
    overdue: { cents: 7050, count: 3 },
    unpaidCount: 4,
    otherCurrencies: [
      { currency: 'GBP', openCount: 1, overdueCount: 0 },
      { currency: 'USD', openCount: 3, overdueCount: 2 },
    ],
    partiallyPaid: { count: 1, cents: 3950 },
    refunds: { providerCents: 300, providerCount: 1, recordedCents: 400, recordedCount: 2 },
    notInvoiced: { cents: 48110, count: 12 },
    ...over,
  };
}

const overdueRows = {
  data: [
    {
      id: 'inv_old',
      invoiceNumber: 'INV-0001',
      recipientName: 'Northwind',
      dueAt: '2026-01-01T00:00:00.000Z',
      currency: 'EUR',
      outstandingCents: 5000,
    },
    {
      id: 'inv_new',
      invoiceNumber: 'INV-0002',
      recipientName: null,
      dueAt: '2026-02-01T00:00:00.000Z',
      currency: 'EUR',
      outstandingCents: 2050,
    },
  ],
  total: 2,
};

const ageReply = {
  currency: 'EUR',
  buckets: [
    { bucket: 'notDue', cents: 3200, count: 1 },
    { bucket: 'days1To30', cents: 100, count: 1 },
    { bucket: 'days31To60', cents: 0, count: 0 },
    { bucket: 'days61To90', cents: 800, count: 1 },
    { bucket: 'over90', cents: 6150, count: 2 },
  ],
  totalCents: 10250,
  totalCount: 5,
  customers: [
    { driverId: null, fleetId: 'flt_1', name: 'Fabrikam & Co', cents: 7050, count: 2 },
    { driverId: 'drv_1', fleetId: null, name: 'Jane Doe', cents: 3200, count: 1 },
  ],
};

const toAssignReply = {
  currency: 'EUR',
  data: [
    {
      id: 'rpy_1',
      currency: 'EUR',
      remainderCents: 1300,
      receivedAt: '2026-03-12T10:00:00.000Z',
      payerName: 'Northwind',
    },
  ],
  total: 3,
  totalUnassignedCents: 2600,
  otherCurrencyCount: 1,
};

/** Every finance route answers; `over` replaces one path's answer. */
function answerAll(over: Record<string, () => Promise<unknown>> = {}): void {
  answer.fn = (path: string) => {
    const custom = over[path];
    if (custom != null) return custom();
    if (path === CURRENT_URL) return Promise.resolve(summary());
    if (path === PREVIOUS_URL)
      return Promise.resolve(
        summary({
          invoiced: { grossCents: 10000 },
          received: { totalCents: 0, otherCurrencyCount: 0 },
        }),
      );
    if (path.startsWith('/v1/finance/revenue'))
      return Promise.resolve({
        currency: 'EUR',
        rows: [{ key: '2026-11', grossCents: 12000, receivedCents: 5000 }],
      });
    if (path === '/v1/finance/outstanding-by-age') return Promise.resolve(ageReply);
    if (path === OVERDUE_INVOICES_URL) return Promise.resolve(overdueRows);
    if (path === PAYMENTS_TO_ASSIGN_URL) return Promise.resolve(toAssignReply);
    if (path === SESSION_REVENUE_URL) return Promise.resolve(SESSION_REVENUE);
    return Promise.reject(new Error(`unexpected ${path}`));
  };
}

/** The finance cards and panels as the Dashboard shows them (Payments to Assign with payments:read). */
function renderSection(canReadPayments: boolean): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <FinanceSection canReadPayments={canReadPayments} />
        <FinanceRevenueWidget />
        <FinanceOutstandingByAgeWidget />
        <FinanceOverdueInvoicesWidget />
        {canReadPayments && <FinancePaymentsToAssignWidget />}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  useAuth.setState({ permissions: [] });
  requested.length = 0;
  apex.series.length = 0;
  answer.fn = () => new Promise(() => {});
});

describe('FinanceSection', () => {
  it('asks for the period and the period of the same length before it', async () => {
    answerAll();
    renderSection(true);
    await screen.findByTestId('finance-invoiced-change');
    expect(requested).toContain(CURRENT_URL);
    expect(requested).toContain(PREVIOUS_URL);
    expect(requested).toContain('/v1/finance/revenue?groupBy=month');
    expect(requested).toContain('/v1/finance/outstanding-by-age');
    expect(requested).toContain(OVERDUE_INVOICES_URL);
    expect(OVERDUE_INVOICES_URL).toContain('paymentState=overdue');
    expect(OVERDUE_INVOICES_URL).toContain('sort=dueAt&order=asc');
    expect(requested).toContain(PAYMENTS_TO_ASSIGN_URL);
  });

  it('names the previous period with full dates, which end in no dot in German', async () => {
    answerAll();
    renderSection(true);
    const full = (day: string): string =>
      new Date(`${day}T12:00:00Z`).toLocaleDateString('en', {
        dateStyle: 'medium',
        timeZone: 'UTC',
      });
    const info = await screen.findByRole('img', { name: /invoicedInfo/ });
    const label = info.getAttribute('aria-label') ?? '';
    expect(label).toContain(full(before.from));
    expect(label).toContain(full(before.to));
  });

  it('shows the change against the previous period in words', async () => {
    answerAll();
    renderSection(true);
    expect((await screen.findByTestId('finance-invoiced-change')).textContent).toBe(
      'dashboard.finance.changeUp {"value":"20%"}',
    );
    // Nothing received before: no percent.
    expect(screen.getByTestId('finance-received-change').textContent).toBe(
      'dashboard.finance.changeNoBase {"value":""}',
    );
  });

  it('says down when the figure fell', async () => {
    answerAll({
      [PREVIOUS_URL]: () => Promise.resolve(summary({ invoiced: { grossCents: 16000 } })),
    });
    renderSection(true);
    expect((await screen.findByTestId('finance-invoiced-change')).textContent).toBe(
      'dashboard.finance.changeDown {"value":"25%"}',
    );
  });

  it('shows the values, the open count and Needs Action as text', async () => {
    answerAll();
    renderSection(true);
    await screen.findByTestId('finance-invoiced-change');
    const section = screen.getByTestId('dashboard-finance');
    // Stat values count up to their figure.
    await waitFor(() => {
      expect(section.textContent).toContain(formatCents(12000, 'EUR'));
    });
    expect(section.textContent).toContain(formatCents(10250, 'EUR'));
    expect(section.textContent).toContain(formatCents(7050, 'EUR'));
    expect(section.textContent).toContain('dashboard.finance.openInvoices {"count":4}');
    expect(section.textContent).toContain('dashboard.finance.pastDue {"count":3}');
    expect(screen.getByTestId('finance-needs-action').textContent).toBe(
      'dashboard.finance.needsAction',
    );
    expect(section.textContent).toContain(
      `dashboard.finance.stillOwed {"amount":"${formatCents(3950, 'EUR')}"}`,
    );
    expect(section.textContent).toContain('dashboard.finance.subtitle {"currency":"EUR"}');
  });

  it('names the other currencies Outstanding and Overdue leave out', async () => {
    answerAll();
    renderSection(true);
    await screen.findByTestId('finance-invoiced-change');
    const card = (title: string): string =>
      within(screen.getByTestId('dashboard-finance'))
        .getByText(`dashboard.finance.${title}`)
        .closest('.group')?.textContent ?? '';
    const line = (count: number, currency: string): string =>
      `dashboard.finance.otherCurrencyInvoices ${JSON.stringify({ count, currency })}`;
    expect(card('outstanding')).toContain(line(1, 'GBP'));
    expect(card('outstanding')).toContain(line(3, 'USD'));
    expect(card('overdue')).toContain(line(2, 'USD'));
    expect(card('overdue')).not.toContain('GBP');
  });

  it('shows no Needs Action label without overdue invoices', async () => {
    answerAll({
      [CURRENT_URL]: () => Promise.resolve(summary({ overdue: { cents: 0, count: 0 } })),
    });
    renderSection(true);
    await screen.findByTestId('finance-invoiced-change');
    expect(screen.queryByTestId('finance-needs-action')).toBeNull();
  });

  it('counts both refund kinds and lists the payments to assign with payments:read', async () => {
    answerAll();
    renderSection(true);
    await screen.findByTestId('payments-to-assign-table');
    expect(screen.getByText('dashboard.finance.refunds')).toBeTruthy();
    const section = screen.getByTestId('dashboard-finance');
    expect(section.textContent).toContain(formatCents(700, 'EUR'));
    expect(screen.getByTestId('payments-to-assign-total').textContent).toBe(
      `dashboard.finance.paymentsToAssignTotal {"count":3,"amount":"${formatCents(2600, 'EUR')}"}`,
    );
    const table = screen.getByTestId('payments-to-assign-table');
    expect(within(table).getByText('Northwind')).toBeTruthy();
    expect(within(table).getByText(formatCents(1300, 'EUR'))).toBeTruthy();
  });

  it('hides Refunds and Payments to Assign without payments:read and never asks for them', async () => {
    answerAll();
    renderSection(false);
    await screen.findByTestId('overdue-invoices-table');
    expect(screen.queryByText('dashboard.finance.refunds')).toBeNull();
    expect(screen.queryByText('dashboard.finance.paymentsToAssign')).toBeNull();
    expect(screen.queryByTestId('payments-to-assign-view-all')).toBeNull();
    expect(requested).not.toContain(PAYMENTS_TO_ASSIGN_URL);
  });

  it('lists the overdue invoices in the order the API sorts them, with overdue days', async () => {
    answerAll();
    renderSection(true);
    const table = await screen.findByTestId('overdue-invoices-table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.querySelector('td')?.textContent.slice(0, 8))).toEqual([
      'INV-0001',
      'INV-0002',
    ]);
    expect(rows[0]?.textContent).toContain('Northwind');
    expect(rows[0]?.textContent).toContain('dashboard.finance.daysOverdue');
    expect(rows[1]?.textContent).toContain('common.na');
  });

  it('links every card to its filtered list', async () => {
    answerAll();
    renderSection(true);
    await screen.findByTestId('payments-to-assign-table');
    expect(screen.getByTestId('overdue-invoices-view-all').getAttribute('href')).toBe(
      '/invoices?paymentState=overdue',
    );
    expect(screen.getByTestId('payments-to-assign-view-all').getAttribute('href')).toBe(
      '/payments?unassigned=true&currency=EUR',
    );
    const hrefs = screen
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'))
      .filter((h): h is string => h != null);
    expect(hrefs).toContain('/invoices?paymentState=partially_paid&currency=EUR');
    expect(hrefs).toContain('/invoices?paymentState=open&currency=EUR');
    expect(hrefs).toContain(
      `/invoices?kind=credit_note&status=finalized&currency=EUR&issuedFrom=${period.from}&issuedTo=${period.to}`,
    );
    expect(hrefs).toContain(
      `/payments?source=refund&status=succeeded&currency=EUR&from=${period.from}&to=${period.to}`,
    );
  });

  // Each tile is one link to its filtered list, named by its title plus where it
  // leads (screen-reader text), with no visible repeated link text.
  const TILE_LINKS = [
    ['invoiced', 'viewInvoices', 'invoiced'],
    ['received', 'viewPayments', 'received'],
    ['outstanding', 'viewInvoices', 'outstanding'],
    ['overdue', 'viewInvoices', 'overdue'],
    ['invoicesIssued', 'viewInvoices', 'issued'],
    ['partiallyPaid', 'viewInvoices', 'partiallyPaid'],
    ['creditNotes', 'viewInvoices', 'creditNotes'],
    ['refunds', 'viewPayments', 'refunds'],
  ] as const;

  it.each([true, false])(
    'makes every tile one link to its list, named by title and target (payments:read %s)',
    async (canReadPayments) => {
      answerAll();
      renderSection(canReadPayments);
      await screen.findByTestId('finance-invoiced-change');
      const links = financeLinks(period, 'EUR');
      for (const [title, target, key] of TILE_LINKS) {
        const name = `dashboard.finance.${title}, dashboard.finance.${target}`;
        // The Payments page needs payments:read: without it neither tile leads there.
        if ((key === 'refunds' || key === 'received') && !canReadPayments) {
          expect(screen.queryByRole('link', { name })).toBeNull();
          continue;
        }
        const link = screen.getByRole('link', { name });
        expect(link.getAttribute('href')).toBe(links[key]);
        // The link layer covers the whole card; the card shows the arrow.
        expect(link.className).toContain('after:inset-0');
        const card = link.closest('.group');
        expect(card?.className).toContain('hover:bg-accent');
        expect(within(card as HTMLElement).getByTestId('stat-tile-link-arrow')).toBeTruthy();
      }
      // The target text is screen-reader text only: never a visible repeated label.
      for (const text of screen.queryAllByText(/^, dashboard\.finance\.view(Invoices|Payments)$/)) {
        expect(text.className).toBe('sr-only');
      }
    },
  );

  it('takes keyboard focus on a tile link and rings the whole card', async () => {
    answerAll();
    renderSection(true);
    await screen.findByTestId('finance-invoiced-change');
    const link = screen.getByRole('link', {
      name: 'dashboard.finance.overdue, dashboard.finance.viewInvoices',
    });
    link.focus();
    expect(document.activeElement).toBe(link);
    expect(link.tabIndex).toBe(0);
    const card = link.closest('.group');
    expect(card?.className).toContain('has-[a:focus-visible]:ring-2');
    // The info tooltip stays above the link layer, so it still opens.
    expect(card?.querySelector('.relative.z-10')).not.toBeNull();
  });

  it('names what a figure leaves out and what is not invoiced yet', async () => {
    answerAll();
    renderSection(true);
    expect((await screen.findByTestId('finance-not-invoiced')).textContent).toContain(
      `{"amount":"${formatCents(48110, 'EUR')}","count":12}`,
    );
    expect(screen.getByTestId('finance-received-other-currency').textContent).toContain(
      'dashboard.finance.otherCurrencyPayments',
    );
    expect((await screen.findByTestId('payments-to-assign-other-currency')).textContent).toContain(
      'dashboard.finance.otherCurrencyPayments',
    );
  });

  it('adds up what each customer owes and links to their open invoices', async () => {
    answerAll();
    renderSection(true);
    const list = await screen.findByTestId('outstanding-customers');
    expect(list.textContent).toContain(formatCents(7050, 'EUR'));
    expect(
      within(list)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual([
      '/invoices?paymentState=open&currency=EUR&search=Fabrikam%20%26%20Co',
      '/invoices?paymentState=open&currency=EUR&search=Jane%20Doe',
    ]);
  });

  it('draws revenue by month and the age buckets with their total', async () => {
    answerAll();
    renderSection(true);
    const total = await screen.findByTestId('age-total');
    expect(total.textContent).toContain(
      `dashboard.finance.ageTotal {"amount":"${formatCents(10250, 'EUR')}","count":5}`,
    );
    await waitFor(() => {
      expect(apex.series).toContainEqual([
        { name: 'dashboard.finance.invoiced', data: [12000] },
        { name: 'dashboard.finance.received', data: [5000] },
      ]);
    });
    expect(apex.series).toContainEqual([
      { name: 'dashboard.finance.outstanding', data: [3200, 100, 0, 800, 6150] },
    ]);
  });

  it('shows the empty texts', async () => {
    answerAll({
      [OVERDUE_INVOICES_URL]: () => Promise.resolve({ data: [], total: 0 }),
      '/v1/finance/outstanding-by-age': () =>
        Promise.resolve({
          currency: 'EUR',
          buckets: [],
          totalCents: 0,
          totalCount: 0,
          customers: [],
        }),
      [PAYMENTS_TO_ASSIGN_URL]: () =>
        Promise.resolve({
          currency: 'EUR',
          data: [],
          total: 0,
          totalUnassignedCents: 0,
          otherCurrencyCount: 0,
        }),
      '/v1/finance/revenue?groupBy=month': () => Promise.resolve({ currency: 'EUR', rows: [] }),
    });
    renderSection(true);
    expect(await screen.findByText('dashboard.finance.noOverdueInvoices')).toBeTruthy();
    expect(await screen.findByText('dashboard.finance.noOpenInvoices')).toBeTruthy();
    expect(await screen.findByText('dashboard.finance.noPaymentsToAssign')).toBeTruthy();
    expect(await screen.findByText('dashboard.finance.noRevenue')).toBeTruthy();
  });

  it('draws its header with the shared section header: title, currency line, date range', async () => {
    answerAll();
    renderSection(true);
    await screen.findByTestId('finance-invoiced-change');
    const header = within(screen.getByTestId('dashboard-finance')).getByTestId(
      'dashboard-section-header',
    );
    expect(within(header).getByRole('heading', { name: 'dashboard.finance.title' })).toBeTruthy();
    const controls = within(header).getByTestId('dashboard-section-controls');
    expect(within(controls).getByTestId('date-range-control')).toBeTruthy();
  });

  it('shows the eight session revenue totals in two stat rows above Invoiced', async () => {
    answerAll();
    useAuth.setState({ permissions: ['sessions:read'] });
    renderSection(true);
    const cards = await screen.findByTestId('finance-revenue-cards');
    expect(sessionRevenueUrl(period.from, period.to)).toBe(SESSION_REVENUE_URL);
    expect(requested).toContain(SESSION_REVENUE_URL);
    // Two full rows, no stretched card: four money flow cards, then four result cards.
    const grids = within(cards).getAllByTestId('stat-grid');
    expect(grids).toHaveLength(REVENUE_CARD_ROWS.length);
    REVENUE_CARD_ROWS.forEach((keys, row) => {
      const grid = grids[row] as HTMLElement;
      expect(grid.children).toHaveLength(keys.length);
      expect(grid.className).toBe(statGridClass(keys.length));
      keys.forEach((key, i) => {
        const tile = grid.children[i] as HTMLElement;
        expect(within(tile).getByText(`dashboard.finance.sessionRevenue.${key}`)).toBeTruthy();
      });
    });
    // Above the Invoiced card, inside the finance section that owns the period.
    const section = screen.getByTestId('dashboard-finance');
    expect(section.contains(cards)).toBe(true);
    const invoiced = within(section).getAllByText('dashboard.finance.invoiced')[0] as Element;
    expect(cards.compareDocumentPosition(invoiced) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    await waitFor(() => {
      expect(cards.textContent).toContain(formatCents(30_000, 'EUR'));
    });
    expect(cards.textContent).toContain(formatCents(25_000, 'EUR'));
    expect(cards.textContent).toContain(formatCents(18_000, 'EUR'));
    // Only Uncollected leads somewhere: to the sessions nobody can be billed for.
    expect(
      within(cards)
        .queryAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual([`/sessions?status=uncollected&from=${period.from}&to=${period.to}`]);
    // What drivers still owe stands beside the revenue that holds it (M6).
    expect(cards.textContent).toContain(
      `dashboard.finance.sessionRevenue.owed {"amount":"${formatCents(2016, 'EUR')}","count":1}`,
    );
  });

  it('names what waits for the payment provider apart from what is owed', () => {
    const joined = (key: string, vars: { first?: string; second?: string }) =>
      vars.first == null ? key : `${vars.first} | ${vars.second ?? ''}`;
    const texts = [
      openPart(joined as never, SESSION_REVENUE),
      openPart(joined as never, {
        ...SESSION_REVENUE,
        waitingCents: 500,
        waitingSessionCount: 1,
      }),
      openPart(joined as never, { ...SESSION_REVENUE, owedCents: 0 }),
    ];
    const [owed, waiting] = ['owed', 'waiting'].map((k) => `dashboard.finance.sessionRevenue.${k}`);
    expect(texts).toEqual([owed, `${owed ?? ''} | ${waiting ?? ''}`, undefined]);
  });

  it('shows no session revenue card and asks for none without payments:read', async () => {
    answerAll();
    renderSection(false);
    await screen.findByTestId('finance-invoiced-change');
    expect(screen.queryByTestId('finance-revenue-cards')).toBeNull();
    expect(requested.filter((p) => p.startsWith('/v1/finance/session-revenue'))).toEqual([]);
  });

  it('shows the load error with Retry on the revenue cards when their figures fail', async () => {
    answerAll({ [SESSION_REVENUE_URL]: () => Promise.reject(new Error('down')) });
    renderSection(true);
    const cards = await screen.findByTestId('finance-revenue-cards');
    await waitFor(() => {
      expect(within(cards).getAllByText('common.loadError')).toHaveLength(8);
    });
    // The invoice figures answer on their own.
    expect(await screen.findByTestId('finance-invoiced-change')).toBeTruthy();
  });

  it('shows the load error with Retry when the figures fail', async () => {
    answerAll({ [CURRENT_URL]: () => Promise.reject(new Error('down')) });
    renderSection(true);
    await waitFor(() => {
      expect(screen.getAllByText('common.loadError').length).toBeGreaterThanOrEqual(8);
    });
    expect(screen.getAllByRole('button', { name: 'common.retry' }).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('finance-invoiced-change')).toBeNull();
  });
});
