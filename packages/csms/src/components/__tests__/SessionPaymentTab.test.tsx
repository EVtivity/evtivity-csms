// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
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
import { refundTries } from '../payments/refund-tries';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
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
  refundTries.clear();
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

  it('takes an emptied amount for an error, never for the full amount', () => {
    renderTab(base);
    fireEvent.click(screen.getByText('sessions.refund'));
    fireEvent.change(screen.getByLabelText('sessions.refundAmount'), { target: { value: ' ' } });
    fireEvent.change(screen.getByLabelText('sessions.refundReason'), { target: { value: 'Late' } });
    fireEvent.click(screen.getAllByText('sessions.refundConfirm').at(-1) as HTMLElement);
    expect(screen.getByText('validation.required')).toBeDefined();
    expect(postMock).not.toHaveBeenCalled();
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
      requestId: expect.any(String) as unknown,
    });
  });

  describe('a refund whose answer was lost', () => {
    const bodies = () => postMock.mock.calls.map((call) => call[1] as Record<string, unknown>);
    const press = (): void => {
      fireEvent.click(screen.getAllByText('sessions.refundConfirm').at(-1) as HTMLElement);
    };
    const enter = (amount: string, reason: string): void => {
      fireEvent.change(screen.getByLabelText('sessions.refundAmount'), {
        target: { value: amount },
      });
      fireEvent.change(screen.getByLabelText('sessions.refundReason'), {
        target: { value: reason },
      });
    };

    it('is sent again as the same request, also when the refund left less than its amount', async () => {
      const client = new QueryClient();
      const tab = (payment: PaymentRecord) => (
        <QueryClientProvider client={client}>
          <SessionPaymentTab
            sessionId="sess_1"
            payment={payment}
            canRefund
            formatCents={(cents) => `$${String(cents)}`}
            timezone="UTC"
          />
        </QueryClientProvider>
      );
      postMock.mockRejectedValueOnce(new ApiError(0, { code: 'OFFLINE' }));
      const { rerender } = render(tab(base));
      fireEvent.click(screen.getByText('sessions.refund'));
      enter('20', 'Late');
      press();
      await screen.findByRole('alert');

      // The page read the payment again: the refund was made.
      rerender(tab({ ...base, status: 'partially_refunded', refundableCents: 1000 }));
      postMock.mockResolvedValue({ ...base, refundStatus: 'pending' });
      press();
      await waitFor(() => {
        expect(postMock).toHaveBeenCalledTimes(2);
      });
      expect(bodies()[1]).toEqual(bodies()[0]);

      // The window closed with the answer: the next refund is a new one.
      await waitFor(() => {
        expect(screen.queryByLabelText('sessions.refundAmount')).toBeNull();
      });
      fireEvent.click(screen.getByText('sessions.refund'));
      enter('5', 'Late');
      press();
      await waitFor(() => {
        expect(postMock).toHaveBeenCalledTimes(3);
      });
      expect(bodies()[2]?.['requestId']).not.toBe(bodies()[0]?.['requestId']);
    });

    it('is the same request after another tab was open, which unmounts this one', async () => {
      function Page(): React.JSX.Element {
        const [tab, setTab] = useState('payment');
        return (
          <QueryClientProvider client={client}>
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList>
                <TabsTrigger value="payment">Payment</TabsTrigger>
                <TabsTrigger value="other">Other</TabsTrigger>
              </TabsList>
              <TabsContent value="payment">
                <SessionPaymentTab
                  sessionId="sess_1"
                  payment={base}
                  canRefund
                  formatCents={(cents) => `$${String(cents)}`}
                  timezone="UTC"
                />
              </TabsContent>
              <TabsContent value="other">Elsewhere</TabsContent>
            </Tabs>
          </QueryClientProvider>
        );
      }
      const client = new QueryClient();
      postMock.mockRejectedValue(new ApiError(0, { code: 'OFFLINE' }));
      render(<Page />);
      fireEvent.click(screen.getByText('sessions.refund'));
      enter('10', 'Late');
      press();
      await screen.findByRole('alert');

      fireEvent.click(screen.getByText('Other'));
      expect(screen.queryByText('sessions.refund')).toBeNull();
      fireEvent.click(screen.getByText('Payment'));
      fireEvent.click(screen.getByText('sessions.refund'));
      enter('10', 'Late');
      press();
      await waitFor(() => {
        expect(postMock).toHaveBeenCalledTimes(2);
      });
      expect(bodies()[1]).toEqual(bodies()[0]);
    });

    it('says that the first try is saved when other values are refused', async () => {
      postMock.mockRejectedValueOnce(new ApiError(0, { code: 'OFFLINE' }));
      renderTab(base);
      fireEvent.click(screen.getByText('sessions.refund'));
      enter('10', 'Late');
      press();
      await screen.findByRole('alert');
      postMock.mockRejectedValueOnce(new ApiError(409, { code: 'PAYMENT_REQUEST_ID_REUSED' }));
      enter('12', 'Late');
      press();
      expect(await screen.findByText('finance.payments.firstTrySaved')).toBeTruthy();
      expect(bodies()[1]?.['requestId']).toBe(bodies()[0]?.['requestId']);
    });

    it('confirms an RFID card that cannot be used with the same request', async () => {
      postMock.mockRejectedValueOnce(
        new ApiError(409, {
          code: 'PREPAID_CARD_UNUSABLE',
          details: { idToken: 'A1', state: 'inactive' },
        }),
      );
      renderTab(base);
      fireEvent.click(screen.getByText('sessions.refund'));
      enter('10', 'Late');
      press();
      fireEvent.click(await screen.findByText('payments.unusableCard.confirm'));
      await waitFor(() => {
        expect(postMock).toHaveBeenCalledTimes(2);
      });
      expect(bodies()[1]).toEqual({ ...bodies()[0], acceptUnusableCard: true });
    });
  });
});
