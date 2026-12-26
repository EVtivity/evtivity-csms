// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get },
}));
vi.mock('@/lib/timezone', () => ({ formatDateTime: (value: string) => value }));
vi.mock('@/components/entity-link', () => ({
  EntityLink: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

import { InvoiceRefundsCard } from '../InvoiceRefundsCard';

function renderCard(): void {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <InvoiceRefundsCard invoiceId="inv_1" timezone="UTC" />
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('InvoiceRefundsCard', () => {
  it('lists a refund as money paid back, linked to the payment of its session', async () => {
    h.get.mockResolvedValue([
      {
        id: 'provider:1:re_1',
        refundedAt: '2026-12-01T10:00:00Z',
        amountCents: 190,
        currency: 'USD',
        state: 'succeeded',
        reference: 're_1',
        sessionId: 'ses_1',
        reservationId: null,
      },
    ]);
    renderCard();
    const card = within(await screen.findByTestId('invoice-refunds-card'));
    expect(card.getByText('-$1.90')).toBeTruthy();
    expect(card.getByRole('link').getAttribute('href')).toBe('/sessions/ses_1?tab=payment');
  });

  it('shows nothing on an invoice without refunds', async () => {
    h.get.mockResolvedValue([]);
    renderCard();
    await waitFor(() => {
      expect(h.get).toHaveBeenCalledWith('/v1/invoices/inv_1/refunds');
    });
    expect(screen.queryByTestId('invoice-refunds-card')).toBeNull();
  });
});
