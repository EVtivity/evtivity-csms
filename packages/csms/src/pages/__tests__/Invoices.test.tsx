// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router';

const h = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return {
    get: vi.fn(),
    post: vi.fn(),
    permissions: new Set<string>(),
    toast: vi.fn(),
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get, post: h.post },
}));
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  useHasPermission: (permission: string) => h.permissions.has(permission),
}));
vi.mock('@/lib/timezone', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/timezone')>()),
  useUserTimezone: () => 'Asia/Tokyo',
}));
// An invoice day is a company day, whatever zone the user is in.
vi.mock('@/hooks/use-company-timezone', () => ({ useCompanyTimezone: () => 'UTC' }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: h.toast }) }));

import { Invoices } from '../Invoices';

const ROW = {
  id: 'inv_1',
  invoiceNumber: 'INV-202606-0042',
  driverId: 'drv_1',
  fleetId: null,
  status: 'issued',
  kind: 'invoice',
  creditedInvoiceId: null,
  fleetName: null,
  periodStart: null,
  periodEnd: null,
  issuedAt: '2026-06-01T10:00:00.000Z',
  dueAt: '2026-06-15T10:00:00.000Z',
  currency: 'EUR',
  subtotalCents: 1000,
  taxCents: 190,
  totalCents: 1190,
  createdAt: '2026-06-01T10:00:00.000Z',
  recipientName: 'Ada Lovelace',
  driverName: 'Ada Lovelace',
  amountPaidCents: 500,
  outstandingCents: 690,
  paymentState: 'overdue',
  paymentMethod: 'bank_transfer',
};

function LocationProbe(): React.JSX.Element {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderPage(url = '/invoices'): void {
  window.history.replaceState(null, '', url);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/invoices" element={<Invoices />} />
          <Route path="/invoices/:id" element={<div>detail page</div>} />
        </Routes>
        <LocationProbe />
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

function lastListUrl(): URL {
  const calls = h.get.mock.calls.filter((c) => String(c[0]).startsWith('/v1/invoices?'));
  return new URL(String(calls[calls.length - 1]?.[0]), 'http://x');
}

beforeEach(() => {
  h.permissions = new Set(['invoices:read', 'reports:write']);
  h.get.mockResolvedValue({ data: [ROW], total: 1 });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Invoices page', () => {
  it('lists every column of the invoice with its payment state named, not color alone', async () => {
    renderPage();
    const row = await screen.findByTestId('invoice-row-inv_1');
    const cells = within(row);
    expect(cells.getByText('INV-202606-0042')).toBeDefined();
    // The driver is the recipient, so the name shows once.
    expect(cells.getAllByText('Ada Lovelace')).toHaveLength(1);
    expect(cells.getByText('finance.paymentStates.overdue')).toBeDefined();
    expect(cells.getByText('finance.paymentMethods.bank_transfer')).toBeDefined();
    expect(cells.getByText('invoices.status.issued')).toBeDefined();
    // Net, tax, gross and outstanding in the invoice currency.
    expect(row.textContent).toContain('10.00');
    expect(row.textContent).toContain('1.90');
    expect(row.textContent).toContain('11.90');
    expect(row.textContent).toContain('6.90');
    expect(screen.getByText('invoices.columns.billingPeriod')).toBeDefined();
  });

  it('applies the filters of a link, such as the Dashboard overdue link', async () => {
    renderPage('/invoices?paymentState=overdue&recipientType=fleet&issuedFrom=2026-06-01');
    await screen.findByTestId('invoice-row-inv_1');
    const url = lastListUrl();
    expect(url.searchParams.get('paymentState')).toBe('overdue');
    expect(url.searchParams.get('recipientType')).toBe('fleet');
    expect(url.searchParams.get('issuedFrom')).toBe('2026-06-01T00:00:00.000Z');
  });

  it('writes a picked filter into the URL and the query, back on page 1', async () => {
    renderPage();
    await screen.findByTestId('invoice-row-inv_1');
    const selects = screen.getAllByLabelText('invoices.filters.paymentMethod');
    fireEvent.change(selects[selects.length - 1] as HTMLElement, { target: { value: 'cash' } });
    await waitFor(() => {
      expect(lastListUrl().searchParams.get('paymentMethod')).toBe('cash');
    });
    expect(lastListUrl().searchParams.get('page')).toBe('1');
    expect(screen.getByTestId('location').textContent).toContain('paymentMethod=cash');
  });

  it('sorts on the server by a column', async () => {
    renderPage();
    await screen.findByTestId('invoice-row-inv_1');
    fireEvent.click(screen.getByRole('button', { name: /invoices\.columns\.outstanding/ }));
    await waitFor(() => {
      expect(lastListUrl().searchParams.get('sort')).toBe('outstanding');
    });
    expect(lastListUrl().searchParams.get('order')).toBe('asc');
  });

  it('opens the invoice from its row', async () => {
    renderPage();
    const row = await screen.findByTestId('invoice-row-inv_1');
    fireEvent.click(within(row).getByTestId('row-click-target'));
    expect(await screen.findByText('detail page')).toBeDefined();
  });

  it('queues the invoices report with the filters it takes', async () => {
    h.post.mockResolvedValue({ id: 'rpt_1' });
    renderPage('/invoices?status=issued&paymentState=overdue&issuedFrom=2026-06-01');
    await screen.findByTestId('invoice-row-inv_1');
    fireEvent.click(screen.getByRole('button', { name: 'invoices.export' }));
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledWith('/v1/reports/generate', {
        name: expect.any(String) as string,
        reportType: 'invoices',
        format: 'csv',
        filters: { periodBasis: 'issued', dateFrom: '2026-06-01', status: 'issued' },
        reportPeriod: 'custom',
      });
    });
    // The payment state has no report filter: the toast says what the file applies.
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          variant: 'success',
          description: 'invoices.exportFiltersNote',
        }),
      );
    });
  });

  it('shows a refused export as its error message', async () => {
    const { ApiError } = await import('@/lib/api');
    h.post.mockRejectedValue(
      new ApiError(403, { code: 'INSUFFICIENT_PERMISSIONS', error: 'Insufficient permissions' }),
    );
    renderPage();
    await screen.findByTestId('invoice-row-inv_1');
    fireEvent.click(screen.getByRole('button', { name: 'invoices.export' }));
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledWith({
        variant: 'destructive',
        title: 'Insufficient permissions',
      });
    });
  });

  it('hides the export without reports:write', async () => {
    h.permissions = new Set(['invoices:read']);
    renderPage();
    await screen.findByTestId('invoice-row-inv_1');
    expect(screen.queryByRole('button', { name: 'invoices.export' })).toBeNull();
  });

  it('says when no invoice matches the filters', async () => {
    h.get.mockResolvedValue({ data: [], total: 0 });
    renderPage('/invoices?kind=credit_note');
    expect(await screen.findByText('invoices.noMatches')).toBeDefined();
  });
});
