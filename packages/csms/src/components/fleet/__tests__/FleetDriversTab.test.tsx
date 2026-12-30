// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const h = vi.hoisted(() => ({
  get: vi.fn(),
  del: vi.fn(),
  perms: new Set<string>(),
  fleetUser: false,
  allSites: true,
}));

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (p: string) => h.perms.has(p),
    useIsFleetUser: () => h.fleetUser,
    useHasAllSiteAccess: () => h.allSites,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, o?: { name?: string }) => (o?.name != null ? `${key} ${o.name}` : key),
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return { api: { get: h.get, post: vi.fn(), patch: vi.fn(), delete: h.del }, ApiError };
});
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDate: (value: string) => value,
  formatDateTime: (value: string) => value,
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { ApiError } from '@/lib/api';
import { FleetDriversTab } from '../FleetDriversTab';

function mockGets(): void {
  h.get.mockImplementation((url: string) =>
    Promise.resolve(
      url.includes('/invitations')
        ? {
            data: [
              {
                id: 'inv_1',
                email: 'new@example.com',
                status: 'pending',
                inviterName: null,
                createdAt: '2026-12-01T00:00:00Z',
                expiresAt: '2026-12-08T00:00:00Z',
                respondedAt: null,
              },
            ],
            total: 1,
          }
        : {
            data: [
              {
                id: 'drv_1',
                firstName: 'Ana',
                lastName: 'Lee',
                email: null,
                phone: null,
                isActive: true,
                createdAt: '2026-01-01T00:00:00Z',
              },
            ],
            total: 1,
          },
    ),
  );
}

function renderTab(canManageMembers: boolean): void {
  mockGets();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/fleets/flt_1']}>
        <FleetDriversTab fleetId="flt_1" canManageMembers={canManageMembers} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The Remove button of a member row (the row's only plain button; the billing switch is a switch). */
async function removeButtons(): Promise<HTMLElement[]> {
  const row = await screen.findByTestId('driver-row-drv_1');
  return within(row).queryAllByRole('button');
}

function invitationsRequested(): boolean {
  return h.get.mock.calls.some((c) => String(c[0]).includes('/invitations'));
}

afterEach(() => {
  cleanup();
  h.get.mockReset();
  h.del.mockReset();
  h.perms = new Set();
  h.fleetUser = false;
  h.allSites = true;
});

describe('FleetDriversTab member actions', () => {
  it('shows a refused removal in the question and closes it once the driver is removed', async () => {
    h.perms = new Set(['fleets:read', 'fleets:write']);
    h.del.mockRejectedValueOnce(
      new ApiError(404, { error: 'Driver not in fleet', code: 'DRIVER_NOT_FOUND' }),
    );
    h.del.mockResolvedValueOnce({});
    renderTab(true);
    const [remove] = await removeButtons();
    fireEvent.click(remove as HTMLElement);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('fleets.confirmRemoveDriver Ana Lee')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'fleets.removeDriver' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(h.del).toHaveBeenCalledWith('/v1/fleets/flt_1/drivers/drv_1');
    fireEvent.click(within(dialog).getByRole('button', { name: 'fleets.removeDriver' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(h.del).toHaveBeenCalledTimes(2);
  });

  it('gives an operator with fleets:write Invite, Remove and the invitations', async () => {
    h.perms = new Set(['fleets:read', 'fleets:write']);
    renderTab(true);
    expect(await removeButtons()).toHaveLength(1);
    expect(screen.getByTestId('fleet-invite-driver')).toBeTruthy();
    expect(screen.getByText('fleets.addDriver')).toBeTruthy();
    expect(await screen.findByTestId('fleet-invitation-inv_1')).toBeTruthy();
    expect(screen.getByTestId('fleet-invitation-revoke-inv_1')).toBeTruthy();
    fireEvent.click(screen.getByTestId('fleet-invite-driver'));
    expect(await screen.findByText('fleets.invitations.inviteTitle')).toBeTruthy();
  });

  it('gives an operator without fleets:write no Add, Invite, Remove or Revoke', async () => {
    h.perms = new Set(['fleets:read']);
    renderTab(true);
    expect(await removeButtons()).toHaveLength(0);
    expect(screen.queryByTestId('fleet-invite-driver')).toBeNull();
    expect(screen.queryByText('fleets.addDriver')).toBeNull();
    expect(await screen.findByTestId('fleet-invitation-inv_1')).toBeTruthy();
    expect(screen.queryByTestId('fleet-invitation-revoke-inv_1')).toBeNull();
  });

  it('gives an operator who may not change this fleet no Invite, Remove or invitations', async () => {
    h.perms = new Set(['fleets:read', 'fleets:write']);
    h.allSites = false;
    renderTab(false);
    expect(await removeButtons()).toHaveLength(0);
    expect(screen.queryByTestId('fleet-invite-driver')).toBeNull();
    expect(invitationsRequested()).toBe(false);
  });

  it('gives a fleet user with fleetMembers:write Invite, Remove and Revoke', async () => {
    h.fleetUser = true;
    h.perms = new Set(['fleets:read', 'fleetMembers:read', 'fleetMembers:write']);
    renderTab(false);
    expect(await removeButtons()).toHaveLength(1);
    expect(screen.getByTestId('fleet-invite-driver')).toBeTruthy();
    expect(screen.queryByText('fleets.addDriver')).toBeNull();
    expect(await screen.findByTestId('fleet-invitation-revoke-inv_1')).toBeTruthy();
  });

  it('gives a fleet user with fleets:write but not fleetMembers:write no Invite or Remove', async () => {
    h.fleetUser = true;
    h.perms = new Set(['fleets:read', 'fleets:write', 'fleetMembers:read']);
    renderTab(false);
    expect(await removeButtons()).toHaveLength(0);
    expect(screen.queryByTestId('fleet-invite-driver')).toBeNull();
    expect(await screen.findByTestId('fleet-invitation-inv_1')).toBeTruthy();
    expect(screen.queryByTestId('fleet-invitation-revoke-inv_1')).toBeNull();
  });

  it('shows a fleet user without fleetMembers:read no invitations', async () => {
    h.fleetUser = true;
    h.perms = new Set(['fleets:read']);
    renderTab(false);
    await screen.findByTestId('driver-row-drv_1');
    expect(screen.queryByText('fleets.invitations.title')).toBeNull();
    expect(invitationsRequested()).toBe(false);
  });
});
