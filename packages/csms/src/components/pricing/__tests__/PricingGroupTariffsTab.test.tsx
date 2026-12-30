// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The tariff table marks a tariff that is not active: it prices no session, and without a mark
// nobody can tell it from an active one.

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true, useHasCompanyWidePermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { PricingGroupTariffsTab } from '@/components/pricing/PricingGroupTariffsTab';

const tariff = (id: string, isActive: boolean) => ({
  id,
  pricingGroupId: 'pgr_1',
  name: id,
  pricePerKwh: '0.30',
  pricePerMinute: null,
  pricePerSession: null,
  isActive,
  idleFeePricePerMinute: null,
  reservationFeePerMinute: null,
  taxRate: null,
  restrictions: null,
  priority: 0,
  isDefault: isActive,
  chargingType: 'both',
  siteIds: null,
  createdAt: '2026-01-01T00:00:00Z',
});

afterEach(cleanup);

it('marks only the tariff that is not active', async () => {
  getMock.mockImplementation((path: string) =>
    Promise.resolve(path.endsWith('/tariffs') ? [tariff('old', false), tariff('new', true)] : {}),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <PricingGroupTariffsTab groupId="pgr_1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  const old = await screen.findByTestId('tariff-row-old');
  expect(within(old).getByText('pricing.inactive')).toBeTruthy();
  expect(within(screen.getByTestId('tariff-row-new')).queryByText('pricing.inactive')).toBeNull();
});
