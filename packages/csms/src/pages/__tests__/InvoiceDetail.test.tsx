// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const h = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  permissions: new Set<string>(),
  toast: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get, post: h.post, patch: h.patch },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (permission: string) => h.permissions.has(permission),
    useIsFleetUser: () => h.permissions.has('fleet-user'),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string, zone: string) => (zone === 'UTC' ? value : `${value} in ${zone}`),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock('@/components/EntityHistoryTab', () => ({
  EntityHistoryTab: ({ entityId }: { entityId: string }) => (
    <div data-testid="entity-history">{entityId}</div>
  ),
}));
vi.mock('@/components/entity-nav-buttons', () => ({ EntityNavButtons: () => null }));
const printMock = vi.hoisted(() => ({ printPdf: vi.fn() }));
vi.mock('@/lib/print-pdf', () => printMock);

import { ApiError } from '@/lib/api';
import { InvoiceDetail } from '../InvoiceDetail';
import { FINANCE_DEFAULTS } from '@evtivity/lib/permissions';

function invoice(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'inv_1',
    invoiceNumber: 'INV-202606-0042',
    driverId: 'drv_1',
    status: 'issued',
    kind: 'invoice',
    creditedInvoiceId: null,
    creditReason: null,
    issuedAt: '2026-06-01T10:00:00.000Z',
    dueAt: '2026-07-01T10:00:00.000Z',
    paidAt: null,
    paymentReference: null,
    currency: 'EUR',
    subtotalCents: 1000,
    taxCents: 190,
    totalCents: 1190,
    metadata: null,
    createdAt: '2026-06-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
    ...overrides,
  };
}

function detail(
  overrides: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    invoice: invoice(overrides),
    lineItems: [],
    driver: null,
    taxBreakdown: [],
    creditedInvoice: null,
    creditNote: null,
    ...extra,
  };
}

