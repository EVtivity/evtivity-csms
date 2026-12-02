// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

interface FeaturesState {
  features: { fleetEnabled?: boolean } | undefined;
}

const h = vi.hoisted(() => {
  const flags: FeaturesState = { features: { fleetEnabled: true } };
  return {
    get: vi.fn(),
    flags,
    driver: { firstName: 'Ana', lastName: 'Lee', email: 'ana@example.com' },
  };
});

vi.mock('@/lib/api', () => ({ api: { get: h.get } }));
vi.mock('@/hooks/use-portal-features', () => ({
  usePortalFeatures: () => ({ data: h.flags.features }),
}));
vi.mock('@/hooks/use-support-enabled', () => ({ useSupportEnabled: () => true }));
vi.mock('@/lib/avatar', () => ({ useDriverAvatar: () => ({ data: null }) }));
vi.mock('@/components/account/DriverAvatar', () => ({ DriverAvatar: () => null }));
vi.mock('@/lib/auth', () => ({
  useAuth: (selector: (s: { driver: typeof h.driver; logout: () => void }) => unknown) =>
    selector({ driver: h.driver, logout: vi.fn() }),
}));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number }) =>
      opts?.count != null ? `${key}:${String(opts.count)}` : key,
    i18n: { language: 'en', changeLanguage: vi.fn() },
  }),
}));

import { FleetInvitationsNotice } from '../FleetInvitationsNotice';
import { Account } from '@/pages/Account';
import { FLEET_INVITATIONS_QUERY_KEY } from '@/lib/fleet-invitations';

function renderAt(element: React.JSX.Element, cached?: unknown[]): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (cached != null) queryClient.setQueryData(FLEET_INVITATIONS_QUERY_KEY, cached);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={element} />
          <Route path="/fleet-invitations" element={<p>invitations page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  h.get.mockReset();
  h.flags.features = { fleetEnabled: true };
});

describe('FleetInvitationsNotice', () => {
  it('shows the pending count while Fleets is on and opens the invitations', async () => {
    h.get.mockResolvedValue([{ id: 'inv_1' }, { id: 'inv_2' }]);
    renderAt(<FleetInvitationsNotice />);
    const notice = await screen.findByTestId('fleet-invitations-notice');
    expect(h.get).toHaveBeenCalledWith('/v1/portal/fleet-invitations');
    expect(notice.textContent).toBe('fleetInvitations.notice:2');
    fireEvent.click(notice);
    expect(await screen.findByText('invitations page')).toBeTruthy();
  });

  it('shows nothing without pending invitations', async () => {
    h.get.mockResolvedValue([]);
    renderAt(<FleetInvitationsNotice />);
    await waitFor(() => {
      expect(h.get).toHaveBeenCalled();
    });
    expect(screen.queryByTestId('fleet-invitations-notice')).toBeNull();
  });

  it.each([
    ['off', { fleetEnabled: false }],
    ['unknown', undefined],
  ])('neither asks nor shows anything while Fleets is %s', async (_state, features) => {
    h.flags.features = features;
    h.get.mockResolvedValue([{ id: 'inv_1' }]);
    renderAt(<FleetInvitationsNotice />);
    // Let a query that should not run have a chance to start.
    await Promise.resolve();
    expect(h.get).not.toHaveBeenCalled();
    expect(screen.queryByTestId('fleet-invitations-notice')).toBeNull();
  });

  it('hides invitations read earlier once Fleets is off', () => {
    h.flags.features = { fleetEnabled: false };
    renderAt(<FleetInvitationsNotice />, [{ id: 'inv_1' }]);
    expect(screen.queryByTestId('fleet-invitations-notice')).toBeNull();
  });
});

describe('Account fleet invitations row', () => {
  it('shows the pending count on the Fleet Invitations row', async () => {
    h.get.mockResolvedValue([{ id: 'inv_1' }, { id: 'inv_2' }, { id: 'inv_3' }]);
    renderAt(<Account />);
    expect((await screen.findByTestId('account-row-count')).textContent).toBe('3');
    expect(h.get).toHaveBeenCalledWith('/v1/portal/fleet-invitations');
  });

  it('shows no count without pending invitations', async () => {
    h.get.mockResolvedValue([]);
    renderAt(<Account />);
    await waitFor(() => {
      expect(h.get).toHaveBeenCalled();
    });
    expect(screen.queryByTestId('account-row-count')).toBeNull();
  });

  it('lists Fleet Invitations while Fleets is on and opens the page', async () => {
    h.get.mockResolvedValue([]);
    renderAt(<Account />);
    fireEvent.click(screen.getByRole('button', { name: 'fleetInvitations.title' }));
    expect(await screen.findByText('invitations page')).toBeTruthy();
  });

  it('has no Fleet Invitations row while Fleets is off', () => {
    h.flags.features = { fleetEnabled: false };
    renderAt(<Account />);
    expect(screen.getByRole('button', { name: 'account.paymentMethods' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'fleetInvitations.title' })).toBeNull();
  });
});
