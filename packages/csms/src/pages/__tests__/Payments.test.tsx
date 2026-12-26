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
    permissions: new Set<string>(),
    allSites: true,
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get },
}));
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  useHasPermission: (permission: string) => h.permissions.has(permission),
  useHasCompanyWidePermission: (permission: string) => h.allSites && h.permissions.has(permission),
}));
vi.mock('@/lib/timezone', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/timezone')>()),
  useUserTimezone: () => 'UTC',
}));

import { Payments, paymentRowTarget, type PaymentListRow } from '../Payments';
import { useAuth } from '@/lib/auth';

function row(overrides: Partial<PaymentListRow>): PaymentListRow {
  return {
    id: 'ledger:rpy_1',
    source: 'ledger',
    occurredAt: '2026-06-01T10:00:00.000Z',
    amountCents: 5000,
    currency: 'EUR',
    status: 'unallocated',
    method: 'bank_transfer',
    reference: 'SEPA 42',
    payerName: 'Ada Lovelace',
    receivedPaymentId: 'rpy_1',
    paymentRecordId: null,
    sessionId: null,
    reservationId: null,
    invoiceId: null,
    ...overrides,
  };
}

const LEDGER = row({});
const PROVIDER = row({
  id: 'provider:7',
  source: 'provider',
  status: 'captured',
  method: 'provider',
  reference: 'pi_1',
  receivedPaymentId: null,
  paymentRecordId: 7,
  sessionId: 'ses_1',
});
const REFUND = row({
  id: 'refund:provider:7:re_1',
  source: 'refund',
  status: 'succeeded',
  method: 'provider',
  amountCents: 300,
  reference: 're_1',
  receivedPaymentId: null,
  paymentRecordId: 7,
  sessionId: null,
  invoiceId: 'inv_1',
});

