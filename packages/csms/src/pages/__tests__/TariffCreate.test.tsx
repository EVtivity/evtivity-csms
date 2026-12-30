// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const h = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  tariffs: [] as unknown[],
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get, post: h.post },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true, useHasCompanyWidePermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/hooks/use-company-currency', () => ({
  useCompanyCurrency: () => ({ currency: 'EUR' }),
}));
vi.mock('@/hooks/use-company-tax-basis', () => ({ useCompanyTaxBasis: () => 'net' }));

import { TariffCreate } from '../TariffCreate';

let client: QueryClient;

beforeEach(() => {
  h.tariffs = [];
  h.get.mockImplementation((url: string) =>
    Promise.resolve(url.endsWith('/tariffs') ? h.tariffs : { siteAvailabilityAllowed: false }),
  );
  h.post.mockResolvedValue({ id: 'trf_1' });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/pricing/pgr_1/tariffs/new']}>
        <Routes>
          <Route path="/pricing/:id/tariffs/new" element={<TariffCreate />} />
          <Route path="/pricing/:id" element={<p>tariff list</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function type(label: RegExp | string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function create(): void {
  fireEvent.click(screen.getByRole('button', { name: 'common.create' }));
}

describe('TariffCreate', () => {
  it('sends a tax rate typed in percent as the stored fraction and refreshes the list', async () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    type('common.name', 'Day');
    type('pricing.pricePerKwh', '0.49');
    type('pricing.taxRatePercent', '19');
    create();
    await screen.findByText('tariff list');
    expect(h.post).toHaveBeenCalledWith(
      '/v1/pricing-groups/pgr_1/tariffs',
      expect.objectContaining({ taxRate: '0.19', pricePerKwh: '0.49' }),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['tariffs'] });
  });

  it('names the missing end of a time range instead of sending it', () => {
    type('common.name', 'Night');
    type('pricing.tariffType', 'time');
    type('pricing.startTime', '20:00');
    create();
    expect(screen.getAllByText('validation.required').length).toBeGreaterThan(0);
    expect(h.post).not.toHaveBeenCalled();
  });

  it.each([
    ['1000000', 'validation.max'],
    ['0.12345', 'validation.numberDecimals'],
    ['-1', 'validation.numberNegative'],
  ])('names the price %s at the field instead of sending it', (price, message) => {
    type('common.name', 'Day');
    type('pricing.pricePerKwh', price);
    create();
    // One message at the field, the exact one.
    expect(screen.getAllByText(message)).toHaveLength(1);
    expect(screen.queryByText('validation.invalidNumber')).toBeNull();
    expect(h.post).not.toHaveBeenCalled();
  });

  it('asks once before an unusually high price', async () => {
    type('common.name', 'Slip');
    type('pricing.pricePerKwh', '4900');
    create();
    expect(h.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'pricing.saveAnyway' }));
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(1);
    });
  });
});

describe('TariffCreate tax rate', () => {
  it('asks when the rate is below 1 percent, as 0.19 typed for 19 percent', async () => {
    type('common.name', 'Night');
    type('pricing.pricePerKwh', '0.29');
    type('pricing.taxRatePercent', '0.19');
    create();
    expect(screen.getByText('pricing.unusualTaxRate')).toBeTruthy();
    expect(h.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'pricing.saveAnyway' }));
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledTimes(1);
    });
  });
});

describe('TariffCreate in a pricing group whose default tariff has tax', () => {
  it('asks before a tariff without tax', async () => {
    client.setQueryData(['tariffs', 'pgr_1'], [{ id: 't0', isDefault: true, taxRate: '0.19' }]);
    type('common.name', 'Night');
    type('pricing.pricePerKwh', '0.29');
    await waitFor(() => {
      create();
      expect(screen.getByText('pricing.noTaxButDefaultHasTax')).toBeTruthy();
    });
    expect(h.post).not.toHaveBeenCalled();
  });
});