function renderPage(id = 'inv_1'): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/invoices/${id}`]}>
        <Routes>
          <Route path="/invoices/:id" element={<InvoiceDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function mockInvoice(data: Record<string, unknown>, payments: unknown[] = []): void {
  h.get.mockImplementation((path: string) => {
    if (path.endsWith('/payments')) return Promise.resolve(payments);
    if (path.endsWith('/refunds')) return Promise.resolve([]);
    return path.startsWith('/v1/invoices/') ? Promise.resolve(data) : Promise.resolve({});
  });
}

beforeEach(() => {
  h.permissions = new Set([
    'payments:read',
    'payments:write',
    'invoices:read',
    'invoices:write',
    'creditNotes:read',
    'creditNotes:write',
  ]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('InvoiceDetail dates', () => {
  it('shows the issue and due day of the company, not of the user', async () => {
    h.get.mockImplementation((path: string) => {
      if (path === '/v1/portal/branding') return Promise.resolve({ timezone: 'Asia/Tokyo' });
      if (path.endsWith('/payments') || path.endsWith('/refunds')) return Promise.resolve([]);
      return Promise.resolve(path.startsWith('/v1/invoices/') ? detail({}) : {});
    });
    renderPage();
    expect(await screen.findByText('2026-06-01T10:00:00.000Z in Asia/Tokyo')).toBeTruthy();
    expect(screen.getByText('2026-07-01T10:00:00.000Z in Asia/Tokyo')).toBeTruthy();
  });
});

describe('InvoiceDetail payments (discussion 80)', () => {
  it('shows the payment state by name and the outstanding amount', async () => {
    mockInvoice(detail({ amountPaidCents: 500, dueAt: '2026-07-01T10:00:00.000Z' }));
    renderPage();
    const badge = await screen.findByTestId('payment-state-badge');
    expect(badge.textContent).toBe('finance.paymentStates.overdue');
    expect(screen.getByTestId('invoice-outstanding').textContent).toContain('6.90');
  });

  it('shows no payment state on a credit note', async () => {
    mockInvoice(detail({ kind: 'credit_note', totalCents: -1190 }));
    renderPage();
    await screen.findAllByText('INV-202606-0042');
    expect(screen.queryByTestId('payment-state-badge')).toBeNull();
    expect(screen.queryByTestId('invoice-outstanding')).toBeNull();
    expect(screen.queryByTestId('invoice-payments-card')).toBeNull();
  });

  it('offers Record Payment beside Mark Paid while money is owed, with payments:write', async () => {
    mockInvoice(detail({ amountPaidCents: 500 }));
    renderPage();
    expect(await screen.findByText('invoices.recordPayment')).toBeDefined();
    expect(screen.getByText('invoices.markPaid')).toBeDefined();
    cleanup();

    h.permissions = new Set(['invoices:read', 'payments:read']);
    mockInvoice(detail({ amountPaidCents: 500 }));
    renderPage();
    await screen.findAllByText('INV-202606-0042');
    expect(screen.queryByText('invoices.recordPayment')).toBeNull();
    cleanup();

    h.permissions = new Set(['invoices:read', 'payments:write']);
    mockInvoice(detail({ status: 'paid', amountPaidCents: 1190 }));
    renderPage();
    await screen.findAllByText('INV-202606-0042');
    expect(screen.queryByText('invoices.recordPayment')).toBeNull();
  });

  it('opens the Record Payment dialog with the outstanding amount', async () => {
    mockInvoice(detail({ amountPaidCents: 500 }));
    renderPage();
    fireEvent.click(await screen.findByText('invoices.recordPayment'));
    const amount = await screen.findByLabelText<HTMLInputElement>(/invoices\.paymentAmount/);
    expect(amount.value).toBe('6.90');
  });

  it('lists the payments of the invoice with payments:read only', async () => {
    mockInvoice(detail(), []);
    renderPage();
    expect(await screen.findByTestId('invoice-payments-card')).toBeDefined();
    expect(h.get).toHaveBeenCalledWith('/v1/invoices/inv_1/payments');
    cleanup();
    vi.clearAllMocks();

    h.permissions = new Set(['invoices:read']);
    mockInvoice(detail());
    renderPage();
    await screen.findAllByText('INV-202606-0042');
    expect(screen.queryByTestId('invoice-payments-card')).toBeNull();
    expect(h.get).not.toHaveBeenCalledWith('/v1/invoices/inv_1/payments');
  });

  it('shows a Finance Manager no station link, and opens the billed session and the driver', async () => {
    h.permissions = new Set(FINANCE_DEFAULTS);
    mockInvoice(
      detail(
        {},
        {
          lineItems: [
            {
              id: 1,
              invoiceId: 'inv_1',
              sessionId: 'ses_1',
              sessionStationOcppId: 'CP-001',
              sessionStartedAt: '2026-06-01T08:00:00.000Z',
              sessionEnergyWh: 12000,
              description: 'Energy',
              quantity: '12',
              unitPriceCents: 50,
              totalCents: 600,
              taxCents: 114,
              taxRate: '0.19',
              metadata: { kind: 'energy' },
              createdAt: '2026-06-01T10:00:00.000Z',
            },
          ],
        },
      ),
    );
    renderPage();
    const row = await screen.findByTestId('billed-session-row-ses_1');
    expect(within(row).getByText('CP-001').closest('a')).toBeNull();
    expect(row.className).toContain('cursor-pointer');
    const hrefs = screen.queryAllByRole('link').map((a) => a.getAttribute('href') ?? '');
    expect(hrefs.some((href) => href.startsWith('/stations/'))).toBe(false);
    expect(hrefs).toContain('/drivers/drv_1');
  });

  it('lists the billed sessions with sessions:read, never to a fleet user', async () => {
    const lineItems = [
      {
        id: 1,
        invoiceId: 'inv_1',
        sessionId: 'ses_1',
        sessionStationOcppId: 'CP-001',
        sessionStartedAt: '2026-06-01T08:00:00.000Z',
        sessionEnergyWh: 12000,
        description: 'Energy',
        quantity: '12',
        unitPriceCents: 50,
        totalCents: 600,
        taxCents: 114,
        taxRate: '0.19',
        metadata: { kind: 'energy' },
        createdAt: '2026-06-01T10:00:00.000Z',
      },
    ];
    h.permissions.add('sessions:read');
    mockInvoice(detail({}, { lineItems }));
    renderPage();
    expect(await screen.findByTestId('billed-session-row-ses_1')).toBeDefined();
    cleanup();

    h.permissions = new Set(['invoices:read', 'payments:read', 'sessions:read', 'fleet-user']);
    mockInvoice(detail({}, { lineItems }));
    renderPage();
    await screen.findAllByText('INV-202606-0042');
    expect(screen.queryByTestId('billed-sessions-card')).toBeNull();
    expect(screen.queryByTestId('invoice-payments-card')).toBeNull();
  });
});

describe('InvoiceDetail', () => {
  it('keeps the history section closed until the operator opens it', async () => {
    h.permissions = new Set(['invoices:read', 'audit:read']);
    mockInvoice(detail());
    renderPage();

    const toggle = await screen.findByRole('button', { name: /audit\.history/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('invoices.historyDescription')).toBeDefined();
    expect(screen.queryByTestId('entity-history')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('entity-history').textContent).toBe('inv_1');

    fireEvent.click(toggle);
    expect(screen.queryByTestId('entity-history')).toBeNull();
  });

  it('hides the history section without audit:read', async () => {
    mockInvoice(detail());
    renderPage();

    expect(await screen.findByText('invoices.markPaid')).toBeDefined();
    expect(screen.queryByRole('button', { name: /audit\.history/ })).toBeNull();
  });

  it('gives the header actions 44 px touch targets that wrap on small screens', async () => {
    mockInvoice(detail());
    renderPage();

    await screen.findByText('invoices.markPaid');
    const actions = screen.getByTestId('invoice-actions');
    expect(screen.getByTestId('detail-page-actions').className).toContain('flex-wrap');
    for (const button of Array.from(actions.querySelectorAll('button'))) {
      expect(button.className).toContain('h-11');
      expect(button.className).toContain('sm:h-10');
    }
  });

  it('shows a discounted line at its list net with the discount under it, and the discount totals', async () => {
    const line = (id: number, extra: Record<string, unknown>): Record<string, unknown> => ({
      id,
      invoiceId: 'inv_1',
      sessionId: null,
      description: 'Charging session',
      quantity: '1',
      unitPriceCents: 1000,
      taxCents: 0,
      taxRate: '0.19',
      metadata: null,
      createdAt: '2026-06-01T10:00:00.000Z',
      ...extra,
    });
    mockInvoice(
      detail(
        { subtotalCents: 1400 },
        {
          lineItems: [
            line(1, {
              // As stored: the net after the discount.
              unitPriceCents: 900,
              totalCents: 900,
              listNetCents: 1000,
              discountCents: 100,
              discountKind: 'percent',
              discountLabel: 'Fleet rate',
            }),
            line(2, { totalCents: 500, listNetCents: null, discountCents: 0 }),
          ],
        },
      ),
    );
    renderPage();

    const discountRows = await screen.findAllByTestId('invoice-line-discount');
    expect(discountRows).toHaveLength(1);
    expect(discountRows[0]?.textContent).toContain('invoices.discountRow');
    expect(discountRows[0]?.textContent).toMatch(/-.*1\.00/);
    // The unit price is the one before the discount, like the amount and the PDF (E5).
    const cells = [...(screen.getAllByTestId('invoice-line')[0]?.querySelectorAll('td') ?? [])].map(
      (cell) => cell.textContent,
    );
    expect(cells[3]).toBe(cells[5]);
    const lines = screen.getAllByTestId('invoice-line');
    expect(lines[0]?.textContent).toMatch(/10\.00/);
    const totals = screen.getByTestId('invoice-totals-mobile');
    expect(totals.textContent).toContain('invoices.listSubtotal');
    expect(totals.textContent).toMatch(/15\.00/);
    expect(totals.textContent).toContain('invoices.discountsTotal');
  });

  it('shows no discount rows on an invoice without discounts', async () => {
    mockInvoice(detail());
    renderPage();
    const totals = await screen.findByTestId('invoice-totals-mobile');
    expect(totals.textContent).not.toContain('invoices.listSubtotal');
    expect(screen.queryByTestId('invoice-line-discount')).toBeNull();
  });

  it('repeats the totals under the line items table for small screens', async () => {
    mockInvoice(detail());
    renderPage();

    const totals = await screen.findByTestId('invoice-totals-mobile');
    expect(totals.className).toContain('sm:hidden');
    expect(totals.textContent).toContain('invoices.subtotalNet');
    expect(totals.textContent).toContain('invoices.total');
  });

  it('offers mark paid and credit note on an issued invoice, and no void', async () => {
    mockInvoice(detail());
    renderPage();

    expect(await screen.findByText('invoices.markPaid')).toBeDefined();
    expect(screen.getByText('invoices.issueCreditNote')).toBeDefined();
    expect(screen.queryByText('invoices.voidInvoice')).toBeNull();
  });

  it('offers a credit note but not mark paid on a paid invoice', async () => {
    mockInvoice(detail({ status: 'paid', paidAt: '2026-06-05T10:00:00.000Z' }));
    renderPage();

    expect(await screen.findByText('invoices.issueCreditNote')).toBeDefined();
    expect(screen.queryByText('invoices.markPaid')).toBeNull();
  });

  it('hides every write action with invoices:read alone', async () => {
    h.permissions = new Set(['invoices:read', 'payments:read']);
    mockInvoice(detail());
    renderPage();

    expect(await screen.findAllByText('INV-202606-0042')).not.toHaveLength(0);
    expect(screen.queryByText('invoices.markPaid')).toBeNull();
    expect(screen.queryByText('invoices.issueCreditNote')).toBeNull();
    expect(screen.queryByText('invoices.voidInvoice')).toBeNull();
  });

  it('ties each action to its own permission (discussion 80)', async () => {
    h.permissions = new Set(['invoices:read', 'payments:write']);
    mockInvoice(detail());
    renderPage();
    expect(await screen.findByText('invoices.markPaid')).toBeDefined();
    expect(screen.queryByText('invoices.issueCreditNote')).toBeNull();
    expect(screen.queryByText('invoices.resend')).toBeNull();
    cleanup();

    h.permissions = new Set(['invoices:read', 'creditNotes:write']);
    mockInvoice(detail());
    renderPage();
    expect(await screen.findByText('invoices.issueCreditNote')).toBeDefined();
    expect(screen.queryByText('invoices.markPaid')).toBeNull();
    cleanup();

    // Never emailed: Send. Emailed before: Resend (E4).
    h.permissions = new Set(['invoices:write']);
    mockInvoice(detail());
    renderPage();
    expect(await screen.findByText('invoices.send')).toBeDefined();
    expect(screen.getByText('invoices.notSent')).toBeDefined();
    cleanup();
    mockInvoice(detail({ sentAt: '2026-06-02T10:00:00.000Z' }));
    renderPage();
    expect(await screen.findByText('invoices.resend')).toBeDefined();
    expect(screen.queryByText('invoices.markPaid')).toBeNull();
    expect(screen.queryByText('invoices.issueCreditNote')).toBeNull();
  });

  it('offers void only on a draft', async () => {
    mockInvoice(detail({ status: 'draft' }));
    renderPage();

    expect(await screen.findByText('invoices.voidInvoice')).toBeDefined();
    expect(screen.queryByText('invoices.issueCreditNote')).toBeNull();
  });

  it('speaks of a credit note when it emails one', async () => {
    h.permissions = new Set(['invoices:write']);
    mockInvoice(detail({ kind: 'credit_note', sentAt: '2026-06-02T10:00:00.000Z' }));
    h.post.mockResolvedValue({ emailed: true });
    renderPage();
    fireEvent.click(await screen.findByText('invoices.resend'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('invoices.resendCreditNote');
    expect(dialog.textContent).not.toContain('invoices.resendInvoice');
    const confirm = screen.getAllByText('invoices.resend');
    fireEvent.click(confirm[confirm.length - 1] as HTMLElement);
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledWith({
        variant: 'success',
        title: 'invoices.resendCreditNoteSuccess',
      });
    });
  });

  it.each([
    ['invoices.print', 'invoices.printFailed'],
    ['invoices.download', 'invoices.pdfDownloadFailed'],
  ])('names what failed without a connection (%s)', async (button, title) => {
    mockInvoice(detail());
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    try {
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: button }));
      await waitFor(() => {
        expect(h.toast).toHaveBeenCalledWith({
          variant: 'destructive',
          title,
          description: 'errors.networkError',
        });
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('requires a reason and issues the credit note with it', async () => {
    mockInvoice(detail());
    h.post.mockResolvedValue({ invoice: { id: 'inv_2' } });
    renderPage();

    fireEvent.click(await screen.findByText('invoices.issueCreditNote'));
    const confirm = await screen.findAllByText('invoices.issueCreditNote');
    // The dialog's confirm button is the last one with the label.
    fireEvent.click(confirm[confirm.length - 1] as HTMLElement);
    expect(await screen.findByText('invoices.creditReasonRequired')).toBeDefined();
    expect(h.post).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('invoices.creditReason'), {
      target: { value: '  Wrong tariff  ' },
    });
    fireEvent.click(confirm[confirm.length - 1] as HTMLElement);

    await waitFor(() => {
      expect(h.post).toHaveBeenCalledWith('/v1/invoices/inv_1/credit-note', {
        reason: 'Wrong tariff',
      });
    });
  });

  it('names the credit note of the other person when somebody credited it first', async () => {
    mockInvoice(detail());
    h.post.mockImplementation(() => {
      mockInvoice(detail({}, { creditNote: { id: 'inv_9', invoiceNumber: 'CN-9' } }));
      return Promise.reject(
        new ApiError(409, {
          error: 'The invoice is already credited',
          code: 'INVOICE_ALREADY_CREDITED',
        }),
      );
    });
    renderPage();
    fireEvent.click(await screen.findByText('invoices.issueCreditNote'));
    fireEvent.change(await screen.findByLabelText('invoices.creditReason'), {
      target: { value: 'Wrong tariff' },
    });
    const confirm = await screen.findAllByText('invoices.issueCreditNote');
    fireEvent.click(confirm[confirm.length - 1] as HTMLElement);
    expect((await screen.findByRole('link', { name: 'CN-9' })).getAttribute('href')).toBe(
      '/invoices/inv_9',
    );
    expect(screen.queryByLabelText('invoices.creditReason')).toBeNull();
  });

  it('marks the invoice paid with the payment date and reference', async () => {
    mockInvoice(detail());
    h.patch.mockResolvedValue(invoice({ status: 'paid' }));
    renderPage();

    fireEvent.click(await screen.findByText('invoices.markPaid'));
    fireEvent.change(await screen.findByLabelText('invoices.paymentDate'), {
      target: { value: '2026-06-05' },
    });
    fireEvent.change(screen.getByLabelText('invoices.paymentReference'), {
      target: { value: 'TX-1' },
    });
    const confirm = screen.getAllByText('invoices.markPaid');
    fireEvent.click(confirm[confirm.length - 1] as HTMLElement);

    await waitFor(() => {
      expect(h.patch).toHaveBeenCalledWith('/v1/invoices/inv_1/paid', {
        paidAt: '2026-06-05T12:00:00.000Z',
        reference: 'TX-1',
      });
    });
  });

  it('says that somebody credited the invoice first, closes the window and shows the new state', async () => {
    mockInvoice(detail());
    h.patch.mockImplementation(() => {
      mockInvoice(detail({ status: 'credited' }));
      return Promise.reject(new ApiError(409, { error: 'Refused', code: 'INVOICE_NOT_ISSUED' }));
    });
    renderPage();
    fireEvent.click(await screen.findByText('invoices.markPaid'));
    await screen.findByLabelText('invoices.paymentDate');
    fireEvent.click(screen.getAllByText('invoices.markPaid').at(-1) as HTMLElement);

    expect(await screen.findByText('invoices.status.credited')).toBeDefined();
    expect(screen.queryByLabelText('invoices.paymentDate')).toBeNull();
    expect(h.toast).toHaveBeenCalledWith({
      variant: 'destructive',
      title: 'Refused',
      description: 'invoices.changedMeanwhile',
    });
  });

  it('keeps the window and what was typed when the server failed', async () => {
    mockInvoice(detail());
    h.patch.mockRejectedValue(new ApiError(500, { error: 'Broken' }));
    renderPage();
    fireEvent.click(await screen.findByText('invoices.markPaid'));
    fireEvent.change(await screen.findByLabelText('invoices.paymentReference'), {
      target: { value: 'TX-1' },
    });
    fireEvent.click(screen.getAllByText('invoices.markPaid').at(-1) as HTMLElement);
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalled();
    });
    expect(h.toast.mock.calls[0]?.[0]).not.toHaveProperty('description');
    expect(screen.getByLabelText<HTMLInputElement>('invoices.paymentReference').value).toBe('TX-1');
  });

  it('refuses a payment day before the issue date instead of moving it (review M3)', async () => {
    mockInvoice(detail());
    renderPage();
    fireEvent.click(await screen.findByText('invoices.markPaid'));
    fireEvent.change(await screen.findByLabelText('invoices.paymentDate'), {
      target: { value: '2026-05-20' },
    });
    const confirm = screen.getAllByText('invoices.markPaid');
    fireEvent.click(confirm[confirm.length - 1] as HTMLElement);
    expect(await screen.findByText('invoices.paidBeforeIssue')).toBeDefined();
    expect(h.patch).not.toHaveBeenCalled();
  });

  it('renders a credit note with the credited invoice and the reason, and no actions', async () => {
    mockInvoice(
      detail(
        {
          id: 'inv_2',
          invoiceNumber: 'CN-202606-0001',
          kind: 'credit_note',
          creditedInvoiceId: 'inv_1',
          creditReason: 'Wrong tariff',
          dueAt: null,
          totalCents: -1190,
        },
        {
          creditedInvoice: {
            id: 'inv_1',
            invoiceNumber: 'INV-202606-0042',
            issuedAt: '2026-06-01T10:00:00.000Z',
            paidAt: '2026-06-05T10:00:00.000Z',
          },
        },
      ),
    );
    renderPage('inv_2');

    expect(await screen.findByText('invoices.creditsInvoice')).toBeDefined();
    const link = screen.getByText('INV-202606-0042').closest('a');
    expect(link?.getAttribute('href')).toBe('/invoices/inv_1');
    expect(screen.getByText('Wrong tariff')).toBeDefined();
    expect(screen.getByText('invoices.creditNotePaidNote')).toBeDefined();
    expect(screen.queryByText('invoices.dueAt')).toBeNull();
    expect(screen.queryByText('invoices.markPaid')).toBeNull();
    expect(screen.queryByText('invoices.issueCreditNote')).toBeNull();
  });

  it('links a credited invoice to its credit note', async () => {
    mockInvoice(
      detail(
        { status: 'credited' },
        {
          creditNote: {
            id: 'inv_2',
            invoiceNumber: 'CN-202606-0001',
            issuedAt: '2026-06-06T10:00:00.000Z',
            paidAt: null,
          },
        },
      ),
    );
    renderPage();

    expect(await screen.findByText('invoices.creditedBy')).toBeDefined();
    const link = screen.getByText('CN-202606-0001').closest('a');
    expect(link?.getAttribute('href')).toBe('/invoices/inv_2');
    expect(screen.getByText('invoices.status.credited')).toBeDefined();
    expect(screen.queryByText('invoices.issueCreditNote')).toBeNull();
  });

  function fleetLine(id: number, driverId: string, driverName: string, totalCents: number) {
    return {
      id,
      invoiceId: 'inv_1',
      sessionId: `ses_${String(id)}`,
      description: 'Charging session',
      quantity: '1',
      unitPriceCents: totalCents,
      totalCents,
      taxCents: 0,
      taxRate: '0',
      metadata: {
        kind: 'session',
        sessionDate: '2026-09-10',
        energyWh: 12000,
        driverId,
        driverName,
        stationName: 'Depot CS-01',
      },
      createdAt: '2026-10-02T10:00:00.000Z',
    };
  }

  function fleetDetail(): Record<string, unknown> {
    return detail(
      {
        driverId: null,
        fleetId: 'flt_1',
        periodStart: '2026-09-01',
        periodEnd: '2026-09-30',
        billTo: {
          name: 'Acme Logistics GmbH',
          street: 'Hafenstr. 1',
          city: 'Hamburg',
          zip: '20457',
          country: 'Germany',
          taxId: 'DE123',
        },
        sentAt: null,
      },
      {
        fleet: { id: 'flt_1', name: 'Acme Logistics' },
        lineItems: [
          fleetLine(1, 'drv_a', 'Anna Berg', 1000),
          fleetLine(2, 'drv_a', 'Anna Berg', 500),
          fleetLine(3, 'drv_z', 'Zoe Ng', 2000),
        ],
      },
    );
  }

  it('shows the bill-to block, fleet and period of a fleet invoice and groups lines by driver', async () => {
    h.permissions.add('fleets:read');
    h.permissions.add('drivers:read');
    mockInvoice(fleetDetail());
    renderPage();

    const billTo = await screen.findByTestId('invoice-bill-to');
    expect(billTo.textContent).toContain('Acme Logistics GmbH');
    expect(billTo.textContent).toContain('20457 Hamburg');
    expect(billTo.textContent).toContain('invoices.taxId');
    expect(screen.getByText('Acme Logistics').closest('a')?.getAttribute('href')).toBe(
      '/fleets/flt_1?tab=billing&sub=invoices',
    );
    expect(screen.getByText('September 2026')).toBeDefined();
    const groups = screen.getAllByTestId('invoice-driver-group');
    expect(groups.map((g) => g.textContent)).toEqual(['Anna Berg', 'Zoe Ng']);
    expect(screen.getAllByText('invoices.driverSubtotal')).toHaveLength(2);
    expect(screen.getByText('€15.00')).toBeDefined();
  });

  it('bands every second line within each driver group', async () => {
    mockInvoice(fleetDetail());
    renderPage();
    await screen.findByTestId('invoice-bill-to');
    const banded = screen
      .getAllByTestId('invoice-line')
      .map((row) => row.className.includes('bg-muted/30'));
    expect(banded).toEqual([false, true, false]);
  });

  it('emails a fleet invoice to the fleet billing contacts', async () => {
    mockInvoice(fleetDetail());
    h.post.mockResolvedValue({ success: true });
    renderPage();

    fireEvent.click(await screen.findByText('invoices.send'));
    expect(await screen.findByText('invoices.confirmSendPdf')).toBeDefined();
    const buttons = screen.getAllByRole('button', { name: 'invoices.send' });
    fireEvent.click(buttons.at(-1) as HTMLElement);
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledWith('/v1/invoices/inv_1/send', {});
    });
  });

  it('opens the mark paid dialog requested from the fleet invoice list', async () => {
    mockInvoice(fleetDetail());
    renderPage('inv_1?action=markPaid');

    expect(await screen.findByText('invoices.markPaidDescription')).toBeDefined();
  });

  it('prints the invoice PDF, the file Download saves, never the page (PR-1)', async () => {
    mockInvoice(detail());
    const fetchMock = vi.fn(() => Promise.resolve(new Response('%PDF-1.7')));
    vi.stubGlobal('fetch', fetchMock);
    const pagePrint = vi.fn();
    vi.stubGlobal('print', pagePrint);
    try {
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'invoices.print' }));
      await waitFor(() => {
        expect(printMock.printPdf).toHaveBeenCalledTimes(1);
      });
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringMatching(/\/v1\/invoices\/inv_1\/pdf$/),
        expect.objectContaining({ credentials: 'include' }),
      );
      const printed = printMock.printPdf.mock.calls[0]?.[0] as Blob;
      expect(await printed.text()).toBe('%PDF-1.7');
      expect(pagePrint).not.toHaveBeenCalled();
      expect(h.get).not.toHaveBeenCalledWith('/v1/invoices/print-logo');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows a failed print and opens no print dialog', async () => {
    mockInvoice(detail());
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: 'nope', code: 'INVOICE_NOT_FOUND' }), {
            status: 404,
          }),
        ),
      ),
    );
    try {
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'invoices.print' }));
      await waitFor(() => {
        expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
      });
      expect(printMock.printPdf).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
