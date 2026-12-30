// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({
  get: vi.fn(),
  patch: vi.fn(),
  perms: new Set<string>(),
  fleetUser: false,
}));

vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (p: string) => h.perms.has(p),
    useIsFleetUser: () => h.fleetUser,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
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
  return { api: { get: h.get, patch: h.patch }, ApiError };
});
vi.mock('@/hooks/use-company-currency', () => ({
  useCompanyCurrency: () => ({ currency: 'USD', isError: false, refetch: vi.fn() }),
}));
vi.mock('@/components/saved-message', () => ({ useSavedToast: () => vi.fn() }));

import { FleetUsageLimitsCard, type FleetUsageLimits } from '../FleetUsageLimitsCard';

const OPERATOR_WRITE = ['fleets:read', 'fleets:write', 'payments:read', 'payments:write'];

function limits(over: Partial<FleetUsageLimits> = {}): FleetUsageLimits {
  return {
    dailySessionLimit: 10,
    concurrentSessionLimit: null,
    monthlyEnergyLimitKwh: 2000,
    monthlySpendLimitCents: 50_000,
    memberMonthlySpendLimitCents: 5_000,
    usageAlertPercent: 80,
    usage: [
      { kind: 'daily_sessions', limit: 10, used: 3 },
      { kind: 'concurrent_sessions', limit: null, used: 1 },
      { kind: 'energy', limit: 2000, used: 2000 },
      { kind: 'pool_spend', limit: 50_000, used: 1_000 },
    ],
    ...over,
  };
}

function renderCard(data: FleetUsageLimits): void {
  h.get.mockResolvedValue(data);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <FleetUsageLimitsCard fleetId="flt_1" />
    </QueryClientProvider>,
  );
}

async function openEdit(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'common.edit' }));
  return screen.findByRole('dialog');
}

afterEach(() => {
  cleanup();
  h.get.mockReset();
  h.patch.mockReset();
  h.perms = new Set();
  h.fleetUser = false;
});

