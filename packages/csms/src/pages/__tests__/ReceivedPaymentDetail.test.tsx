// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router';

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
    allSites: true,
    toast: vi.fn(),
    invalidated: [] as unknown[],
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
  useHasCompanyWidePermission: (permission: string) => h.allSites && h.permissions.has(permission),
}));
vi.mock('@/lib/timezone', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/timezone')>()),
  useUserTimezone: () => 'UTC',
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock('@/components/EntityHistoryTab', () => ({
  EntityHistoryTab: ({ entityType, entityId }: { entityType: string; entityId: string }) => (
    <div data-testid="history">{`${entityType}:${entityId}`}</div>
  ),
}));
vi.mock('@/components/entity-nav-buttons', () => ({ EntityNavButtons: () => null }));
vi.mock('@/components/payments/invoice-combobox', () => ({
  InvoiceCombobox: ({ onChange }: { onChange: (id: string, item: unknown) => void }) => (
    <button
      type="button"
      onClick={() => {
        onChange('inv_2', {
          id: 'inv_2',
          invoiceNumber: 'INV-2',
          currency: 'EUR',
          outstandingCents: 400,
        });
      }}
    >
      pick invoice
    </button>
  ),
}));

import { ReceivedPaymentDetail, ledgerStatus } from '../ReceivedPaymentDetail';
import type { ReceivedPaymentDetail as Payment } from '@/components/payments/received-payment-types';
import { useAuth } from '@/lib/auth';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function payment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 'rpy_1',
    currency: 'EUR',
    amountCents: 3000,
    allocatedCents: 2000,
    remainderCents: 600,
    receivedAt: '2026-06-01T10:00:00.000Z',
    method: 'bank_transfer',
    reference: 'SEPA 42',
    note: 'From the fleet office',
    payerDriverId: null,
    payerFleetId: 'flt_1',
    payerName: 'Northwind',
    refundedCents: 400,
    reversedAt: null,
    reversedReason: null,
    createdAt: '2026-06-01T10:05:00.000Z',
    refunds: [
      {
        id: 21,
        amountCents: 300,
        refundedAt: '2026-06-02T10:00:00.000Z',
        reference: 'RF-1',
        recordedByName: 'Ana Finance',
      },
      {
        id: 22,
        amountCents: 100,
        refundedAt: '2026-07-05T10:00:00.000Z',
        reference: 'RF-2',
        recordedByName: null,
      },
    ],
    allocations: [
      {
        id: 11,
        invoiceId: 'inv_1',
        invoiceNumber: 'INV-1',
        amountCents: 2000,
        releasedAt: null,
        releasedReason: null,
        createdAt: '2026-06-01T10:05:00.000Z',
      },
      {
        id: 12,
        invoiceId: 'inv_9',
        invoiceNumber: 'INV-9',
        amountCents: 500,
        releasedAt: '2026-06-01T11:00:00.000Z',
        releasedReason: 'Wrong invoice',
        createdAt: '2026-06-01T10:06:00.000Z',
      },
    ],
    ...overrides,
  };
}

function renderPage(data: Payment = payment()): QueryClient {
  // The links read the signed-in user's access from the auth store.
  useAuth.setState({ permissions: [...h.permissions], hasAllSiteAccess: h.allSites });
  h.get.mockResolvedValue(data);
  window.history.replaceState(null, '', '/payments/received/rpy_1');
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = queryClient.invalidateQueries.bind(queryClient);
  vi.spyOn(queryClient, 'invalidateQueries').mockImplementation((filters) => {
    h.invalidated.push(filters?.queryKey);
    return invalidate(filters);
  });
  render(
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/payments/received/:id" element={<ReceivedPaymentDetail />} />
          <Route path="*" element={<div>other page</div>} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>,
  );
  return queryClient;
}

/** The confirm button of the open dialog (its label repeats the header action). */
function confirm(label: string): void {
  const dialog = screen.getByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: label }));
}

