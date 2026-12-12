// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ post: vi.fn(), toast: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { post: h.post },
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: h.toast }) }));

import { ApiError } from '@/lib/api';
import { RecordPaymentDialog, type RecordPaymentInvoice } from '../RecordPaymentDialog';

const INVOICE: RecordPaymentInvoice = {
  id: 'inv_1',
  currency: 'EUR',
  outstandingCents: 1190,
  driverId: 'drv_1',
  fleetId: null,
};

function renderDialog(
  invoice: RecordPaymentInvoice = INVOICE,
  onOpenChange = vi.fn(),
): {
  invalidate: MockInstance<QueryClient['invalidateQueries']>;
  onOpenChange: typeof onOpenChange;
} {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  render(
    <QueryClientProvider client={queryClient}>
      <RecordPaymentDialog invoice={invoice} onOpenChange={onOpenChange} />
    </QueryClientProvider>,
  );
  return { invalidate, onOpenChange };
}

function submit(): void {
  const buttons = screen.getAllByRole('button', { name: 'invoices.recordPayment' });
  fireEvent.click(buttons[buttons.length - 1] as HTMLElement);
}

type Body = Record<string, unknown> & { requestId: string };

function postedBodies(): Body[] {
  return h.post.mock.calls.map((call) => call[1] as Body);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('RecordPaymentDialog', () => {
  it('posts the outstanding amount by default, allocated to this invoice', async () => {
    h.post.mockResolvedValue({ id: 'rpy_1' });
    const { invalidate, onOpenChange } = renderDialog();
    expect(screen.getByLabelText<HTMLInputElement>(/invoices\.paymentAmount/).value).toBe('11.90');
    fireEvent.change(screen.getByLabelText('invoices.paymentReference'), {
      target: { value: '  BANK-77  ' },
    });
    fireEvent.change(screen.getByLabelText('invoices.paymentMethod'), {
      target: { value: 'cash' },
    });
    submit();

    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(1);
    });
    expect(h.post.mock.calls[0]?.[0]).toBe('/v1/received-payments');
    const body = postedBodies()[0];
    expect(body).toMatchObject({
      amountCents: 1190,
      currency: 'EUR',
      method: 'cash',
      reference: 'BANK-77',
      payerDriverId: 'drv_1',
      allocations: [{ invoiceId: 'inv_1', amountCents: 1190 }],
    });
    expect(body?.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(body).not.toHaveProperty('note');
    expect(typeof body?.['receivedAt']).toBe('string');
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
    for (const key of [['invoices'], ['received-payments'], ['finance']]) {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: key });
    }
  });

  it('offers every method a person may record, never the provider', () => {
    renderDialog();
    const options = Array.from(
      screen.getByLabelText<HTMLSelectElement>('invoices.paymentMethod').options,
    ).map((o) => o.value);
    expect(options).toEqual(['bank_transfer', 'cash', 'direct_debit', 'card_external', 'other']);
  });

  it('allocates only what the invoice owes and keeps the rest as credit', async () => {
    h.post.mockResolvedValue({ id: 'rpy_1' });
    renderDialog({ ...INVOICE, fleetId: 'flt_1', driverId: null });
    fireEvent.change(screen.getByLabelText(/invoices\.paymentAmount/), {
      target: { value: '20' },
    });
    expect(screen.getByText('invoices.paymentAmountOverHelp')).toBeDefined();
    submit();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(1);
    });
    expect(postedBodies()[0]).toMatchObject({
      amountCents: 2000,
      payerFleetId: 'flt_1',
      allocations: [{ invoiceId: 'inv_1', amountCents: 1190 }],
    });
  });

  it('refuses an empty amount before posting', async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText(/invoices\.paymentAmount/), { target: { value: '' } });
    submit();
    expect(await screen.findByText('validation.required')).toBeDefined();
    expect(h.post).not.toHaveBeenCalled();
  });

  it('shows the error and retries the same submission with the same request id', async () => {
    h.post
      .mockRejectedValueOnce(
        new ApiError(409, {
          code: 'INVOICE_PAYMENT_EXCEEDS_OUTSTANDING',
          error: 'The amount is above what the invoice still owes',
        }),
      )
      .mockResolvedValueOnce({ id: 'rpy_1' });
    const { onOpenChange } = renderDialog();
    submit();
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledWith({
        variant: 'destructive',
        title: 'The amount is above what the invoice still owes',
      });
    });
    expect(onOpenChange).not.toHaveBeenCalled();

    submit();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(2);
    });
    const [first, second] = postedBodies();
    expect(second?.requestId).toBe(first?.requestId);
  });

  it('starts a new submission with a new request id each time it opens', async () => {
    h.post.mockResolvedValue({ id: 'rpy_1' });
    renderDialog();
    submit();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(1);
    });
    cleanup();
    renderDialog();
    submit();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(2);
    });
    const [first, second] = postedBodies();
    expect(second?.requestId).not.toBe(first?.requestId);
  });
});
