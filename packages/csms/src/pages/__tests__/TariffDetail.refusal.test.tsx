// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const h = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: h.get, patch: h.patch },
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

import { ApiError } from '@/lib/api';
import { TariffDetail } from '../TariffDetail';

const TARIFF = {
  id: 'trf_1',
  pricingGroupId: 'pgr_1',
  name: 'Day',
  pricePerKwh: '0.30',
  pricePerMinute: null,
  pricePerSession: null,
  isActive: true,
  idleFeePricePerMinute: null,
  reservationFeePerMinute: null,
  taxRate: null,
  restrictions: null,
  priority: 0,
  isDefault: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

beforeEach(() => {
  h.get.mockImplementation((url: string) =>
    Promise.resolve(
      url.endsWith('/trf_1')
        ? TARIFF
        : url.endsWith('/tariffs')
          ? [TARIFF]
          : { siteAvailabilityAllowed: false },
    ),
  );
  h.patch.mockRejectedValue(new ApiError(409, { error: 'Overlap', code: 'TARIFF_OVERLAP' }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/pricing/pgr_1/tariffs/trf_1']}>
        <Routes>
          <Route path="/pricing/:id/tariffs/:tariffId" element={<TariffDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('a refused tariff change', () => {
  it('is announced, and gone with the values that Cancel dropped', async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }));
    fireEvent.change(screen.getByLabelText('common.name'), { target: { value: 'Night' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(await screen.findByRole('alert')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }));
    expect(screen.getByLabelText<HTMLInputElement>('common.name').value).toBe('Day');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
