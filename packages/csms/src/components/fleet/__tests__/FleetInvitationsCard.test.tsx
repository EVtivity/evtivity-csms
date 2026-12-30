// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ get: vi.fn(), del: vi.fn(), toast: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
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
  return { api: { get: h.get, delete: h.del }, ApiError };
});
vi.mock('@/lib/timezone', () => ({
  useUserTimezone: () => 'UTC',
  formatDateTime: (value: string) => `at ${value}`,
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: h.toast }) }));

import { ApiError } from '@/lib/api';
import {
  FleetInvitationsCard,
  type FleetInvitation,
  type FleetInvitationStatus,
} from '../FleetInvitationsCard';

const STATUSES: FleetInvitationStatus[] = ['pending', 'accepted', 'declined', 'revoked', 'expired'];

function invitation(status: FleetInvitationStatus): FleetInvitation {
  return {
    id: `inv_${status}`,
    email: `${status}@example.com`,
    status,
    inviterName: status === 'pending' ? 'Fleet Lead' : null,
    createdAt: '2026-12-01T10:00:00.000Z',
    expiresAt: '2026-12-08T10:00:00.000Z',
    respondedAt: null,
  };
}

function renderCard(canWrite: boolean): void {
  h.get.mockResolvedValue({ data: STATUSES.map(invitation), total: STATUSES.length });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <FleetInvitationsCard fleetId="flt_1" canWrite={canWrite} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  h.get.mockReset();
  h.del.mockReset();
  h.toast.mockReset();
});

describe('FleetInvitationsCard', () => {
  it('lists the invitations of the fleet with their sender, dates and status', async () => {
    renderCard(true);
    const pending = await screen.findByTestId('fleet-invitation-inv_pending');
    expect(h.get).toHaveBeenCalledWith('/v1/fleets/flt_1/invitations?page=1&limit=10');
    expect(within(pending).getByText('pending@example.com')).toBeTruthy();
    expect(within(pending).getByText('Fleet Lead')).toBeTruthy();
    expect(within(pending).getByText('at 2026-12-01T10:00:00.000Z')).toBeTruthy();
    expect(within(pending).getByText('at 2026-12-08T10:00:00.000Z')).toBeTruthy();
    for (const status of STATUSES) {
      const row = screen.getByTestId(`fleet-invitation-inv_${status}`);
      expect(within(row).getByText(`fleets.invitations.status.${status}`)).toBeTruthy();
    }
  });

  it('offers Revoke on pending invitations only', async () => {
    renderCard(true);
    await screen.findByTestId('fleet-invitation-inv_pending');
    expect(screen.getByTestId('fleet-invitation-revoke-inv_pending')).toBeTruthy();
    for (const status of STATUSES.filter((s) => s !== 'pending')) {
      expect(screen.queryByTestId(`fleet-invitation-revoke-inv_${status}`)).toBeNull();
    }
  });

  it('offers no Revoke to a reader without write access', async () => {
    renderCard(false);
    await screen.findByTestId('fleet-invitation-inv_pending');
    expect(screen.queryByTestId('fleet-invitation-revoke-inv_pending')).toBeNull();
  });

  it('revokes only after the confirmation, with DELETE on the invitation', async () => {
    h.del.mockResolvedValue(undefined);
    renderCard(true);
    fireEvent.click(await screen.findByTestId('fleet-invitation-revoke-inv_pending'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('fleets.invitations.revokeConfirm')).toBeTruthy();
    expect(h.del).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'fleets.invitations.revoke' }));
    await waitFor(() => {
      expect(h.del).toHaveBeenCalledWith('/v1/fleets/flt_1/invitations/inv_pending');
    });
    expect(h.del).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(h.toast).toHaveBeenCalledWith({
        title: 'fleets.invitations.revoked',
        variant: 'success',
      });
    });
  });

  it('sends nothing when the confirmation is cancelled', async () => {
    renderCard(true);
    fireEvent.click(await screen.findByTestId('fleet-invitation-revoke-inv_pending'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(h.del).not.toHaveBeenCalled();
  });

  it('shows a refused revoke in the question, which stays open, and reads the list again', async () => {
    h.del.mockRejectedValue(
      new ApiError(409, { error: 'No longer open', code: 'FLEET_INVITATION_NOT_PENDING' }),
    );
    renderCard(true);
    fireEvent.click(await screen.findByTestId('fleet-invitation-revoke-inv_pending'));
    const dialog = await screen.findByRole('dialog');
    h.get.mockResolvedValue({ data: [invitation('accepted')], total: 1 });
    fireEvent.click(within(dialog).getByRole('button', { name: 'fleets.invitations.revoke' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('No longer open');
    expect(h.toast).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByTestId('fleet-invitation-revoke-inv_pending')).toBeNull();
    });
    expect(screen.getByRole('dialog')).toBe(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});
