// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import en from '@/i18n/locales/en.json';

const { postMock, toastMock, access } = vi.hoisted(() => ({
  postMock: vi.fn(),
  toastMock: vi.fn(),
  access: { write: true },
}));

type Values = Record<string, string>;
function text(key: string, options: Values | { replace: Values } | string = {}): string {
  const given = typeof options === 'string' ? {} : options;
  const values = 'replace' in given ? (given.replace as Values) : given;
  let value: unknown = en;
  for (const part of key.split('.')) value = (value as Record<string, unknown> | undefined)?.[part];
  return typeof value === 'string'
    ? value.replaceAll(/\{\{(\w+)\}\}/g, (_, name: string) => values[name] ?? '')
    : key;
}
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: text,
    i18n: { language: 'en', exists: (key: string) => text(key) !== key },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: vi.fn(), post: postMock } };
});
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => access.write };
  return {
    ...mocked,
    useHasCompanyWidePermission: () => access.write,
    useAuth: mockUseAuth(mocked),
  };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { ApiError } from '@/lib/api';
import { SessionPaymentTab, type PaymentRecord } from '../session/SessionPaymentTab';
import type { SessionOwed } from '../session/SessionOwedNotice';
import type { PaymentAttention } from '../session/SessionPaymentAttention';

const HOLD: PaymentRecord = {
  id: 7,
  status: 'pre_authorized',
  paymentSource: 'web_portal',
  currency: 'EUR',
  preAuthAmountCents: 5000,
  capturedAmountCents: null,
  refundedAmountCents: 0,
  refundableCents: 0,
  failureReason: null,
};
const attention = (over: Partial<PaymentAttention>): PaymentAttention => ({
  reason: 'hold_after_session',
  detail: null,
  captureCents: null,
  releaseCents: null,
  topUpCents: null,
  settleCents: null,
  ...over,
});
const asked = (operation: 'capture' | 'top_up', asksAgain: boolean) =>
  ({ operation, asksAgain, requestedAt: '2026-06-01T10:00:00.000Z' }) as const;

function show(
  payment: Partial<PaymentRecord>,
  more: { waitingCents?: number; costCents?: number; owed?: SessionOwed; invoiceId?: string } = {},
): void {
  render(
    <MemoryRouter>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}
      >
        <SessionPaymentTab
          sessionId="ses_1"
          payment={{ ...HOLD, ...payment }}
          canRefund={false}
          formatCents={(cents) => `${String(cents)}c`}
          timezone="UTC"
          {...more}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
const button = (name: string): HTMLElement => screen.getByRole('button', { name });
/** Opens the confirmation of a button and returns it. */
function open(name: string): HTMLElement {
  fireEvent.click(button(name));
  return screen.getByRole('dialog');
}
const confirm = (dialog: HTMLElement, name: string): void => {
  fireEvent.click(within(dialog).getByRole('button', { name }));
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  access.write = true;
});

