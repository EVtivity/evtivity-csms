// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Deleting a pricing group: a group in use names who uses it and what price they
// get then, the confirmation is sent only when that was shown, and the default
// group cannot be deleted.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { deleteMock } = vi.hoisted(() => ({ deleteMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null && Object.keys(opts).length > 0 ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { delete: deleteMock, patch: vi.fn() },
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true, useHasCompanyWidePermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

import { PricingGroupDetailsTab } from '@/components/pricing/PricingGroupDetailsTab';
import type { PricingGroup } from '@/lib/types';

const UNUSED = {
  stations: 0,
  sites: 0,
  drivers: 0,
  fleets: 0,
  roamingTariffs: 0,
  defaultGroupName: 'Standard',
};
const onDeleted = vi.fn();

function renderTab(over: Partial<PricingGroup> = {}): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PricingGroupDetailsTab
        group={{
          id: 'pgr_1',
          name: 'Night',
          description: null,
          isDefault: false,
          tariffCount: 0,
          usage: UNUSED,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          ...over,
        }}
        timezone="UTC"
        onDeleted={onDeleted}
      />
    </QueryClientProvider>,
  );
}

function confirmDelete(): void {
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'common.delete' }),
  );
}

beforeEach(() => {
  deleteMock.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PricingGroupDetailsTab delete', () => {
  it('names who uses the group and the price they get then, and confirms it', async () => {
    renderTab({ usage: { ...UNUSED, stations: 3, fleets: 1 } });
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    const notice = screen.getByTestId('pricing-group-in-use').textContent;
    expect(notice).toContain('pricing.groupUsers.stations');
    expect(notice).toContain('pricing.groupUsers.fleets');
    expect(notice).not.toContain('pricing.groupUsers.drivers');
    expect(notice).toContain('pricing.groupInUseNextPrice:{"group":"Standard"}');
    confirmDelete();
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith(
        '/v1/pricing-groups/pgr_1?confirmedStations=3&confirmedFleets=1',
      );
    });
  });

  it('says that the roaming tariffs of the group go with it', async () => {
    renderTab({ usage: { ...UNUSED, roamingTariffs: 2 } });
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    const notice = screen.getByTestId('pricing-group-in-use').textContent;
    expect(notice).toContain('pricing.groupUsers.roamingTariffs');
    expect(notice).toContain('pricing.groupInUseRoaming');
    confirmDelete();
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith('/v1/pricing-groups/pgr_1?confirmedRoamingTariffs=2');
    });
  });

  it('says that charging is free where no other group applies and there is no default', () => {
    renderTab({ usage: { ...UNUSED, sites: 1, defaultGroupName: null } });
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    expect(screen.getByTestId('pricing-group-in-use').textContent).toContain(
      'pricing.groupInUseNoDefault',
    );
  });

  it('confirms no use it did not show', async () => {
    renderTab();
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    expect(screen.queryByTestId('pricing-group-in-use')).toBeNull();
    confirmDelete();
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith('/v1/pricing-groups/pgr_1');
    });
  });

  it('does not delete the default group and says why', () => {
    renderTab({ isDefault: true });
    expect(screen.getByRole('button', { name: 'common.delete' })).toHaveProperty('disabled', true);
    expect(screen.getAllByText('pricing.defaultGroupNoDelete').length).toBeGreaterThan(0);
  });
});
