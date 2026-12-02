// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), toast: vi.fn() }));

vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly body: unknown,
    ) {
      super(`API error ${String(status)}`);
    }
  }
  return { api: { get: h.get, post: h.post }, ApiError };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock('@/lib/timezone', () => ({ useDriverTimezone: () => 'UTC' }));
// Keys with their values, error codes as "translated:<key>".
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      key.startsWith('errors.')
        ? `translated:${key}`
        : opts == null
          ? key
          : `${key}:${Object.values(opts).map(String).join(',')}`,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}));

import { ApiError } from '@/lib/api';
import { formatDay } from '@/lib/utils';
import type { FleetInvitationView } from '@/lib/fleet-invitations';
import { FleetInvitations } from '../FleetInvitations';

function invitation(over: Partial<FleetInvitationView> = {}): FleetInvitationView {
  return {
    id: 'inv_1',
    fleetName: 'Northwind Vans',
    companyName: 'Northwind Logistics',
    operatorName: 'EV Network',
    inviterName: 'Fleet Lead',
    expiresAt: '2026-12-08T10:00:00.000Z',
    billing: { mode: 'account', fleetName: 'Northwind Vans', invoicedTo: 'fleet' },
    ...over,
  };
}

function renderPage(): QueryClient {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/fleet-invitations']}>
        <FleetInvitations />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return queryClient;
}

async function answer(action: 'accept' | 'decline'): Promise<HTMLElement> {
  const card = await screen.findByTestId('fleet-invitation-inv_1');
  fireEvent.click(within(card).getByRole('button', { name: `fleetInvitations.${action}` }));
  return screen.findByRole('dialog');
}

afterEach(() => {
  cleanup();
  h.get.mockReset();
  h.post.mockReset();
  h.toast.mockReset();
});

describe('FleetInvitations', () => {
  it('shows the company, fleet, sender, who pays and expiry of each invitation', async () => {
    h.get.mockResolvedValue([invitation()]);
    renderPage();
    const card = await screen.findByTestId('fleet-invitation-inv_1');
    expect(h.get).toHaveBeenCalledWith('/v1/portal/fleet-invitations');
    expect(within(card).getByText('Northwind Vans')).toBeTruthy();
    expect(within(card).getByText('fleetInvitations.company:Northwind Logistics')).toBeTruthy();
    expect(within(card).getByText('fleetInvitations.invitedBy:Fleet Lead')).toBeTruthy();
    expect(within(card).getByText('fleetInvitations.billingFleet:Northwind Vans')).toBeTruthy();
    expect(
      within(card).getByText(
        `fleetInvitations.expires:${formatDay('2026-12-08T10:00:00.000Z', 'UTC')}`,
      ),
    ).toBeTruthy();
  });

  it('leaves out the sender when the invitation names none', async () => {
    h.get.mockResolvedValue([invitation({ inviterName: null })]);
    renderPage();
    const card = await screen.findByTestId('fleet-invitation-inv_1');
    expect(within(card).queryByText(/fleetInvitations\.invitedBy/)).toBeNull();
  });

  it('shows the empty state without invitations', async () => {
    h.get.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText('fleetInvitations.empty')).toBeTruthy();
  });

  it('accepts only after the confirmation and refreshes the billing', async () => {
    h.get.mockResolvedValue([invitation()]);
    h.post.mockResolvedValue({ success: true });
    const queryClient = renderPage();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const dialog = await answer('accept');
    expect(within(dialog).getByText('fleetInvitations.acceptConfirm')).toBeTruthy();
    expect(h.post).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'fleetInvitations.accept' }));
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledWith('/v1/portal/fleet-invitations/inv_1/accept', {});
    });
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledWith({
        variant: 'success',
        title: 'fleetInvitations.accepted',
      });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['portal-driver-billing'] });
  });

  it('declines only after the confirmation', async () => {
    h.get.mockResolvedValue([invitation()]);
    h.post.mockResolvedValue({ success: true });
    renderPage();
    const dialog = await answer('decline');
    expect(within(dialog).getByText('fleetInvitations.declineConfirm')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'fleetInvitations.decline' }));
    await waitFor(() => {
      expect(h.post).toHaveBeenCalledWith('/v1/portal/fleet-invitations/inv_1/decline', {});
    });
    expect(h.post).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the confirmation is cancelled', async () => {
    h.get.mockResolvedValue([invitation()]);
    renderPage();
    const dialog = await answer('accept');
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(h.post).not.toHaveBeenCalled();
  });

  it.each([
    [404, 'FLEET_INVITATION_NOT_FOUND'],
    [409, 'FLEET_INVITATION_NOT_PENDING'],
  ])('shows a %i answer as its error and reloads the list', async (status, code) => {
    h.get.mockResolvedValueOnce([invitation()]).mockResolvedValue([]);
    h.post.mockRejectedValue(new ApiError(status, { error: 'Refused', code }));
    renderPage();
    const dialog = await answer('accept');
    fireEvent.click(within(dialog).getByRole('button', { name: 'fleetInvitations.accept' }));
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledWith({
        variant: 'destructive',
        title: `translated:errors.${code}`,
      });
    });
    // The closed invitation leaves the list after the reload.
    expect(await screen.findByText('fleetInvitations.empty')).toBeTruthy();
    expect(h.get).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