describe('a hold that needs an operator', () => {
  it('says why, and takes the cost after a confirmation that names the amounts', async () => {
    postMock.mockResolvedValue({ status: 'captured', capturedAmountCents: 3000 });
    show({ attention: attention({ captureCents: 3000, releaseCents: 5000 }) }, { costCents: 3000 });
    expect(screen.getByText(/placed after the session had ended/)).toBeTruthy();
    const dialog = open('Capture Hold');
    expect(dialog.textContent).toContain("€30.00 is taken from the driver's credit card.");
    expect(dialog.textContent).toContain('The rest of the hold, €20.00, ends.');
    expect(postMock).not.toHaveBeenCalled();
    confirm(dialog, 'Capture Hold');
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          variant: 'success',
          title: '€30.00 was taken from the credit card',
        }),
      );
    });
    expect(postMock).toHaveBeenCalledExactlyOnceWith('/v1/sessions/ses_1/capture', {
      amountCents: 3000,
    });
  });

  it('names what stays open when the session cost more than the hold', () => {
    show({ attention: attention({ captureCents: 5000, releaseCents: 5000 }) }, { costCents: 7000 });
    expect(open('Capture Hold').textContent).toContain(
      'The session cost €70.00. €20.00 of it stays open',
    );
  });

  it('releases the hold with the amount 0 and says that nothing was taken', async () => {
    postMock.mockResolvedValue({ status: 'cancelled', capturedAmountCents: null });
    show({ attention: attention({ reason: 'hold_on_invoice', releaseCents: 5000 }) });
    expect(screen.queryByRole('button', { name: 'Capture Hold' })).toBeNull();
    const dialog = open('Release Hold');
    expect(dialog.textContent).toContain('The hold of €50.00');
    confirm(dialog, 'Release Hold');
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'The hold ended. Nothing was taken from the credit card.',
        }),
      );
    });
    expect(postMock).toHaveBeenCalledExactlyOnceWith('/v1/sessions/ses_1/capture', {
      amountCents: 0,
    });
  });

  it('says that the cost is still owed when the hold of an unpaid session is released', () => {
    show({ attention: attention({ releaseCents: 5000 }) }, { costCents: 3000 });
    expect(open('Release Hold').textContent).toContain(
      'The cost of the session, €30.00, is then still owed',
    );
  });

  it('says that a request is not confirmed yet, by the provider or without an answer', async () => {
    postMock.mockResolvedValueOnce({ status: 'captured', pendingOperation: 'capture' });
    show({ attention: attention({ captureCents: 3000 }) });
    confirm(open('Capture Hold'), 'Capture Hold');
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({ variant: 'info', title: 'Not Confirmed Yet' }),
      );
    });
    postMock.mockRejectedValueOnce(
      new ApiError(503, { error: 'x', code: 'PAYMENT_CAPTURE_NOT_CONFIRMED' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    confirm(open('Capture Hold'), 'Capture Hold');
    await waitFor(() => {
      expect(toastMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ variant: 'warning', title: 'Not Confirmed Yet' }),
      );
    });
  });

  it('keeps a refusal on the page with the reason of the provider', async () => {
    postMock.mockRejectedValue(
      new ApiError(409, {
        error: 'x',
        code: 'PAYMENT_CAPTURE_REFUSED',
        details: { reason: 'card expired' },
      }),
    );
    show({ attention: attention({ captureCents: 3000 }) });
    confirm(open('Capture Hold'), 'Capture Hold');
    expect(await screen.findByText(/card expired/)).toBeTruthy();
    expect(toastMock).not.toHaveBeenCalled();
  });

  // The notice goes away as soon as the payment is read again: a text inside it is never read.
  it.each([
    ['NO_PRE_AUTH', { releaseCents: 5000 }, 'Release Hold', 404],
    [
      'PAYMENT_RECORD_NOT_RECOVERABLE',
      { reason: 'rest_refused', topUpCents: 1000 },
      'Try Again',
      409,
    ],
  ] as const)(
    'says as a message that somebody was faster (%s)',
    async (code, over, name, status) => {
      postMock.mockRejectedValue(new ApiError(status, { error: 'x', code }));
      show({ attention: attention(over) });
      confirm(open(name), name);
      await waitFor(() => {
        expect(toastMock).toHaveBeenCalledWith({ variant: 'warning', title: en.errors[code] });
      });
      expect(screen.queryByText(en.errors[code])).toBeNull();
    },
  );

  it('shows the reason without buttons to a user who only reads payments', () => {
    access.write = false;
    show({ attention: attention({ captureCents: 3000, releaseCents: 5000 }) });
    expect(screen.getByText(/placed after the session had ended/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('a request without an answer', () => {
  const captured = { status: 'captured', capturedAmountCents: 5000 };

  it('waits apart from what is owed, and offers no invoice', () => {
    show({ ...captured, openRequest: asked('top_up', true) }, { waitingCents: 2000 });
    expect(screen.getByText('Waiting for the payment provider: €20.00')).toBeTruthy();
    expect(screen.getByText(/no invoice can be created/)).toBeTruthy();
    expect(screen.getByText(/asks again on its own/)).toBeTruthy();
    expect(screen.queryByText(/Still owed/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  const stopped = {
    ...captured,
    openRequest: asked('top_up', false),
    attention: attention({
      reason: 'no_answer',
      settleCents: 2000,
      settleRequestedAt: '2026-06-01T10:00:00.000Z',
    }),
  };

  it('asks whether the amount was taken once nobody else can say, with the reference', async () => {
    postMock.mockResolvedValue({ status: 'captured', capturedAmountCents: 7000 });
    show(stopped, { waitingCents: 2000 });
    expect(screen.getByText(/say here whether the amount was taken/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try Again' })).toBeNull();
    const dialog = open('It Was Taken');
    expect(dialog.textContent).toContain('€20.00 was taken');
    const send = within(dialog).getByRole('button', { name: 'It Was Taken' });
    const field = within(dialog).getByLabelText('Payment Reference');
    for (const wrong of ['', 'has space', 'x'.repeat(65)]) {
      fireEvent.change(field, { target: { value: wrong } });
      fireEvent.click(send);
      expect(await within(dialog).findByText(/Enter the reference as/)).toBeTruthy();
    }
    expect(postMock).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: ' PSPREF0000000001 ' } });
    fireEvent.click(send);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledExactlyOnceWith('/v1/payments/7/settle-request', {
        outcome: 'taken',
        requestedAt: '2026-06-01T10:00:00.000Z',
        amountCents: 2000,
        reference: 'PSPREF0000000001',
      });
    });
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: '€20.00 recorded as taken' }),
    );
  });

  it('says that the payment is not in the account of today, in the notice and in the dialog', () => {
    show(stopped, { waitingCents: 2000 });
    expect(screen.queryByText(/because the account was changed/)).toBeNull();
    cleanup();
    const openRequest = { ...asked('top_up', false), notInAccount: true };
    show({ ...stopped, openRequest }, { waitingCents: 2000 });
    expect(screen.getByText(/because the account was changed/)).toBeTruthy();
    for (const answer of ['It Was Taken', 'It Was Not Taken']) {
      const dialog = open(answer);
      expect(dialog.textContent).toContain('Look the payment up in the earlier account.');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    }
  });

  it('leaves or takes off what the provider refused after it was recorded as taken', async () => {
    postMock.mockResolvedValue({ status: 'captured', capturedAmountCents: 7000 });
    const again = attention({
      reason: 'taken_refused',
      detail: 'Refused',
      settleCents: 2000,
      settleRequestedAt: '2026-06-01T10:00:00.000Z',
    });
    show({ ...captured, openRequest: null, attention: again });
    expect(screen.getByText(/after you said it was taken/)).toBeTruthy();
    expect(
      screen.getByText('Reason from the payment provider: The credit card was declined.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'It Was Not Taken' })).toBeTruthy();
    const dialog = open('It Was Taken');
    expect(dialog.textContent).toContain('The payment stays as it is recorded');
    expect(within(dialog).queryByLabelText('Payment Reference')).toBeNull();
    confirm(dialog, 'It Was Taken');
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledExactlyOnceWith('/v1/payments/7/settle-request', {
        outcome: 'taken',
        requestedAt: '2026-06-01T10:00:00.000Z',
      });
    });
  });

  it('closes a request that was not taken, and keeps a refusal in the dialog', async () => {
    postMock.mockRejectedValue(new ApiError(409, { error: 'x', code: 'PAYMENT_REQUEST_CLOSED' }));
    show(stopped, { waitingCents: 2000 });
    const dialog = open('It Was Not Taken');
    expect(dialog.textContent).toContain('The amount is then owed again');
    confirm(dialog, 'It Was Not Taken');
    expect(await within(dialog).findByText(/no longer open/)).toBeTruthy();
    expect(postMock).toHaveBeenCalledExactlyOnceWith('/v1/payments/7/settle-request', {
      outcome: 'not_taken',
      requestedAt: '2026-06-01T10:00:00.000Z',
    });
  });

  it('shows neither answer to a user who only reads payments', () => {
    access.write = false;
    show(stopped, { waitingCents: 2000 });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says nothing while a payment of an earlier release is looked up', () => {
    show({
      ...captured,
      openRequest: { operation: 'check', asksAgain: true, requestedAt: '2026-06-01T10:00:00Z' },
    });
    expect(screen.queryByTestId('payment-attention')).toBeNull();
  });
});

describe('a refused rest', () => {
  it('stands in the notice of what is owed: try again, or an invoice', async () => {
    postMock.mockRejectedValue(new ApiError(502, { error: 'x', code: 'PAYMENT_TOP_UP_FAILED' }));
    show(
      {
        status: 'captured',
        capturedAmountCents: 5000,
        failureReason: 'Top-up declined: Your card was declined.; shortfall 2000c',
        attention: attention({
          reason: 'rest_refused',
          detail: 'Your card was declined.',
          topUpCents: 2000,
        }),
      },
      {
        owed: {
          cents: 2000,
          currency: 'EUR',
          invoiceId: null,
          invoiceable: true,
          costCents: 7000,
          driverId: null,
        },
      },
    );
    const notice = screen.getByTestId('session-owed');
    expect(screen.queryByTestId('payment-attention')).toBeNull();
    expect(within(notice).getByText('Still owed: €20.00')).toBeTruthy();
    expect(within(notice).getByRole('button', { name: 'Generate Invoice' })).toBeTruthy();
    // Never the stored text: a provider's English and an amount in cents.
    expect(
      within(notice).getByText('Reason from the payment provider: The credit card was declined.'),
    ).toBeTruthy();
    expect(screen.getByText('The credit card was declined.')).toBeTruthy();
    expect(screen.queryByText(/shortfall/)).toBeNull();
    confirm(open('Try Again'), 'Try Again');
    expect(await within(notice).findByText(/refused to charge the rest/)).toBeTruthy();
  });
});

describe('a session that is paid and on an invoice', () => {
  const paid = {
    status: 'captured',
    capturedAmountCents: 450,
    attention: attention({ reason: 'paid_and_invoiced' }),
  };

  it('leads to the invoice', () => {
    show(paid, { invoiceId: 'inv_1' });
    const notice = screen.getByTestId('payment-attention');
    expect(within(notice).getByRole('link', { name: 'View Invoice' }).getAttribute('href')).toBe(
      '/invoices/inv_1',
    );
  });

  it('names no invoice in a notice that is not about one', () => {
    show({ ...paid, attention: attention({ reason: 'differs' }) }, { invoiceId: 'inv_1' });
    expect(screen.queryByRole('link', { name: 'View Invoice' })).toBeNull();
  });
});

describe('a payment terminal without an answer', () => {
  it('says so on the page of its session, which has no payment yet', () => {
    render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <SessionPaymentTab
            sessionId="ses_1"
            payment={null}
            canRefund={false}
            formatCents={(cents) => `€${String((cents ?? 0) / 100)}`}
            timezone="UTC"
            terminal={{ state: 'capture_requested', amountCents: 5000, currency: 'EUR' }}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('terminal-attention').textContent).toContain('It holds €50.');
  });
});