describe('FleetUsageLimitsCard', () => {
  it('shows each limit with its use, spend rows included with payments:read', async () => {
    h.perms = new Set(['fleets:read', 'payments:read']);
    renderCard(limits());
    expect(await screen.findByText('fleets.usageLimits.daily')).toBeTruthy();
    expect(h.get).toHaveBeenCalledWith('/v1/fleets/flt_1/usage-limits');
    for (const key of ['concurrent', 'energy', 'spend', 'memberSpend', 'alertPercent']) {
      expect(screen.getByText(`fleets.usageLimits.${key}`)).toBeTruthy();
    }
    expect(screen.getByText('fleets.usageLimits.usedToday')).toBeTruthy();
    expect(screen.getByText('fleets.usageLimits.noLimit')).toBeTruthy();
    // The energy limit is reached: its row turns destructive.
    const reached = screen
      .getAllByText('fleets.usageLimits.usedThisMonth')
      .filter((el) => el.className.includes('text-destructive'));
    expect(reached).toHaveLength(1);
  });

  it('hides the spend rows without payments:read', async () => {
    h.perms = new Set(['fleets:read']);
    renderCard(
      limits({
        monthlySpendLimitCents: null,
        memberMonthlySpendLimitCents: null,
        usage: [{ kind: 'daily_sessions', limit: 10, used: 3 }],
      }),
    );
    expect(await screen.findByText('fleets.usageLimits.daily')).toBeTruthy();
    expect(screen.queryByText('fleets.usageLimits.spend')).toBeNull();
    expect(screen.queryByText('fleets.usageLimits.memberSpend')).toBeNull();
  });

  it.each([
    ['an operator with fleets:write and payments:write', false, OPERATOR_WRITE, true],
    ['an operator without payments:write', false, ['fleets:read', 'fleets:write'], false],
    ['an operator without fleets:write', false, ['fleets:read', 'payments:write'], false],
    ['a fleet user with fleetBilling:write', true, ['fleets:read', 'fleetBilling:write'], true],
    [
      'a fleet user without fleetBilling:write',
      true,
      ['fleets:read', 'fleets:write', 'payments:write'],
      false,
    ],
  ])('offers Edit to %s: %s', async (_who, fleetUser, perms, canEdit) => {
    h.fleetUser = fleetUser;
    h.perms = new Set(perms);
    renderCard(limits());
    await screen.findByText('fleets.usageLimits.daily');
    expect(screen.queryByRole('button', { name: 'common.edit' }) != null).toBe(canEdit);
  });

  it('sends only the changed fields, spend in cents', async () => {
    h.perms = new Set(OPERATOR_WRITE);
    h.patch.mockResolvedValue(limits({ dailySessionLimit: 12 }));
    renderCard(limits());
    const dialog = await openEdit();
    expect(within(dialog).getByLabelText<HTMLInputElement>('fleets.usageLimits.daily').value).toBe(
      '10',
    );
    fireEvent.change(within(dialog).getByLabelText('fleets.usageLimits.daily'), {
      target: { value: '12' },
    });
    fireEvent.change(within(dialog).getByLabelText('fleets.usageLimits.memberSpend (USD)'), {
      target: { value: '75.5' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(h.patch).toHaveBeenCalledWith('/v1/fleets/flt_1/usage-limits', {
        dailySessionLimit: 12,
        memberMonthlySpendLimitCents: 7_550,
      });
    });
  });

  it('clears a limit whose field is emptied', async () => {
    h.perms = new Set(OPERATOR_WRITE);
    h.patch.mockResolvedValue(limits());
    renderCard(limits());
    const dialog = await openEdit();
    fireEvent.change(within(dialog).getByLabelText('fleets.usageLimits.energy'), {
      target: { value: '' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(h.patch).toHaveBeenCalledWith('/v1/fleets/flt_1/usage-limits', {
        monthlyEnergyLimitKwh: null,
      });
    });
  });

  it('shows no spend fields and sends no spend field without payments:read', async () => {
    h.fleetUser = true;
    h.perms = new Set(['fleets:read', 'fleetBilling:write']);
    h.patch.mockResolvedValue(limits());
    renderCard(limits({ monthlySpendLimitCents: null, memberMonthlySpendLimitCents: null }));
    const dialog = await openEdit();
    expect(within(dialog).queryByLabelText(/fleets\.usageLimits\.spend/)).toBeNull();
    expect(within(dialog).queryByLabelText(/fleets\.usageLimits\.memberSpend/)).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('fleets.usageLimits.concurrent'), {
      target: { value: '4' },
    });
    fireEvent.change(within(dialog).getByLabelText('fleets.usageLimits.alertPercent'), {
      target: { value: '90' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(h.patch).toHaveBeenCalledTimes(1);
    });
    const body = h.patch.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).toEqual({ concurrentSessionLimit: 4, usageAlertPercent: 90 });
  });

  it('refuses values out of bounds and an empty alert percent', async () => {
    h.perms = new Set(OPERATOR_WRITE);
    renderCard(limits());
    const dialog = await openEdit();
    fireEvent.change(within(dialog).getByLabelText('fleets.usageLimits.concurrent'), {
      target: { value: '10001' },
    });
    fireEvent.change(within(dialog).getByLabelText('fleets.usageLimits.alertPercent'), {
      target: { value: '' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    expect(await within(dialog).findByText('fleets.usageLimits.invalidWhole')).toBeTruthy();
    expect(within(dialog).getByText('fleets.creditLimit.invalidPercent')).toBeTruthy();
    expect(h.patch).not.toHaveBeenCalled();
  });

  it('says one thing about an amount that is no amount', async () => {
    h.perms = new Set(OPERATOR_WRITE);
    renderCard(limits());
    const dialog = await openEdit();
    const spend = within(dialog).getByLabelText(/fleets.usageLimits.spend/);
    fireEvent.change(spend, { target: { value: '-5' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    expect(await within(dialog).findByText('validation.numberNegative')).toBeTruthy();
    expect(within(dialog).queryByText('fleets.usageLimits.invalidAmount')).toBeNull();
    expect(h.patch).not.toHaveBeenCalled();
  });

  it('closes without a request when nothing changed', async () => {
    h.perms = new Set(OPERATOR_WRITE);
    renderCard(limits());
    const dialog = await openEdit();
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(h.patch).not.toHaveBeenCalled();
  });
});
