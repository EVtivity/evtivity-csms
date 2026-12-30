// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
    allSites: true,
    toast: vi.fn(),
    comboboxCurrency: [] as string[],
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
vi.mock('@/lib/auth', async (importOriginal) => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    ...(await importOriginal<typeof import('@/lib/auth')>()),
    useHasPermission: (permission: string) => h.permissions.has(permission),
    useHasCompanyWidePermission: (permission: string) =>
      h.allSites && h.permissions.has(permission),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock('@/hooks/use-company-currency', () => ({
  useCompanyCurrency: () => ({ currency: 'EUR', isError: false, refetch: () => undefined }),
}));
vi.mock('@/components/driver-combobox', () => ({
  DriverCombobox: ({ onSelect }: { onSelect: (d: { id: string; name: string }) => void }) => (
    <button
      type="button"
      onClick={() => {
        onSelect({ id: 'drv_1', name: 'Ada Lovelace' });
      }}
    >
      pick driver
    </button>
  ),
}));
vi.mock('@/components/payments/invoice-combobox', () => ({
  InvoiceCombobox: ({
    id,
    currency,
    onChange,
  }: {
    id: string;
    currency: string;
    onChange: (id: string, item: unknown) => void;
  }) => {
    h.comboboxCurrency.push(currency);
    return (
      <button
        type="button"
        data-testid={`${id}-pick`}
        onClick={() => {
          onChange('inv_1', {
            id: 'inv_1',
            invoiceNumber: 'INV-1',
            currency,
            outstandingCents: 1000,
          });
        }}
      >
        pick invoice
      </button>
    );
  },
}));

import { ApiError } from '@/lib/api';
import { ReceivedPaymentNew } from '../ReceivedPaymentNew';

function LocationProbe(): React.JSX.Element {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderPage(): void {
  window.history.replaceState(null, '', '/payments/received/new');
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/payments/received/new" element={<ReceivedPaymentNew />} />
          <Route path="*" element={<div>other page</div>} />
        </Routes>
        <LocationProbe />
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

type Body = Record<string, unknown> & { requestId: string };

function submit(): void {
  fireEvent.click(screen.getByRole('button', { name: 'finance.payments.recordPayment' }));
}

function setAmount(label: string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

beforeEach(() => {
  h.permissions = new Set(['payments:write', 'invoices:read', 'drivers:read']);
  h.allSites = true;
  h.comboboxCurrency = [];
  h.post.mockResolvedValue({ id: 'rpy_1' });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Record Payment page', () => {
  it('sends to the Payments list without payments:write on every site', async () => {
    h.allSites = false;
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/payments');
    });
  });

  it('shows the errors after a submit and posts nothing', () => {
    renderPage();
    submit();
    expect(screen.getByText('validation.required')).toBeTruthy();
    expect(h.post).not.toHaveBeenCalled();
  });

  it('records the payment in the company currency and opens it', async () => {
    renderPage();
    setAmount('finance.payments.amount', '25.50');
    fireEvent.change(screen.getByLabelText('finance.payments.reference'), {
      target: { value: ' SEPA 9 ' },
    });
    fireEvent.change(screen.getByLabelText('finance.payments.method'), {
      target: { value: 'cash' },
    });
    fireEvent.change(screen.getByLabelText('finance.payments.payerType'), {
      target: { value: 'driver' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'pick driver' }));
    submit();
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/payments/received/rpy_1');
    });
    const [url, body] = h.post.mock.calls[0] as [string, Body];
    expect(url).toBe('/v1/received-payments');
    expect(body).toMatchObject({
      amountCents: 2550,
      currency: 'EUR',
      method: 'cash',
      reference: 'SEPA 9',
      payerDriverId: 'drv_1',
    });
    expect(body).not.toHaveProperty('allocations');
    expect(body).not.toHaveProperty('provider');
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps the request id when a failed submission is sent again', async () => {
    h.post.mockRejectedValueOnce(new Error('network down'));
    renderPage();
    setAmount('finance.payments.amount', '10');
    submit();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText('network down')).toBeTruthy();
    submit();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(2);
    });
    const first = (h.post.mock.calls[0] as [string, Body])[1];
    const second = (h.post.mock.calls[1] as [string, Body])[1];
    expect(second).toEqual(first);
  });

  it('never offers the provider method', () => {
    renderPage();
    const options = Array.from(
      screen.getByLabelText<HTMLSelectElement>('finance.payments.method').options,
    ).map((o) => o.value);
    expect(options).not.toContain('provider');
    expect(options).toContain('bank_transfer');
  });

  it('assigns parts to invoices of the payment currency, never above what they owe', async () => {
    renderPage();
    setAmount('finance.payments.amount', '30');
    fireEvent.click(screen.getByRole('button', { name: 'finance.payments.addAllocation' }));
    expect(h.comboboxCurrency.at(-1)).toBe('EUR');
    fireEvent.click(screen.getByTestId('allocation-invoice-1-pick'));
    setAmount('finance.payments.allocationAmount', '10.01');
    submit();
    expect(screen.getByText('finance.payments.allocationOverOutstanding')).toBeTruthy();
    expect(h.post).not.toHaveBeenCalled();
    setAmount('finance.payments.allocationAmount', '10');
    submit();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(1);
    });
    const body = (h.post.mock.calls[0] as [string, Body])[1];
    expect(body['allocations']).toEqual([{ invoiceId: 'inv_1', amountCents: 1000 }]);
  });

  it('shows what an invoice owes now when it was paid meanwhile', async () => {
    h.post.mockRejectedValueOnce(new ApiError(409, { code: 'INVOICE_NOT_PAYABLE' }));
    h.get.mockResolvedValue({
      invoice: {
        status: 'paid',
        kind: 'invoice',
        totalCents: 1000,
        amountPaidCents: 1000,
        dueAt: null,
      },
    });
    renderPage();
    setAmount('finance.payments.amount', '10');
    fireEvent.click(screen.getByRole('button', { name: 'finance.payments.addAllocation' }));
    fireEvent.click(screen.getByTestId('allocation-invoice-1-pick'));
    submit();
    expect(await screen.findByText('finance.payments.invoiceChanged')).toBeTruthy();
    submit();
    expect(h.post).toHaveBeenCalledTimes(1);
  });

  it('says that the own first try may have paid the invoice after a lost answer', async () => {
    h.post
      .mockRejectedValueOnce(new Error('network down'))
      .mockRejectedValueOnce(new ApiError(409, { code: 'PAYMENT_REQUEST_ID_REUSED' }));
    h.get.mockResolvedValue({
      invoice: {
        status: 'paid',
        kind: 'invoice',
        totalCents: 1000,
        amountPaidCents: 1000,
        dueAt: null,
      },
    });
    renderPage();
    setAmount('finance.payments.amount', '10');
    fireEvent.click(screen.getByRole('button', { name: 'finance.payments.addAllocation' }));
    fireEvent.click(screen.getByTestId('allocation-invoice-1-pick'));
    submit();
    expect(await screen.findByText('network down')).toBeTruthy();
    setAmount('finance.payments.reference', 'BANK-78');
    submit();
    expect(await screen.findByText('finance.payments.firstTrySaved')).toBeTruthy();
    expect(await screen.findByText('invoices.maybeRecorded')).toBeTruthy();
    expect(screen.queryByText('finance.payments.invoiceChanged')).toBeNull();
  });

  it('asks to confirm an invoice of another payer and sends the confirmation (review PP-L1)', async () => {
    h.post.mockRejectedValueOnce(new ApiError(409, { code: 'PAYMENT_PAYER_MISMATCH' }));
    renderPage();
    setAmount('finance.payments.amount', '10');
    fireEvent.click(screen.getByRole('button', { name: 'finance.payments.addAllocation' }));
    fireEvent.click(screen.getByTestId('allocation-invoice-1-pick'));
    setAmount('finance.payments.allocationAmount', '10');
    expect(screen.queryByLabelText('finance.payments.confirmOtherPayer')).toBeNull();
    submit();
    const confirm = await screen.findByLabelText('finance.payments.confirmOtherPayer');
    const first = (h.post.mock.calls[0] as [string, Body])[1];
    expect(first).not.toHaveProperty('confirmOtherPayerInvoiceIds');
    fireEvent.click(confirm);
    submit();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(2);
    });
    const second = (h.post.mock.calls[1] as [string, Body])[1];
    expect(second).toMatchObject({
      confirmOtherPayerInvoiceIds: ['inv_1'],
      requestId: first.requestId,
    });
  });

  it('clears the other payer confirmation when the payer or an allocation changes (review PP-L1 of beta.2)', async () => {
    h.post.mockRejectedValue(new ApiError(409, { code: 'PAYMENT_PAYER_MISMATCH' }));
    renderPage();
    setAmount('finance.payments.amount', '20');
    fireEvent.click(screen.getByRole('button', { name: 'finance.payments.addAllocation' }));
    fireEvent.click(screen.getByTestId('allocation-invoice-1-pick'));
    setAmount('finance.payments.allocationAmount', '10');
    const confirmBox = async (): Promise<HTMLInputElement> => {
      submit();
      return screen.findByLabelText<HTMLInputElement>('finance.payments.confirmOtherPayer');
    };

    // A new allocation row drops the confirmation, and removing it again does not bring
    // it back: the next submit carries none.
    fireEvent.click(await confirmBox());
    expect(
      screen.getByLabelText<HTMLInputElement>('finance.payments.confirmOtherPayer').checked,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'finance.payments.addAllocation' }));
    expect(screen.queryByLabelText('finance.payments.confirmOtherPayer')).toBeNull();
    const removeButtons = screen.getAllByRole('button', {
      name: 'finance.payments.removeAllocation',
    });
    fireEvent.click(removeButtons[1] as HTMLElement);
    const posts = h.post.mock.calls.length;
    submit();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(posts + 1);
    });
    const last = (h.post.mock.calls.at(-1) as [string, Body])[1];
    expect(last).not.toHaveProperty('confirmOtherPayerInvoiceIds');

    // So does a new payer.
    fireEvent.click(await screen.findByLabelText('finance.payments.confirmOtherPayer'));
    fireEvent.change(screen.getByLabelText('finance.payments.payerType'), {
      target: { value: 'driver' },
    });
    expect(screen.queryByLabelText('finance.payments.confirmOtherPayer')).toBeNull();
  });

  it('refuses allocations that add up to more than the payment', () => {
    renderPage();
    setAmount('finance.payments.amount', '5');
    fireEvent.click(screen.getByRole('button', { name: 'finance.payments.addAllocation' }));
    fireEvent.click(screen.getByTestId('allocation-invoice-1-pick'));
    setAmount('finance.payments.allocationAmount', '6');
    submit();
    expect(screen.getByText('finance.payments.allocationsOverAmount')).toBeTruthy();
    expect(h.post).not.toHaveBeenCalled();
  });

  it('clears the allocations when the currency changes', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'finance.payments.addAllocation' }));
    expect(screen.getByTestId('allocation-0')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('finance.payments.currency'), {
      target: { value: 'USD' },
    });
    expect(screen.queryByTestId('allocation-0')).toBeNull();
  });

  it('hides the payer and the allocations without the permissions they need', () => {
    h.permissions = new Set(['payments:write']);
    renderPage();
    expect(screen.queryByLabelText('finance.payments.payerType')).toBeNull();
    expect(screen.queryByRole('button', { name: 'finance.payments.addAllocation' })).toBeNull();
  });
});
