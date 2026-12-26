// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the session page says about money and the end of a session: the cost card, and what is
// still owed after a failed payment.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';
import en from '@/i18n/locales/en.json';

const { apiMock, perms } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn() },
  perms: new Set<string>(),
}));

function text(key: string, values: Record<string, string> = {}): string {
  let value: unknown = en;
  for (const part of key.split('.')) value = (value as Record<string, unknown> | undefined)?.[part];
  return typeof value === 'string'
    ? value.replaceAll(/\{\{(\w+)\}\}/g, (_, name: string) => values[name] ?? '')
    : key;
}

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: text,
    i18n: { language: 'en', exists: (key: string) => text(key) !== key },
  }),
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: (p: string) => perms.has(p),
  useHasCompanyWidePermission: (p: string) => perms.has(p),
  useAuth: <T,>(select: (s: { permissions: string[] }) => T): T =>
    select({ permissions: [...perms] }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/components/entity-link', () => ({
  EntityLink: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));

import { SessionCostCard, type SessionCost } from '@/components/session/SessionCostCard';
import { SessionOwedNotice, type SessionOwed } from '@/components/session/SessionOwedNotice';

beforeEach(() => {
  perms.clear();
  apiMock.post.mockReset();
});
afterEach(cleanup);

const COST: SessionCost = {
  totalCents: 1190,
  netCents: 1000,
  taxLines: [{ taxRate: 0.19, taxCents: 190 }],
  costLines: [
    { part: 'energy', grossCents: 952 },
    { part: 'session', grossCents: 238 },
  ],
  tariffs: [
    { id: 'trf_1', name: 'Night', pricingGroupId: 'pgr_1', pricingGroupName: 'Public Prices' },
  ],
};

function renderCost(cost: SessionCost, active = false): string {
  render(<SessionCostCard cost={cost} currency="USD" active={active} />);
  return screen.getByTestId('session-cost-card').textContent;
}

describe('SessionCostCard', () => {
  it('lists the tariff, each part, the total and the tax as the API sent them', () => {
    const card = renderCost(COST);
    expect(card).toContain('Energy (incl. tax)$9.52');
    expect(card).toContain('Start fee (incl. tax)$2.38');
    expect(card).toContain('Total (incl. tax)$11.90');
    expect(card).toContain('Total (excl. tax)$10.00');
    expect(card).toContain('Tax 19%$1.90');
    expect(screen.getByRole('link').getAttribute('href')).toBe('/pricing/pgr_1/tariffs/trf_1');
  });

  it('says so when only the total was stored', () => {
    expect(renderCost({ ...COST, costLines: null })).toContain(en.sessionCost.totalOnly);
  });

  it('names the limit that capped the cost', () => {
    const text = renderCost({ ...COST, costLines: null, limitCapped: true });
    expect(text).toContain(en.sessionCost.limitCapped.replace('{{total}}', '$11.90'));
    expect(text).not.toContain(en.sessionCost.totalOnly);
  });

  it('calls the total of a running session the total so far', () => {
    expect(renderCost(COST, true)).toContain('Total so far (incl. tax)');
  });
});

const OWED: SessionOwed = {
  cents: 1190,
  currency: 'USD',
  invoiceId: null,
  invoiceable: true,
  costCents: 1590,
  driverId: 'drv_1',
};

function InvoicePage(): React.JSX.Element {
  return <p>{`page of ${useParams().id ?? ''}`}</p>;
}

function renderOwed(owed: SessionOwed): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<SessionOwedNotice sessionId="ses_1" owed={owed} />} />
          <Route path="/invoices/:id" element={<InvoicePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('SessionOwedNotice', () => {
  it('asks with the amount and the missing address, then creates the invoice', async () => {
    perms.add('invoices:write');
    perms.add('drivers:read');
    apiMock.get.mockResolvedValue({ billingStreet: null, billingCity: 'Berlin' });
    apiMock.post.mockResolvedValue({ invoice: { id: 'inv_1' }, lineItems: [] });
    renderOwed(OWED);
    expect(screen.getByText('Still owed: $11.90')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Generate Invoice' }));
    // Nothing is issued before the question is answered (browser test 2026-12-24, E3).
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.getByRole('dialog'));
    expect(dialog.textContent).toContain('$15.90');
    expect(await screen.findByTestId('invoice-recipient-address-missing')).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Generate Invoice' }));
    await waitFor(() => {
      expect(screen.getByText('page of inv_1')).toBeTruthy();
    });
    expect(apiMock.post).toHaveBeenCalledWith('/v1/invoices/session/ses_1', {});
  });

  it('links the invoice the session is on instead', () => {
    perms.add('invoices:write');
    renderOwed({ ...OWED, invoiceId: 'inv_2' });
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link').getAttribute('href')).toBe('/invoices/inv_2');
  });

  it('names the amount only without the permission to create invoices', () => {
    renderOwed(OWED);
    expect(screen.getByText('Still owed: $11.90')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
