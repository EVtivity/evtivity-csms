// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({
  get: vi.fn(() => Promise.resolve<Record<string, string>>({})),
  post: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/timezone', () => ({ useUserTimezone: () => 'America/New_York' }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get, post: h.post },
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
  // The time zone one test sets is another day than New York for three hours each night.
  h.get.mockReset();
  vi.useRealTimers();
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

  it('asks once before it records more than the outstanding amount', async () => {
    h.post.mockResolvedValue({ id: 'rpy_1' });
    renderDialog({ ...INVOICE, fleetId: 'flt_1', driverId: null });
    fireEvent.change(screen.getByLabelText(/invoices\.paymentAmount/), {
      target: { value: '20' },
    });
    expect(screen.getByText('invoices.paymentAmountOverHelp')).toBeDefined();
    submit();
    expect(screen.getByText('invoices.paymentOverTitle')).toBeDefined();
    expect(h.post).not.toHaveBeenCalled();
    // Cancel goes back to the form with the amount still there.
    fireEvent.click(screen.getByRole('button', { name: /common\.cancel/ }));
    expect(screen.getByLabelText<HTMLInputElement>(/invoices\.paymentAmount/).value).toBe('20');
    submit();
    fireEvent.click(screen.getByRole('button', { name: /invoices\.paymentOverConfirm/ }));
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(1);
    });
    expect(postedBodies()[0]).toMatchObject({
      amountCents: 2000,
      payerFleetId: 'flt_1',
      allocations: [{ invoiceId: 'inv_1', amountCents: 1190 }],
    });
  });

  it('offers only Close once nothing is outstanding, and sends nothing', () => {
    renderDialog({ ...INVOICE, outstandingCents: 0 });
    expect(screen.getByText('invoices.nothingOutstanding')).toBeDefined();
    expect(screen.queryByLabelText(/invoices\.paymentAmount/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'invoices.recordPayment' })).toBeNull();
    expect(h.post).not.toHaveBeenCalled();
  });

  it('says that the payment may be recorded when the answer of the first try was lost', async () => {
    h.post.mockRejectedValue(new Error('network'));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const dialog = (outstandingCents: number) => (
      <QueryClientProvider client={queryClient}>
        <RecordPaymentDialog invoice={{ ...INVOICE, outstandingCents }} onOpenChange={vi.fn()} />
      </QueryClientProvider>
    );
    const { rerender } = render(dialog(1190));
    submit();
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalled();
    });
    rerender(dialog(0));
    expect(screen.getByText('invoices.maybeRecorded')).toBeDefined();
    expect(screen.queryByText('invoices.nothingOutstanding')).toBeNull();
  });

  /** The dialog as the page keeps it open while what the invoice owes changes. */
  function openDialog(): { owes: (outstandingCents: number) => void } {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const dialog = (outstandingCents: number) => (
      <QueryClientProvider client={queryClient}>
        <RecordPaymentDialog invoice={{ ...INVOICE, outstandingCents }} onOpenChange={vi.fn()} />
      </QueryClientProvider>
    );
    const { rerender } = render(dialog(1190));
    return {
      owes: (outstandingCents) => {
        rerender(dialog(outstandingCents));
      },
    };
  }
  async function answered(times: number): Promise<void> {
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledTimes(times);
    });
  }

  it('still says that the payment may be recorded after a changed reference is refused', async () => {
    h.post
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new ApiError(409, { code: 'PAYMENT_REQUEST_ID_REUSED' }));
    const { owes } = openDialog();
    submit();
    await answered(1);
    fireEvent.change(screen.getByLabelText('invoices.paymentReference'), {
      target: { value: 'BANK-78' },
    });
    submit();
    await answered(2);
    expect(postedBodies()[1]).toMatchObject({ reference: 'BANK-78' });
    expect(h.toast).toHaveBeenLastCalledWith({
      variant: 'destructive',
      title: 'finance.payments.firstTrySaved',
    });
    owes(0);
    expect(screen.getByText('invoices.maybeRecorded')).toBeDefined();
    expect(screen.queryByText('invoices.nothingOutstanding')).toBeNull();
  });

  it('says that the payment may be recorded when the same one was recorded minutes ago', async () => {
    h.post.mockRejectedValueOnce(new ApiError(409, { code: 'PAYMENT_SIMILAR_RECORDED' }));
    const { owes } = openDialog();
    submit();
    await screen.findByRole('button', { name: 'invoices.paymentAgain' });
    owes(0);
    expect(screen.getByText('invoices.maybeRecorded')).toBeDefined();
  });

  it('sends the same request after a lost answer, also when the invoice owes less by then', async () => {
    h.post.mockRejectedValueOnce(new ApiError(504, null)).mockResolvedValue({ id: 'rpy_1' });
    const { owes } = openDialog();
    submit();
    await answered(1);
    owes(500);
    submit();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(2);
    });
    expect(postedBodies()[1]).toEqual(postedBodies()[0]);
    expect(postedBodies()[1]).toMatchObject({ allocations: [{ amountCents: 1190 }] });
  });

  it('assigns what the invoice owes now after a refusal', async () => {
    h.post
      .mockRejectedValueOnce(new ApiError(409, { code: 'INVOICE_PAYMENT_EXCEEDS_OUTSTANDING' }))
      .mockResolvedValue({ id: 'rpy_1' });
    const { owes } = openDialog();
    submit();
    await answered(1);
    owes(500);
    submit();
    fireEvent.click(await screen.findByRole('button', { name: /invoices\.paymentOverConfirm/ }));
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(2);
    });
    expect(postedBodies()[1]).toMatchObject({ allocations: [{ amountCents: 500 }] });
  });

  it('reads the invoice again after a refusal and says that it was paid meanwhile', async () => {
    h.post.mockRejectedValue(new ApiError(409, { code: 'INVOICE_PAYMENT_EXCEEDS_OUTSTANDING' }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const dialog = (outstandingCents: number) => (
      <QueryClientProvider client={queryClient}>
        <RecordPaymentDialog invoice={{ ...INVOICE, outstandingCents }} onOpenChange={vi.fn()} />
      </QueryClientProvider>
    );
    const { rerender } = render(dialog(1190));
    submit();
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['invoices'] });
    });
    rerender(dialog(0));
    expect(screen.getByText('invoices.nothingOutstanding')).toBeDefined();
    expect(screen.queryByText('invoices.maybeRecorded')).toBeNull();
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

  // Noon of the user can be another day in the company's zone.
  it('sends the day of the company time zone, not of the user', async () => {
    h.get.mockResolvedValue({ timezone: 'America/Los_Angeles' });
    h.post.mockResolvedValue({ id: 'rpy_1' });
    renderDialog();
    await waitFor(() => {
      expect(h.get).toHaveBeenCalledWith('/v1/portal/branding');
    });
    fireEvent.change(screen.getByLabelText('invoices.paymentDate'), {
      target: { value: '2026-01-10' },
    });
    submit();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(1);
    });
    // Noon in Los Angeles; the user is in New York.
    expect(postedBodies()[0]?.['receivedAt']).toBe('2026-01-10T20:00:00.000Z');
  });

  it('starts on the day of the company time zone, also when that loads after the form', async () => {
    // 00:30 on December 25 in New York, still December 24 in Los Angeles.
    vi.useFakeTimers({ now: new Date('2026-12-25T05:30:00Z'), toFake: ['Date'] });
    h.get.mockResolvedValue({ timezone: 'America/Los_Angeles' });
    h.post.mockResolvedValue({ id: 'rpy_1' });
    renderDialog();
    const day = screen.getByLabelText<HTMLInputElement>('invoices.paymentDate');
    await waitFor(() => {
      expect(day.value).toBe('2026-12-24');
    });
    submit();
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(1);
    });
  });

  // The server refuses a repeated request id with another content, also with
  // another millisecond of today.
  it('repeats the same request a second after a lost reply, so one payment is stored', async () => {
    const stored = new Map<string, string>();
    h.post.mockImplementation((_path: string, body: Body) => {
      const known = stored.get(body.requestId);
      if (known == null) {
        stored.set(body.requestId, JSON.stringify(body));
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      return known === JSON.stringify(body)
        ? Promise.resolve({ id: 'rpy_1' })
        : Promise.reject(new ApiError(409, { code: 'PAYMENT_REQUEST_ID_REUSED' }));
    });
    const { onOpenChange } = renderDialog();
    submit();
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledTimes(1);
      // The button takes the second click once the failed request is over.
      const buttons = screen.getAllByRole<HTMLButtonElement>('button', {
        name: 'invoices.recordPayment',
      });
      expect(buttons[buttons.length - 1]?.disabled).toBe(false);
    });
    vi.useFakeTimers({ now: Date.now() + 1000, toFake: ['Date'] });
    submit();
    vi.useRealTimers();
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
    expect(stored.size).toBe(1);
  });

  it('asks before the same payment is recorded again', async () => {
    h.post
      .mockRejectedValueOnce(new ApiError(409, { error: 'x', code: 'PAYMENT_SIMILAR_RECORDED' }))
      .mockResolvedValue({ id: 'rpy_2' });
    const { onOpenChange } = renderDialog();
    submit();
    const again = await screen.findByRole('button', { name: 'invoices.paymentAgain' });
    expect(postedBodies()).toMatchObject([{ refuseSimilar: true }]);
    expect(h.toast).not.toHaveBeenCalled();
    fireEvent.click(again);
    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
    expect(postedBodies()[1]).not.toHaveProperty('refuseSimilar');
    expect(postedBodies()[1]?.requestId).toBe(postedBodies()[0]?.requestId);
  });

  it('records nothing when the user does not confirm', async () => {
    h.post.mockRejectedValueOnce(
      new ApiError(409, { error: 'x', code: 'PAYMENT_SIMILAR_RECORDED' }),
    );
    renderDialog();
    submit();
    await screen.findByRole('button', { name: 'invoices.paymentAgain' });
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'invoices.paymentAgain' })).toBeNull();
    });
    expect(h.post).toHaveBeenCalledTimes(1);
  });
});
