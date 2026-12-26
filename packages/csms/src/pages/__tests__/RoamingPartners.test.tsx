// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';

const { partner } = vi.hoisted(() => ({
  partner: (name: string, status: string, approvedRoles: string[]) => ({
    id: `opr_${name}`,
    name,
    countryCode: 'NL',
    partyId: 'AAA',
    status,
    approvedRoles,
    version: '2.2.1',
    createdAt: '2026-10-01T00:00:00Z',
  }),
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/hooks/use-paginated-query', () => ({
  usePaginatedQuery: () => ({
    data: [
      partner('NoRole', 'connected', []),
      partner('Approved', 'connected', ['EMSP']),
      partner('New', 'pending', []),
    ],
    isLoading: false,
    page: 1,
    totalPages: 1,
    setPage: vi.fn(),
    search: '',
    setSearch: vi.fn(),
  }),
}));

import { RoamingPartners } from '../RoamingPartners';

describe('Roaming partner list', () => {
  it('marks a connected partner without an approved role', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <Routes>
            <Route element={<Outlet context={{ setTabAction: vi.fn() }} />}>
              <Route path="/" element={<RoamingPartners />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const marked = screen
      .getAllByRole('row')
      .filter((row) => within(row).queryByText('roaming.partners.noApprovedRoleBadge') != null);
    expect(marked).toHaveLength(1);
    expect(marked[0]?.textContent).toContain('NoRole');
  });
});
