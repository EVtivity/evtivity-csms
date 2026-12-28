// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { postMock, toastMock } = vi.hoisted(() => ({ postMock: vi.fn(), toastMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { post: postMock } };
});
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useHasCompanyWidePermission: () => true, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { ApiError } from '@/lib/api';
import { SessionPaymentTab, type PaymentRecord } from '../session/SessionPaymentTab';

const base: PaymentRecord = {
  id: 1,
  status: 'captured',
  paymentSource: 'card_on_file',
  currency: 'USD',
  preAuthAmountCents: 5000,
  capturedAmountCents: 3000,
  refundedAmountCents: 0,
  refundableCents: 3000,
  failureReason: null,
};

function renderTab(payment: PaymentRecord, canRefund = true): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionPaymentTab
        sessionId="sess_1"
        payment={payment}
        canRefund={canRefund}
        formatCents={(cents) => `$${String(cents)}`}
        timezone="UTC"
      />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  postMock.mockReset();
  toastMock.mockReset();
});

describe('SessionPaymentTab', () => {
  it('shows why a session has no payment record above the empty state', () => {
    render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <SessionPaymentTab
            sessionId="sess_1"
            payment={null}
            canRefund
            formatCents={(cents) => `$${String(cents)}`}
            timezone="UTC"
            noPaymentReason={{ reason: 'anonymous' }}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    const reason = screen.getByText('sessions.noPaymentReason.anonymous');
    const empty = screen.getByText('sessions.noPayment');
    expect(reason.compareDocumentPosition(empty) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('labels a known payment source and shows an unknown one as stored', () => {
    renderTab({ ...base, paymentSource: 'operator' });
    expect(screen.getByText('payments.sources.operator')).toBeDefined();
    cleanup();
    renderTab(base);
    expect(screen.getByText('card_on_file')).toBeDefined();
  });

  it('labels a payment taken at a payment terminal', () => {
    renderTab({ ...base, paymentSource: 'terminal' });
    expect(screen.getByText('payments.sources.terminal')).toBeDefined();
  });

  it('shows a capture awaiting provider confirmation and why refunds wait', () => {
    renderTab({ ...base, pendingOperation: 'capture' }, false);
    expect(screen.getByText('sessions.pendingOperation.capture')).toBeDefined();
    expect(screen.getByText('sessions.refundAfterConfirmation')).toBeDefined();
    expect(screen.queryByText('sessions.refund')).toBeNull();
  });

  it('shows an adjustment awaiting confirmation', () => {
    renderTab({ ...base, status: 'pre_authorized', pendingOperation: 'adjust' }, false);
    expect(screen.getByText('sessions.pendingOperation.adjust')).toBeDefined();
  });

  it('lists the refund ledger with each state', () => {
    renderTab({
      ...base,
      refundedAmountCents: 500,
      providerRefunds: [
        {
          refundId: 'REF_OK',
          amountCents: 500,
          state: 'succeeded',
          requestedAt: '2026-10-01T10:00:00.000Z',
          settledAt: '2026-10-01T10:01:00.000Z',
        },
        {
          refundId: 'REF_WAIT',
          amountCents: 700,
          state: 'pending',
          requestedAt: '2026-10-02T10:00:00.000Z',
        },
        {
          refundId: 'earlier_7_pi_1',
          kind: 'earlier',
          amountCents: 300,
          state: 'failed',
          requestedAt: '2026-09-02T10:00:00.000Z',
        },
      ],
    });
    // The reference of an amount an earlier release refunded is made up.
    expect(screen.queryByText('earlier_7_pi_1')).toBeNull();
    expect(screen.getByText('sessions.providerRefunds')).toBeDefined();
    expect(screen.getByText('REF_OK')).toBeDefined();
    expect(screen.getByText('sessions.refundState.succeeded')).toBeDefined();
    expect(screen.getByText('REF_WAIT')).toBeDefined();
    expect(screen.getByText('sessions.refundState.pending')).toBeDefined();
  });

  it('links the paid invoice that collected a failed payment', () => {
    render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <SessionPaymentTab
            sessionId="sess_1"
            payment={{ ...base, status: 'failed', failureReason: 'Your card was declined' }}
            canRefund={false}
            formatCents={(cents) => `$${String(cents)}`}
            timezone="UTC"
            paidInvoiceId="inv_7"
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    const notice = screen.getByTestId('session-paid-by-invoice');
    expect(notice.querySelector('a')?.getAttribute('href')).toBe('/invoices/inv_7');
  });

  it('prefills the refund with what the server says is left', () => {
    renderTab({
      ...base,
      refundableCents: 2000,
      providerRefunds: [
        {
          refundId: 'R1',
          amountCents: 1000,
          state: 'pending',
          requestedAt: '2026-10-02T10:00:00Z',
        },
      ],
    });
    fireEvent.click(screen.getByText('sessions.refund'));
    expect(screen.getByLabelText<HTMLInputElement>('sessions.refundAmount').value).toBe('20.00');
  });

  it('keeps the dialog, the amount and the reason when the refund failed', async () => {
    postMock.mockRejectedValue(new ApiError(0, { code: 'OFFLINE' }));
    renderTab(base);
    fireEvent.click(screen.getByText('sessions.refund'));
    fireEvent.change(screen.getByLabelText('sessions.refundAmount'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('sessions.refundReason'), { target: { value: 'Late' } });
    fireEvent.click(screen.getAllByText('sessions.refundConfirm').at(-1) as HTMLElement);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('sessions.refundAmount').value).toBe('5');
    expect(screen.getByLabelText<HTMLTextAreaElement>('sessions.refundReason').value).toBe('Late');
  });

  it('tells the operator a pending refund is confirmed later', async () => {
    postMock.mockResolvedValue({ ...base, refundStatus: 'pending' });
    renderTab(base);
    fireEvent.click(screen.getByText('sessions.refund'));
    // A refund needs its reason, like the reversal of a payment.
    fireEvent.click(screen.getAllByText('sessions.refundConfirm').at(-1) as HTMLElement);
    expect(screen.getByText('sessions.refundReasonRequired')).toBeDefined();
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('sessions.refundReason'), {
      target: { value: ' Goodwill ' },
    });
    fireEvent.click(screen.getAllByText('sessions.refundConfirm').at(-1) as HTMLElement);
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'sessions.refundPending' }),
      );
    });
    expect(postMock).toHaveBeenCalledWith('/v1/sessions/sess_1/refund', {
      amountCents: 3000,
      reason: 'Goodwill',
    });
  });
});