function LocationProbe(): React.JSX.Element {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

function renderPage(url = '/payments'): void {
  // The links read the signed-in user's access from the auth store.
  useAuth.setState({ permissions: [...h.permissions], hasAllSiteAccess: h.allSites });
  window.history.replaceState(null, '', url);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/payments" element={<Payments />} />
          <Route path="*" element={<div>other page</div>} />
        </Routes>
        <LocationProbe />
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

function lastListUrl(): URL {
  const calls = h.get.mock.calls.filter((c) => String(c[0]).startsWith('/v1/finance/payments?'));
  return new URL(String(calls[calls.length - 1]?.[0]), 'http://x');
}

beforeEach(() => {
  h.permissions = new Set(['payments:read']);
  h.allSites = true;
  h.get.mockResolvedValue({ data: [LEDGER, PROVIDER, REFUND], total: 3 });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Payments page', () => {
  it('lists every source with its source, status and a refund as money paid back', async () => {
    renderPage();
    const ledger = await screen.findByTestId('payment-row-ledger:rpy_1');
    expect(within(ledger).getByText('finance.payments.sourceBadges.ledger')).toBeTruthy();
    expect(within(ledger).getByText('finance.payments.ledgerStatuses.unallocated')).toBeTruthy();
    expect(within(ledger).getByText('Ada Lovelace')).toBeTruthy();
    const provider = screen.getByTestId('payment-row-provider:7');
    expect(within(provider).getByText('payments.statuses.captured')).toBeTruthy();
    const refund = screen.getByTestId('payment-row-refund:provider:7:re_1');
    expect(within(refund).getByText('finance.payments.refundStatuses.succeeded')).toBeTruthy();
    expect(refund.textContent).toContain('-');
    expect(refund.textContent).toContain('3.00');
    expect(lastListUrl().pathname).toBe('/v1/finance/payments');
  });

  it('says what is still owed beside a payment captured below the cost', async () => {
    h.get.mockResolvedValue({ data: [{ ...PROVIDER, owedCents: 190 }, LEDGER], total: 2 });
    renderPage();
    const provider = await screen.findByTestId('payment-row-provider:7');
    expect(within(provider).getByText('sessions.stillOwed')).toBeTruthy();
    const ledger = screen.getByTestId('payment-row-ledger:rpy_1');
    expect(within(ledger).queryByText('sessions.stillOwed')).toBeNull();
  });

  it('shows what waits for the payment provider apart from what is owed', async () => {
    h.get.mockResolvedValue({ data: [{ ...PROVIDER, owedCents: 0, waitingCents: 190 }], total: 1 });
    renderPage();
    const provider = await screen.findByTestId('payment-row-provider:7');
    expect(within(provider).getByText('finance.payments.waiting')).toBeTruthy();
    expect(within(provider).queryByText('sessions.stillOwed')).toBeNull();
  });

  it('lists the payments that need attention, each with its reason and the page to act on', async () => {
    h.permissions.add('sessions:read');
    h.get.mockResolvedValue({
      data: [{ ...PROVIDER, status: 'pre_authorized', attentionReason: 'hold_open' }],
      total: 1,
    });
    renderPage('/payments?needsAttention=true');
    const provider = await screen.findByTestId('payment-row-provider:7');
    expect(lastListUrl().searchParams.get('needsAttention')).toBe('true');
    expect(within(provider).getByText('finance.payments.attention.hold_open')).toBeTruthy();
    fireEvent.click(within(provider).getByTestId('row-click-target'));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/sessions/ses_1?tab=payment');
    });
  });

  it('opens a recorded payment on its page', async () => {
    renderPage();
    const ledger = await screen.findByTestId('payment-row-ledger:rpy_1');
    fireEvent.click(within(ledger).getByTestId('row-click-target'));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/payments/received/rpy_1');
    });
  });

  it('opens a credit card payment on its session only with sessions:read', async () => {
    h.permissions.add('sessions:read');
    renderPage();
    const provider = await screen.findByTestId('payment-row-provider:7');
    fireEvent.click(within(provider).getByTestId('row-click-target'));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/sessions/ses_1');
    });
  });

  it('leaves a row it cannot open as plain text', async () => {
    renderPage();
    const provider = await screen.findByTestId('payment-row-provider:7');
    expect(provider.className).not.toContain('cursor-pointer');
    fireEvent.click(within(provider).getByTestId('row-click-target'));
    expect(screen.getByTestId('location').textContent).toBe('/payments');
  });

  it('sends the unassigned filter of a Dashboard link to the API', async () => {
    renderPage('/payments?unassigned=true');
    await screen.findByTestId('payment-row-ledger:rpy_1');
    expect(lastListUrl().searchParams.get('unassigned')).toBe('true');
    expect(
      screen.getAllByLabelText<HTMLInputElement>('finance.payments.filters.unassigned')[0]?.checked,
    ).toBe(true);
  });

  it('keeps every filter in the URL and sends it to the API', async () => {
    renderPage('/payments?status=captured');
    await screen.findByTestId('payment-row-ledger:rpy_1');
    const [source] = screen.getAllByLabelText('finance.payments.filters.source');
    if (source == null) throw new Error('no source filter');
    // The refunds have no captured state: the status filter is cleared with the change.
    fireEvent.change(source, { target: { value: 'refund' } });
    await waitFor(() => {
      expect(lastListUrl().searchParams.get('source')).toBe('refund');
    });
    expect(lastListUrl().searchParams.get('status')).toBeNull();
    expect(screen.getByTestId('location').textContent).not.toContain('status=');
    const [method] = screen.getAllByLabelText('finance.payments.filters.method');
    if (method == null) throw new Error('no method filter');
    fireEvent.change(method, { target: { value: 'cash' } });
    const [unassigned] = screen.getAllByLabelText('finance.payments.filters.unassigned');
    if (unassigned == null) throw new Error('no unassigned filter');
    fireEvent.click(unassigned);
    await waitFor(() => {
      expect(lastListUrl().searchParams.get('unassigned')).toBe('true');
    });
    expect(lastListUrl().searchParams.get('method')).toBe('cash');
    expect(screen.getByTestId('location').textContent).toContain('source=refund');
    expect(screen.getByTestId('location').textContent).toContain('unassigned=true');
  });

  it('sorts on the server by a column', async () => {
    renderPage();
    await screen.findByTestId('payment-row-ledger:rpy_1');
    fireEvent.click(screen.getByRole('button', { name: /finance\.payments\.columns\.amount/ }));
    await waitFor(() => {
      expect(lastListUrl().searchParams.get('sort')).toBe('amountCents');
    });
    expect(lastListUrl().searchParams.get('order')).toBe('asc');
  });

  it('shows Record Payment only with payments:write and access to every site', async () => {
    renderPage();
    await screen.findByTestId('payment-row-ledger:rpy_1');
    expect(screen.queryByRole('button', { name: 'finance.payments.recordPayment' })).toBeNull();
    cleanup();
    h.permissions.add('payments:write');
    h.allSites = false;
    renderPage();
    await screen.findByTestId('payment-row-ledger:rpy_1');
    expect(screen.queryByRole('button', { name: 'finance.payments.recordPayment' })).toBeNull();
    cleanup();
    h.allSites = true;
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'finance.payments.recordPayment' }));
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/payments/received/new');
    });
  });

  it('says when no payment matches the filters', async () => {
    h.get.mockResolvedValue({ data: [], total: 0 });
    renderPage('/payments?source=ledger');
    expect(await screen.findByText('finance.payments.noMatches')).toBeTruthy();
  });

  it('shows the load error with Retry', async () => {
    h.get.mockRejectedValue(new Error('down'));
    renderPage();
    expect(await screen.findByTestId('error-state')).toBeTruthy();
  });
});

describe('paymentRowTarget', () => {
  const none = (): boolean => false;
  const all = (): boolean => true;
  const onlyPayments = (path: string): boolean => path.startsWith('/payments/');
  const onlyInvoices = (path: string): boolean => path.startsWith('/invoices/');

  it('opens a recorded refund on its payment', () => {
    const recorded = row({
      id: 'refund:recorded:rpy_2',
      source: 'refund',
      receivedPaymentId: 'rpy_2',
    });
    expect(paymentRowTarget(recorded, onlyPayments)).toBe('/payments/received/rpy_2');
    expect(paymentRowTarget(recorded, none)).toBeNull();
  });

  it('opens a fee payment on its reservation, then its invoice, as permissions allow', () => {
    const fee = row({
      source: 'provider',
      receivedPaymentId: null,
      reservationId: 'rsv_1',
      invoiceId: 'inv_9',
    });
    expect(paymentRowTarget(fee, all)).toBe('/reservations/rsv_1');
    expect(paymentRowTarget(fee, onlyInvoices)).toBe('/invoices/inv_9');
    expect(paymentRowTarget(fee, none)).toBeNull();
  });

  it('opens a provider refund on its invoice when it has no session', () => {
    expect(paymentRowTarget(REFUND, all)).toBe('/invoices/inv_1');
  });
});
