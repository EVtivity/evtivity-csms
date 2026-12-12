// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const h = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get },
}));
vi.mock('@/lib/timezone', () => ({ formatDateTime: (value: string) => value }));

import { InvoicePaymentsCard, receivedPaymentPath } from '../InvoicePaymentsCard';

function row(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    allocationId: 1,
    paymentId: 'rpy_1',
    amountCents: 500,
    currency: 'EUR',
    method: 'bank_transfer',
    receivedAt: '2026-06-03T09:00:00.000Z',
    reference: 'BANK-1',
    paymentReversedAt: null,
    releasedAt: null,
    releasedReason: null,
    createdAt: '2026-06-03T09:00:00.000Z',
    ...overrides,
  };
}

function renderCard(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/invoices/inv_1']}>
        <Routes>
          <Route
            path="/invoices/:id"
            element={<InvoicePaymentsCard invoiceId="inv_1" timezone="UTC" />}
          />
          <Route path="/payments/received/:id" element={<div>payment page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('InvoicePaymentsCard', () => {
  it('lists each payment with method, date, reference, amount and its state', async () => {
    h.get.mockResolvedValue([
      row({}),
      row({
        allocationId: 2,
        paymentId: 'rpy_2',
        method: 'cash',
        reference: null,
        releasedAt: '2026-06-04T00:00:00.000Z',
      }),
      row({ allocationId: 3, paymentId: 'rpy_3', paymentReversedAt: '2026-06-05T00:00:00.000Z' }),
    ]);
    renderCard();
    const first = await screen.findByTestId('invoice-payment-row-1');
    expect(h.get).toHaveBeenCalledWith('/v1/invoices/inv_1/payments');
    expect(within(first).getByText('finance.paymentMethods.bank_transfer')).toBeDefined();
    expect(within(first).getByText('BANK-1')).toBeDefined();
    expect(within(first).getByText('invoices.allocationStates.assigned')).toBeDefined();
    expect(first.textContent).toContain('5.00');
    const second = screen.getByTestId('invoice-payment-row-2');
    expect(within(second).getByText('invoices.allocationStates.released')).toBeDefined();
    expect(within(second).getByText('common.na')).toBeDefined();
    expect(
      within(screen.getByTestId('invoice-payment-row-3')).getByText(
        'invoices.allocationStates.reversed',
      ),
    ).toBeDefined();
  });

  it('opens the payment page from a row', async () => {
    h.get.mockResolvedValue([row({})]);
    renderCard();
    const first = await screen.findByTestId('invoice-payment-row-1');
    fireEvent.click(within(first).getByTestId('row-click-target'));
    expect(await screen.findByText('payment page')).toBeDefined();
    expect(receivedPaymentPath('rpy_1')).toBe('/payments/received/rpy_1');
  });

  it('says when no payment is assigned', async () => {
    h.get.mockResolvedValue([]);
    renderCard();
    expect(await screen.findByText('invoices.noPayments')).toBeDefined();
  });

  it('shows a load error with Retry', async () => {
    h.get.mockRejectedValue(new Error('down'));
    renderCard();
    expect(await screen.findByTestId('error-state')).toBeDefined();
  });
});
