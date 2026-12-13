// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
vi.mock('react-apexcharts', () => ({
  default: (props: { series: unknown }) => {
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
import { presetRange } from '@/lib/date-range';
import { financeLinks, previousPeriod } from '@/lib/finance-dashboard';
import { formatCents } from '@/lib/formatting';

const period = presetRange(30);
const before = previousPeriod(period.from, period.to);
const CURRENT_URL = `/v1/finance/summary?from=${period.from}&to=${period.to}`;
const PREVIOUS_URL = `/v1/finance/summary?from=${before.from}&to=${before.to}`;

function summary(over: Partial<FinanceSummary> = {}): FinanceSummary {
  return {
    currency: 'EUR',
    issuedCount: 7,
    invoiced: { grossCents: 12000 },
    creditNotes: { count: 2, grossCents: 2380 },
    received: { totalCents: 5000 },
    outstandingCents: 10250,
    overdue: { cents: 7050, count: 3 },
    unpaidCount: 4,
    partiallyPaid: { count: 1, cents: 3950 },
    refunds: { providerCents: 300, providerCount: 1, recordedCents: 400, recordedCount: 2 },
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
};

/** Every finance route answers; `over` replaces one path's answer. */
function answerAll(over: Record<string, () => Promise<unknown>> = {}): void {
  answer.fn = (path: string) => {
    const custom = over[path];
    if (custom != null) return custom();
    if (path === CURRENT_URL) return Promise.resolve(summary());
    if (path === PREVIOUS_URL)
      return Promise.resolve(
        summary({ invoiced: { grossCents: 10000 }, received: { totalCents: 0 } }),
      );
    if (path.startsWith('/v1/finance/revenue'))
      return Promise.resolve({
        currency: 'EUR',
        rows: [{ key: '2026-11', grossCents: 12000, receivedCents: 5000 }],
      });
    if (path === '/v1/finance/outstanding-by-age') return Promise.resolve(ageReply);
    if (path === OVERDUE_INVOICES_URL) return Promise.resolve(overdueRows);
    if (path === PAYMENTS_TO_ASSIGN_URL) return Promise.resolve(toAssignReply);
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
    expect(rows.map((r) => r.querySelector('td')?.textContent)).toEqual(['INV-0001', 'INV-0002']);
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
      '/payments?unassigned=true',
    );
    const hrefs = screen
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'))
      .filter((h): h is string => h != null);
    expect(hrefs).toContain('/invoices?paymentState=partially_paid');
    expect(hrefs).toContain('/invoices?status=issued');
    expect(hrefs).toContain(
      `/invoices?kind=credit_note&issuedFrom=${period.from}&issuedTo=${period.to}`,
    );
    expect(hrefs).toContain(`/payments?source=refund&from=${period.from}&to=${period.to}`);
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
      const links = financeLinks(period);
      for (const [title, target, key] of TILE_LINKS) {
        const name = `dashboard.finance.${title}, dashboard.finance.${target}`;
        if (key === 'refunds' && !canReadPayments) {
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
        Promise.resolve({ currency: 'EUR', buckets: [], totalCents: 0, totalCount: 0 }),
      [PAYMENTS_TO_ASSIGN_URL]: () =>
        Promise.resolve({ currency: 'EUR', data: [], total: 0, totalUnassignedCents: 0 }),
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
