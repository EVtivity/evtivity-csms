// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

const h = vi.hoisted(() => ({ get: vi.fn(), permissions: new Set<string>() }));

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (p: string) => h.permissions.has(p),
    useHasAllSiteAccess: () => true,
    useIsFleetUser: () => false,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({ ApiError: class ApiError extends Error {}, api: { get: h.get } }));
vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({
    flags: { reservationEnabled: true },
    isLoading: false,
    isLoaded: true,
  }),
}));
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => value,
}));
vi.mock('@/components/entity-nav-buttons', () => ({ EntityNavButtons: () => null }));
vi.mock('@/components/EntityHistoryTab', () => ({
  EntityHistoryTab: () => <p>driver history</p>,
}));
vi.mock('@/components/PaymentMethodForm', () => ({ PaymentMethodForm: () => null }));
vi.mock('@/components/SessionsTable', () => ({ SESSION_SORT_KEYS: [], SessionsTable: () => null }));
vi.mock('@/components/TokensTable', () => ({ TokensTable: () => null }));
vi.mock('@/components/VehiclesTable', () => ({ VehiclesTable: () => null }));
vi.mock('@/components/AuthorizeLogView', () => ({ AuthorizeLogView: () => null }));
vi.mock('@/components/driver/DriverDetailsTab', () => ({ DriverDetailsTab: () => null }));
vi.mock('@/components/driver/DriverInvoicesTab', () => ({ DriverInvoicesTab: () => null }));
vi.mock('@/components/driver/DriverLegalTab', () => ({ DriverLegalTab: () => null }));
vi.mock('@/components/driver/DriverPricingTab', () => ({ DriverPricingTab: () => null }));
vi.mock('@/components/driver/DriverReservationsTab', () => ({ DriverReservationsTab: () => null }));

import { DriverDetail } from '../DriverDetail';

const PAYMENT_METHODS = '/v1/drivers/drv_1/payment-methods';

async function openTab(tab: string, ...permissions: string[]): Promise<void> {
  h.permissions = new Set(['drivers:read', ...permissions]);
  window.history.replaceState(null, '', `/drivers/drv_1?tab=${tab}`);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[`/drivers/drv_1?tab=${tab}`]}>
        <Routes>
          <Route path="/drivers/:id" element={<DriverDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('Ana Lee');
}

const requested = (url: string): boolean => h.get.mock.calls.some((call) => call[0] === url);

beforeEach(() => {
  h.get.mockReset().mockImplementation((url: string) => {
    if (url === '/v1/drivers/drv_1') {
      return Promise.resolve({
        id: 'drv_1',
        firstName: 'Ana',
        lastName: 'Lee',
        email: null,
        phone: null,
        language: 'en',
        isActive: true,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      });
    }
    return Promise.resolve(url.includes('/sessions') ? { data: [], total: 0 } : []);
  });
});

afterEach(() => {
  cleanup();
});

describe('the tabs of a driver that need a permission', () => {
  it('shows the payment methods with payments:read', async () => {
    await openTab('payment-methods', 'payments:read');
    expect(screen.getByRole('tab', { name: 'payments.paymentMethods' })).toBeTruthy();
    await waitFor(() => {
      expect(requested(PAYMENT_METHODS)).toBe(true);
    });
  });

  it('has no Payment Methods tab without payments:read, and never asks for them', async () => {
    await openTab('payment-methods');
    expect(screen.queryByRole('tab', { name: 'payments.paymentMethods' })).toBeNull();
    await waitFor(() => {
      expect(requested('/v1/drivers/drv_1/vehicles')).toBe(true);
    });
    expect(requested(PAYMENT_METHODS)).toBe(false);
  });

  it('opens the history from the address only with audit:read', async () => {
    await openTab('history', 'audit:read');
    expect(screen.getByText('driver history')).toBeTruthy();
    cleanup();
    await openTab('history');
    expect(screen.queryByRole('tab', { name: 'audit.history' })).toBeNull();
    expect(screen.queryByText('driver history')).toBeNull();
  });
});
