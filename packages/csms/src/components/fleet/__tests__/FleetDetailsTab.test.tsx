// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const h = vi.hoisted(() => ({ get: vi.fn(), del: vi.fn() }));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/auth', async (original) => ({
  ...(await original<typeof import('@/lib/auth')>()),
  useAuth: (pick: (state: unknown) => unknown) =>
    pick({ permissions: ['fleets:write'], user: null }),
  useHasPermission: () => true,
  useHasAllSiteAccess: () => true,
}));
vi.mock('@/lib/timezone', async (original) => ({
  ...(await original<typeof import('@/lib/timezone')>()),
  useUserTimezone: () => 'UTC',
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: { get: h.get, delete: h.del, patch: vi.fn() },
}));

import { FleetDetailsTab } from '../FleetDetailsTab';

function renderTab(description: string | null): void {
  const at = '2026-01-01T00:00:00Z';
  const fleet = { id: 'flt_1', name: 'Buses', description, createdAt: at, updatedAt: at };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <FleetDetailsTab fleetId="flt_1" fleet={fleet} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.get.mockResolvedValue([]);
  h.del.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('FleetDetailsTab', () => {
  it.each([null, ''])('shows a dash for a fleet without a description (%j)', (description) => {
    renderTab(description);
    const label = screen.getByText('common.description');
    expect(label.nextElementSibling?.textContent).toBe('-');
  });

  it('deletes at the first press in the question, which takes it as soon as it is open', async () => {
    renderTab(null);
    fireEvent.click(await screen.findByRole('button', { name: 'common.delete' }));
    const question = screen.getByRole('dialog');
    fireEvent.click(within(question).getByRole('button', { name: 'common.delete' }));
    await waitFor(() => {
      expect(h.del).toHaveBeenCalledWith('/v1/fleets/flt_1');
    });
    expect(h.del).toHaveBeenCalledTimes(1);
  });
});
