// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { PricingGroup } from '@/lib/types';

const { getMock, postMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  postMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/lib/api', () => ({ api: { get: getMock, post: postMock } }));

import { PricingGroupPickList } from '../PricingGroupPickList';
import { StationAssignPricing } from '@/pages/StationAssignPricing';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';

// Every list permission, so the shared pickers render (they check the source list).
useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

const groups = [
  { id: 'pg_a', name: 'Standard', description: null, isDefault: true },
  { id: 'pg_b', name: 'Fleet Rate', description: 'For fleets', isDefault: false },
] as unknown as PricingGroup[];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function mockGroups(list: PricingGroup[]): void {
  getMock.mockImplementation((url: string) =>
    Promise.resolve(
      url.startsWith('/v1/pricing-groups?')
        ? { data: list, total: list.length }
        : url.startsWith('/v1/stations/')
          ? groups[1]
          : null,
    ),
  );
}

function renderList(
  currentGroup: { id: string; name: string } | null,
  onSelect = vi.fn(),
): typeof onSelect {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <PricingGroupPickList
        currentGroup={currentGroup}
        isPending={false}
        actionLabel="Assign"
        onSelect={onSelect}
      />
    </QueryClientProvider>,
  );
  return onSelect;
}

function listCalls(): string[] {
  return getMock.mock.calls
    .map(([url]) => String(url))
    .filter((url) => url.startsWith('/v1/pricing-groups?'));
}

describe('PricingGroupPickList', () => {
  it('names the current group and leaves it out of the results', async () => {
    mockGroups(groups);
    renderList({ id: 'pg_b', name: 'Fleet Rate' });
    expect(screen.getByTestId('pricing-group-current').textContent).toContain('Fleet Rate');
    fireEvent.focus(screen.getByLabelText('pricing.pricingGroup'));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['Standard']);
  });

  it('assigns the picked group with the button', async () => {
    mockGroups(groups);
    const onSelect = renderList(null);
    expect(screen.queryByTestId('pricing-group-current')).toBeNull();
    fireEvent.focus(screen.getByLabelText('pricing.pricingGroup'));
    fireEvent.click(await screen.findByRole('option', { name: /^Fleet Rate/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    expect(onSelect).toHaveBeenCalledWith(groups[1]);
  });

  it('asks for a pick when Assign is pressed without one', () => {
    mockGroups(groups);
    const onSelect = renderList(null);
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));
    expect(screen.getByText('validation.selectRequired')).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('searches the groups on the server', async () => {
    mockGroups(groups);
    renderList(null);
    const field = screen.getByLabelText('pricing.pricingGroup');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'Fleet' } });
    await waitFor(() => {
      expect(listCalls().some((url) => url.includes('search=Fleet'))).toBe(true);
    });
  });
});

describe('StationAssignPricing', () => {
  it('names the station pricing group and asks to confirm another one', async () => {
    mockGroups(groups);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/stations/st_1/pricing/add']}>
          <Routes>
            <Route path="/stations/:id/pricing/add" element={<StationAssignPricing />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect((await screen.findByTestId('pricing-group-current')).textContent).toContain(
      'Fleet Rate',
    );
    expect(getMock).toHaveBeenCalledWith('/v1/stations/st_1/pricing-groups');
    fireEvent.focus(screen.getByLabelText('pricing.pricingGroup'));
    fireEvent.click(await screen.findByRole('option', { name: /^Standard/ }));
    fireEvent.click(screen.getByRole('button', { name: 'stations.assignPricingGroup' }));
    expect(await screen.findByText('stations.confirmAssignPricing')).toBeTruthy();
  });
});