beforeEach(() => {
  h.permissions = new Set(['payments:write', 'invoices:read', 'fleets:read', 'audit:read']);
  h.allSites = true;
  h.invalidated = [];
  h.post.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Received payment page', () => {
  it('shows the amounts, the payer and the state', async () => {
    renderPage();
    expect(await screen.findByTestId('payment-amount')).toBeTruthy();
    expect(screen.getByTestId('payment-amount').textContent).toContain('30.00');
    expect(screen.getByTestId('payment-allocated').textContent).toContain('20.00');
    expect(screen.getByTestId('payment-refunded').textContent).toContain('4.00');
    expect(screen.getByTestId('payment-remainder').textContent).toContain('6.00');
    expect(screen.getByRole('link', { name: 'Northwind' }).getAttribute('href')).toBe(
      '/fleets/flt_1',
    );
    expect(screen.getByText('finance.payments.ledgerStatuses.partially_allocated')).toBeTruthy();
    expect(h.get).toHaveBeenCalledWith('/v1/received-payments/rpy_1');
  });

  it('lists every refund with its own day, reference, amount and recorder (M1)', async () => {
    renderPage();
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'finance.payments.refundsTab' }));
    fireEvent.click(screen.getByRole('tab', { name: 'finance.payments.refundsTab' }));
    const first = (await screen.findByTestId('refund-row-21')).textContent;
    expect(first).toContain('RF-1');
    expect(first).toContain('3.00');
    expect(first).toContain('Ana Finance');
    const second = screen.getByTestId('refund-row-22').textContent;
    expect(second).toContain('RF-2');
    expect(second).toContain('1.00');
  });

  it('says when the payment is not found', async () => {
    const { ApiError } = await import('@/lib/api');
    h.get.mockRejectedValue(
      new ApiError(404, { error: 'Not there', code: 'RECEIVED_PAYMENT_NOT_FOUND' }),
    );
    window.history.replaceState(null, '', '/payments/received/rpy_x');
    render(
      <QueryClientProvider client={new QueryClient()}>
        <BrowserRouter>
          <Routes>
            <Route path="/payments/received/:id" element={<ReceivedPaymentDetail />} />
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Not there')).toBeTruthy();
  });

  it('hides every action without payments:write on every site', async () => {
    h.allSites = false;
    renderPage();
    await screen.findByTestId('payment-amount');
    for (const label of [
      'finance.payments.allocate',
      'finance.payments.refund',
      'finance.payments.reverse',
    ]) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
  });

  it('hides every write action on a provider payment, held or allocated', async () => {
    renderPage(payment({ method: 'provider' }));
    await screen.findByTestId('payment-amount');
    for (const label of [
      'finance.payments.allocate',
      'finance.payments.refund',
      'finance.payments.reverse',
      'finance.payments.release',
    ]) {
      expect(screen.queryByRole('button', { name: label })).toBeNull();
    }
  });

  it('shows a reversed payment with its reason and no action', async () => {
    renderPage(
      payment({
        reversedAt: '2026-06-03T10:00:00.000Z',
        reversedReason: 'Booked twice',
        remainderCents: 0,
        allocatedCents: 0,
      }),
    );
    expect(await screen.findByText('finance.payments.reversedTitle')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'finance.payments.reverse' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'finance.payments.allocate' })).toBeNull();
  });

  it('asks for a reason before it reverses the payment', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'finance.payments.reverse' }));
    confirm('finance.payments.reverse');
    expect(within(screen.getByRole('dialog')).getByText('validation.required')).toBeTruthy();
    expect(h.post).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('finance.payments.reason'), {
      target: { value: 'Booked twice' },
    });
    confirm('finance.payments.reverse');
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledWith('/v1/received-payments/rpy_1/reverse', {
        requestId: expect.stringMatching(UUID) as string,
        reason: 'Booked twice',
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(h.invalidated).toEqual(
      expect.arrayContaining([['received-payments'], ['invoices'], ['finance']]),
    );
  });

  it('records a refund of at most the money still to assign', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'finance.payments.refund' }));
    const amount = screen.getByLabelText<HTMLInputElement>('finance.payments.refundAmount');
    expect(amount.value).toBe('6.00');
    fireEvent.change(amount, { target: { value: '6.01' } });
    confirm('finance.payments.refund');
    expect(screen.getByText('finance.payments.refundOver')).toBeTruthy();
    expect(h.post).not.toHaveBeenCalled();
    fireEvent.change(amount, { target: { value: '2.50' } });
    fireEvent.change(screen.getByLabelText('finance.payments.refundReference'), {
      target: { value: 'RF-2' },
    });
    confirm('finance.payments.refund');
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(1);
    });
    const [url, body] = h.post.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe('/v1/received-payments/rpy_1/refund');
    expect(body).toMatchObject({ amountCents: 250, reference: 'RF-2' });
    expect(body['requestId']).toMatch(UUID);
    expect(typeof body['refundedAt']).toBe('string');
  });

  it('assigns money to an invoice, at most what the invoice owes', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'finance.payments.allocate' }));
    fireEvent.click(screen.getByRole('button', { name: 'pick invoice' }));
    const amount = screen.getByLabelText<HTMLInputElement>('finance.payments.allocationAmount');
    expect(amount.value).toBe('4.00');
    fireEvent.change(amount, { target: { value: '4.01' } });
    confirm('finance.payments.allocate');
    expect(screen.getByText('finance.payments.allocationOverOutstanding')).toBeTruthy();
    fireEvent.change(amount, { target: { value: '4' } });
    confirm('finance.payments.allocate');
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledWith('/v1/received-payments/rpy_1/allocations', {
        requestId: expect.stringMatching(UUID) as string,
        allocations: [{ invoiceId: 'inv_2', amountCents: 400 }],
      });
    });
  });

  it('releases an active allocation with a reason', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: 'finance.payments.allocationsTab' }));
    fireEvent.click(screen.getByRole('button', { name: 'finance.payments.release' }));
    const options = Array.from(
      screen.getByLabelText<HTMLSelectElement>('finance.payments.releaseAllocation').options,
    ).map((o) => o.value);
    // A released allocation cannot be released again.
    expect(options).toEqual(['11']);
    fireEvent.change(screen.getByLabelText('finance.payments.reason'), {
      target: { value: 'Paid the wrong invoice' },
    });
    confirm('finance.payments.release');
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledWith('/v1/received-payments/rpy_1/allocations/11/release', {
        requestId: expect.stringMatching(UUID) as string,
        reason: 'Paid the wrong invoice',
      });
    });
  });

  it('repeats the request id of a dialog on a retry, and a new opening gets a new one', async () => {
    const { ApiError } = await import('@/lib/api');
    h.post.mockRejectedValueOnce(new ApiError(504, null));
    renderPage();
    const bodies = (): Array<Record<string, unknown>> =>
      h.post.mock.calls.map((call) => call[1] as Record<string, unknown>);
    for (const action of ['refund', 'reverse'] as const) {
      fireEvent.click(await screen.findByRole('button', { name: `finance.payments.${action}` }));
      if (action === 'reverse') {
        fireEvent.change(screen.getByLabelText('finance.payments.reason'), {
          target: { value: 'Booked twice' },
        });
      }
      confirm(`finance.payments.${action}`);
      await waitFor(() => {
        expect(h.post).toHaveBeenCalled();
      });
      if (action === 'refund') {
        // The first attempt failed: the dialog stays open and the retry repeats the id.
        confirm('finance.payments.refund');
        await waitFor(() => {
          expect(h.post).toHaveBeenCalledTimes(2);
        });
        await waitFor(() => {
          expect(screen.queryByRole('dialog')).toBeNull();
        });
      }
    }
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(3);
    });
    const [first, retry, other] = bodies();
    expect(first?.['requestId']).toMatch(UUID);
    expect(retry?.['requestId']).toBe(first?.['requestId']);
    expect(other?.['requestId']).toMatch(UUID);
    expect(other?.['requestId']).not.toBe(first?.['requestId']);
  });

  /** The API as it answers after somebody else changed the payment and invoice inv_2. */
  function changedMeanwhile(remainderCents: number, invoicePaidCents: number): void {
    h.get.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/v1/invoices/inv_2'
          ? {
              invoice: {
                status: invoicePaidCents < 400 ? 'issued' : 'paid',
                kind: 'invoice',
                totalCents: 400,
                amountPaidCents: invoicePaidCents,
                dueAt: null,
              },
            }
          : payment({ remainderCents }),
      ),
    );
  }

  async function refusedAllocation(
    code: string,
    remainderCents: number,
    paid: number,
  ): Promise<void> {
    const { ApiError } = await import('@/lib/api');
    h.post.mockRejectedValue(new ApiError(409, { code }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'finance.payments.allocate' }));
    fireEvent.click(screen.getByRole('button', { name: 'pick invoice' }));
    changedMeanwhile(remainderCents, paid);
    confirm('finance.payments.allocate');
  }

  it('shows what the invoice owes now when somebody else paid a part of it', async () => {
    await refusedAllocation('INVOICE_PAYMENT_EXCEEDS_OUTSTANDING', 600, 100);
    expect(await screen.findByText('finance.payments.allocationOverOutstanding')).toBeTruthy();
    expect(screen.queryByText('finance.payments.invoiceChanged')).toBeNull();
    fireEvent.change(screen.getByLabelText('finance.payments.allocationAmount'), {
      target: { value: '3' },
    });
    expect(screen.queryByText('finance.payments.allocationOverOutstanding')).toBeNull();
    confirm('finance.payments.allocate');
    await waitFor(() => {
      expect(h.post).toHaveBeenLastCalledWith(
        '/v1/received-payments/rpy_1/allocations',
        expect.objectContaining({ allocations: [{ invoiceId: 'inv_2', amountCents: 300 }] }),
      );
    });
  });

  it('asks for another invoice when somebody else paid all of it', async () => {
    await refusedAllocation('INVOICE_NOT_PAYABLE', 600, 400);
    expect(await screen.findByText('finance.payments.invoiceChanged')).toBeTruthy();
    confirm('finance.payments.allocate');
    expect(h.post).toHaveBeenCalledTimes(1);
  });

  it('says that nothing is left once somebody else assigned the money', async () => {
    await refusedAllocation('PAYMENT_ALLOCATION_EXCEEDS_REMAINDER', 0, 0);
    expect(await screen.findByText('finance.payments.nothingLeft')).toBeTruthy();
    expect(
      within(screen.getByRole('dialog')).queryByRole('button', {
        name: 'finance.payments.allocate',
      }),
    ).toBeNull();
  });

  it('shows what is left to refund after a refusal, and says when it is nothing', async () => {
    const { ApiError } = await import('@/lib/api');
    h.post.mockRejectedValue(new ApiError(409, { code: 'PAYMENT_REFUND_EXCEEDS_REMAINDER' }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'finance.payments.refund' }));
    changedMeanwhile(200, 0);
    confirm('finance.payments.refund');
    expect(await screen.findByText('finance.payments.refundOver')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('finance.payments.refundAmount'), {
      target: { value: '2' },
    });
    changedMeanwhile(0, 0);
    confirm('finance.payments.refund');
    expect(await screen.findByText('finance.payments.nothingLeft')).toBeTruthy();
  });

  it('says that nothing is left once somebody else reversed the payment', async () => {
    const { ApiError } = await import('@/lib/api');
    h.post.mockRejectedValue(new ApiError(409, { code: 'PAYMENT_ALREADY_REVERSED' }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'finance.payments.refund' }));
    h.get.mockResolvedValue(
      payment({ reversedAt: '2026-06-03T10:00:00.000Z', reversedReason: 'Booked twice' }),
    );
    confirm('finance.payments.refund');
    expect(await screen.findByText('finance.payments.nothingLeft')).toBeTruthy();
  });

  it('keeps the request as it is after a lost answer', async () => {
    const { ApiError } = await import('@/lib/api');
    h.post.mockRejectedValue(new ApiError(504, null));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'finance.payments.refund' }));
    h.get.mockClear();
    confirm('finance.payments.refund');
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalled();
    });
    expect(h.get).not.toHaveBeenCalledWith('/v1/received-payments/rpy_1');
  });

  it('repeats a refund whose answer was lost, also when less is left by then', async () => {
    const { ApiError } = await import('@/lib/api');
    h.post.mockRejectedValueOnce(new ApiError(504, null)).mockResolvedValue({});
    const client = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'finance.payments.refund' }));
    confirm('finance.payments.refund');
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalled();
    });
    // The refund was saved: another tab or the event of the change reads the payment again.
    changedMeanwhile(100, 0);
    await client.refetchQueries();
    expect(screen.queryByText('finance.payments.refundOver')).toBeNull();
    confirm('finance.payments.refund');
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(2);
    });
    expect(h.post.mock.calls[1]).toEqual(h.post.mock.calls[0]);
  });

  it('says that the change may be saved when nothing is left after a lost answer', async () => {
    const { ApiError } = await import('@/lib/api');
    h.post
      .mockRejectedValueOnce(new ApiError(504, null))
      .mockRejectedValue(new ApiError(409, { code: 'PAYMENT_REQUEST_ID_REUSED' }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'finance.payments.allocate' }));
    fireEvent.click(screen.getByRole('button', { name: 'pick invoice' }));
    confirm('finance.payments.allocate');
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledTimes(1);
    });
    fireEvent.change(screen.getByLabelText('finance.payments.allocationAmount'), {
      target: { value: '3' },
    });
    changedMeanwhile(0, 400);
    confirm('finance.payments.allocate');
    expect(await screen.findByText('finance.payments.maybeSaved')).toBeTruthy();
    expect(h.toast).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'finance.payments.firstTrySaved' }),
    );
  });

  it('names an invoice that got money of this payment meanwhile', async () => {
    const { ApiError } = await import('@/lib/api');
    h.post.mockRejectedValue(new ApiError(409, { code: 'PAYMENT_ALLOCATION_EXISTS' }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'finance.payments.allocate' }));
    fireEvent.click(screen.getByRole('button', { name: 'pick invoice' }));
    const now = payment({ remainderCents: 300 });
    now.allocations = now.allocations.map((a) => (a.id === 11 ? { ...a, invoiceId: 'inv_2' } : a));
    h.get.mockImplementation((url: string) =>
      url === '/v1/invoices/inv_2' ? Promise.reject(new Error('down')) : Promise.resolve(now),
    );
    confirm('finance.payments.allocate');
    expect(await screen.findByText('errors.PAYMENT_ALLOCATION_EXISTS')).toBeTruthy();
    confirm('finance.payments.allocate');
    expect(h.post).toHaveBeenCalledTimes(1);
  });

  it('closes the dialog and reads the payment again when somebody else released it', async () => {
    const { ApiError } = await import('@/lib/api');
    h.post.mockRejectedValue(new ApiError(409, { code: 'PAYMENT_ALLOCATION_ALREADY_RELEASED' }));
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: 'finance.payments.allocationsTab' }));
    fireEvent.click(screen.getByRole('button', { name: 'finance.payments.release' }));
    fireEvent.change(screen.getByLabelText('finance.payments.reason'), {
      target: { value: 'Twice' },
    });
    confirm('finance.payments.release');
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(h.invalidated).toContainEqual(['received-payments']);
  });

  it('closes the dialog and reads the payment again when somebody else reversed it', async () => {
    const { ApiError } = await import('@/lib/api');
    h.post.mockRejectedValue(new ApiError(409, { code: 'PAYMENT_ALREADY_REVERSED' }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'finance.payments.reverse' }));
    fireEvent.change(screen.getByLabelText('finance.payments.reason'), {
      target: { value: 'Twice' },
    });
    confirm('finance.payments.reverse');
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(h.invalidated).toContainEqual(['received-payments']);
  });

  it('lists the allocations with their invoices and states', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: 'finance.payments.allocationsTab' }));
    const active = screen.getByTestId('allocation-row-11');
    expect(within(active).getByText('INV-1')).toBeTruthy();
    expect(within(active).getByText('invoices.allocationStates.assigned')).toBeTruthy();
    const released = screen.getByTestId('allocation-row-12');
    expect(within(released).getByText('Wrong invoice')).toBeTruthy();
    expect(within(released).getByText('invoices.allocationStates.released')).toBeTruthy();
  });

  it('shows the History tab with audit:read for this payment', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: 'audit.history' }));
    expect(screen.getByTestId('history').textContent).toBe('received_payment:rpy_1');
    cleanup();
    h.permissions.delete('audit:read');
    renderPage();
    await screen.findByTestId('payment-amount');
    expect(screen.queryByRole('tab', { name: 'audit.history' })).toBeNull();
  });
});

describe('ledgerStatus', () => {
  it('names each ledger state', () => {
    expect(ledgerStatus(payment({ reversedAt: '2026-01-01T00:00:00Z' }))).toBe('reversed');
    expect(ledgerStatus(payment({ allocatedCents: 0, remainderCents: 10 }))).toBe('unallocated');
    expect(ledgerStatus(payment({ method: 'provider', allocatedCents: 0 }))).toBe('held');
    expect(ledgerStatus(payment({ method: 'provider', remainderCents: 0 }))).toBe('allocated');
    expect(ledgerStatus(payment())).toBe('partially_allocated');
    expect(ledgerStatus(payment({ remainderCents: 0 }))).toBe('allocated');
    expect(ledgerStatus(payment({ remainderCents: 0, allocatedCents: 0 }))).toBe('refunded');
  });
});
