// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18next from 'i18next';

vi.mock('react-router', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { rate?: string }) =>
      key === 'invoices.taxRateValue' ? `${String(options?.rate)}%` : key,
  }),
}));

const access = vi.hoisted(() => ({ canWrite: true }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  return {
    useHasCompanyWidePermission: () => access.canWrite,
    useAuth: mockUseAuth({ useHasPermission: () => access.canWrite }),
  };
});

vi.mock('@/lib/api', () => ({
  api: {
    get: vi.fn().mockResolvedValue([
      {
        id: 'trf_000000000001',
        pricingGroupId: 'pgr_000000000001',
        name: 'Standard',
        pricePerKwh: '0.49',
        pricePerMinute: null,
        pricePerSession: '1.5',
        isActive: true,
        idleFeePricePerMinute: null,
        reservationFeePerMinute: null,
        taxRate: '0.19',
        restrictions: null,
        priority: 0,
        isDefault: true,
        createdAt: '2026-09-30T00:00:00Z',
      },
    ]),
  },
}));

import { PricingGroupTariffsTab } from '../pricing/PricingGroupTariffsTab';

function renderTab(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <PricingGroupTariffsTab groupId="pgr_000000000001" />
    </QueryClientProvider>,
  );
}

describe('PricingGroupTariffsTab', () => {
  beforeAll(async () => {
    await i18next.init({ lng: 'en', resources: {} });
  });

  afterEach(async () => {
    cleanup();
    access.canWrite = true;
    await i18next.changeLanguage('en');
  });

  it('shows Create tariff to a user who can write company-wide pricing', async () => {
    renderTab();
    await screen.findByText('19%');
    expect(screen.getByText('pricing.createTariff')).toBeDefined();
  });

  it('hides Create tariff from a site-restricted user', async () => {
    access.canWrite = false;
    renderTab();
    await screen.findByText('19%');
    expect(screen.queryByText('pricing.createTariff')).toBeNull();
  });

  it('shows stored prices with the decimal separator of the UI language', async () => {
    await i18next.changeLanguage('de');
    renderTab();
    expect(await screen.findByText('0,49')).toBeDefined();
    expect(screen.getByText('1,5')).toBeDefined();
  });

  it('shows the tax rate as a percentage, not the stored fraction', async () => {
    await i18next.changeLanguage('en');
    renderTab();
    expect(await screen.findByText('19%')).toBeDefined();
    expect(screen.queryByText('0.19')).toBeNull();
  });

  it('keeps "." for English', async () => {
    await i18next.changeLanguage('en');
    renderTab();
    expect(await screen.findByText('0.49')).toBeDefined();
  });
});
