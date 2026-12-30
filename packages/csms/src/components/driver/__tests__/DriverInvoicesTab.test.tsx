// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), canWrite: false }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { total?: string; count?: number; days?: string }) =>
      [key, values?.total, values?.count, values?.days].filter((v) => v != null).join(' '),
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get, post: h.post },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => h.canWrite };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/timezone', () => ({
  formatDateTime: (value: string, zone: string) => (zone === 'UTC' ? value : `${value} in ${zone}`),
  useUserTimezone: () => 'UTC',
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { ApiError } from '@/lib/api';
import { DriverInvoicesTab } from '../DriverInvoicesTab';

function renderTab(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <DriverInvoicesTab driverId="drv_1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('DriverInvoicesTab', () => {
  it('shows the issue and due day of the company, not of the user', async () => {
    const invoice = {
      id: 'inv_1',
      invoiceNumber: 'INV-1',
      driverId: 'drv_1',
      status: 'issued',
      kind: 'invoice',
      issuedAt: '2026-06-01T20:00:00.000Z',
      dueAt: '2026-06-15T20:00:00.000Z',
      currency: 'EUR',
      totalCents: 1190,
      outstandingCents: 690,
      paymentState: 'unpaid',
    };
    h.get.mockImplementation((path: string) =>
      Promise.resolve(
        path === '/v1/portal/branding' ? { timezone: 'Asia/Tokyo' } : { data: [invoice], total: 1 },
      ),
    );
    renderTab();
    expect(await screen.findByText('2026-06-01T20:00:00.000Z in Asia/Tokyo')).toBeTruthy();
    expect(screen.getByText('2026-06-15T20:00:00.000Z in Asia/Tokyo')).toBeTruthy();
  });

  it('shows the outstanding amount and the payment state of each invoice', async () => {
    h.get.mockResolvedValue({
      data: [
        {
          id: 'inv_1',
          invoiceNumber: 'INV-1',
          driverId: 'drv_1',
          status: 'issued',
          kind: 'invoice',
          creditedInvoiceId: null,
          issuedAt: '2026-06-01T10:00:00.000Z',
          dueAt: '2026-06-15T10:00:00.000Z',
          currency: 'EUR',
          subtotalCents: 1000,
          taxCents: 190,
          totalCents: 1190,
          createdAt: '2026-06-01T10:00:00.000Z',
          outstandingCents: 690,
          paymentState: 'partially_paid',
        },
      ],
      total: 1,
    });
    renderTab();
    const row = await screen.findByTestId('invoice-row-inv_1');
    expect(within(row).getByText('finance.paymentStates.partially_paid')).toBeDefined();
    expect(row.textContent).toContain('6.90');
    expect(screen.getByText('invoices.columns.outstanding')).toBeDefined();
  });

  it('warns about the missing address and issues one invoice on a double click (E3, E13)', async () => {
    h.canWrite = true;
    h.get.mockImplementation((path: string) =>
      Promise.resolve(
        path.endsWith('/billing-address')
          ? { billingStreet: '', billingCity: null }
          : path.startsWith('/v1/invoices/aggregated/preview')
            ? { totalCents: 2970, currency: 'USD', sessionCount: 2, feeCount: 0 }
            : { data: [], total: 0 },
      ),
    );
    h.post.mockReturnValue(new Promise(() => {}));
    renderTab();
    fireEvent.click(await screen.findByText('invoices.generateInvoice'));
    expect(await screen.findByTestId('invoice-recipient-address-missing')).toBeDefined();
    const form = screen.getByRole('dialog').querySelector('form') as HTMLFormElement;
    // First the total, then the question over it.
    act(() => {
      form.requestSubmit();
    });
    expect((await screen.findByTestId('invoice-total-question')).textContent).toContain('29.70');
    expect(h.post).not.toHaveBeenCalled();
    act(() => {
      form.requestSubmit();
      form.requestSubmit();
    });
    await waitFor(() => {
      expect(h.post).toHaveBeenCalled();
    });
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(h.post.mock.calls[0]?.[1]).toMatchObject({ expectedTotalCents: 2970 });
    h.canWrite = false;
  });

  it('asks for the total again after an invoice was issued on the same page', async () => {
    h.canWrite = true;
    const preview = vi.fn<() => Promise<unknown>>().mockResolvedValue({
      totalCents: 2970,
      currency: 'USD',
      sessionCount: 2,
      feeCount: 0,
    });
    h.get.mockImplementation((path: string) =>
      path.startsWith('/v1/invoices/aggregated/preview')
        ? preview()
        : Promise.resolve({ data: [], total: 0 }),
    );
    h.post.mockResolvedValue({});
    renderTab();
    const submit = (): void => {
      act(() => {
        (screen.getByRole('dialog').querySelector('form') as HTMLFormElement).requestSubmit();
      });
    };
    fireEvent.click(await screen.findByText('invoices.generateInvoice'));
    submit();
    await screen.findByTestId('invoice-total-question');
    submit();
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    fireEvent.click(screen.getByText('invoices.generateInvoice'));
    submit();
    await screen.findByTestId('invoice-total-question');
    expect(preview).toHaveBeenCalledTimes(2);
    h.canWrite = false;
  });

  it.each([
    ['beside the total', 2, true],
    ['without a total when nothing else is left to bill', 0, false],
  ])('says how many sessions wait for the payment provider, %s', async (_, sessionCount, asks) => {
    h.canWrite = true;
    h.get.mockImplementation((path: string) =>
      Promise.resolve(
        path.startsWith('/v1/invoices/aggregated/preview')
          ? {
              totalCents: 2970,
              currency: 'USD',
              sessionCount,
              feeCount: 0,
              waitingSessionCount: 3,
              waitingFrom: '2026-06-01',
              waitingTo: '2026-06-05',
            }
          : { data: [], total: 0 },
      ),
    );
    renderTab();
    fireEvent.click(await screen.findByText('invoices.generateInvoice'));
    const form = screen.getByRole('dialog').querySelector('form') as HTMLFormElement;
    act(() => {
      form.requestSubmit();
    });
    const note = await screen.findByText(/invoices\.waitingSessions/);
    expect(note.textContent).toBe('invoices.waitingSessions 3 Jun 1 - Jun 5');
    expect(screen.queryByTestId('invoice-total-question') != null).toBe(asks);
    h.canWrite = false;
  });

  it('shows the new total and asks again when it changed meanwhile (review L7)', async () => {
    h.canWrite = true;
    h.get.mockImplementation((path: string) =>
      Promise.resolve(
        path.startsWith('/v1/invoices/aggregated/preview')
          ? { totalCents: 2970, currency: 'USD', sessionCount: 2, feeCount: 0 }
          : { data: [], total: 0 },
      ),
    );
    h.post
      .mockRejectedValueOnce(
        new ApiError(409, {
          code: 'INVOICE_TOTAL_CHANGED',
          details: { totalCents: 3500, currency: 'USD' },
        }),
      )
      .mockResolvedValueOnce({});
    renderTab();
    fireEvent.click(await screen.findByText('invoices.generateInvoice'));
    const form = screen.getByRole('dialog').querySelector('form') as HTMLFormElement;
    act(() => {
      form.requestSubmit();
    });
    await screen.findByTestId('invoice-total-question');
    act(() => {
      form.requestSubmit();
    });
    expect(await screen.findByText(/invoices\.totalChanged .*35\.00/)).toBeDefined();
    act(() => {
      form.requestSubmit();
    });
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(2);
    });
    expect(h.post.mock.calls[1]?.[1]).toMatchObject({ expectedTotalCents: 3500 });
    h.canWrite = false;
  });
});
