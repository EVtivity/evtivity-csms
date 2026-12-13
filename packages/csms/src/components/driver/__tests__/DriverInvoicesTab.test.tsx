// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const h = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get, post: vi.fn() },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => false };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/timezone', () => ({ formatDateTime: (value: string) => value }));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { DriverInvoicesTab } from '../DriverInvoicesTab';

function renderTab(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <DriverInvoicesTab driverId="drv_1" timezone="UTC" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('DriverInvoicesTab', () => {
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
});
