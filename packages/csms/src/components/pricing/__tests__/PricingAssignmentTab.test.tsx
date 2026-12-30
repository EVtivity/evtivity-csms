// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock, deleteMock } = vi.hoisted(() => ({ getMock: vi.fn(), deleteMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true, useHasCompanyWidePermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, delete: deleteMock },
}));
vi.mock('@/components/pricing-schedule-card', () => ({ PricingScheduleCard: () => null }));

import { ApiError } from '@/lib/api';
import { PricingAssignmentTab } from '../PricingAssignmentTab';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PricingAssignmentTab', () => {
  it('keeps the question open and about its group while the page reads another state', async () => {
    getMock.mockResolvedValueOnce({ id: 'pgr_1', name: 'Day', isDefault: false });
    getMock.mockResolvedValue({ id: 'pgr_2', name: 'Night', isDefault: false });
    deleteMock.mockRejectedValue(
      new ApiError(404, { error: 'x', code: 'PRICING_ASSIGNMENT_NOT_FOUND' }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <PricingAssignmentTab resourceType="station" resourceId="sta_1" assignUrl="/x" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'pricing.removeGroup' }));
    await client.invalidateQueries();
    expect(await screen.findByText('Night')).toBeTruthy();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'pricing.removeGroup' }));
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith('/v1/stations/sta_1/pricing-groups/pgr_1');
      // Read again after the refusal.
      expect(getMock).toHaveBeenCalledTimes(3);
    });
  });
});
