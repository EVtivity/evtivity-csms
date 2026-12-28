// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/api', () => ({ api: { get: getMock } }));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = { useHasCompanyWidePermission: () => true, useHasPermission: () => true };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/timezone', () => ({
  formatDateTime: (v: string) => v,
  useUserTimezone: () => 'UTC',
}));

import { Pricing } from '../Pricing';

function group(name: string): Record<string, unknown> {
  return {
    id: `pgr_${name}`,
    name,
    description: null,
    isDefault: false,
    createdAt: '2026-12-01T10:00:00Z',
  };
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
});

function calls(): string[] {
  return getMock.mock.calls.map(([url]) => String(url));
}

function renderPage(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Pricing />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Pricing', () => {
  it('pages the pricing groups on the server: Next asks for page 2', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve({ data: [group(url.includes('page=2') ? 'Second' : 'First')], total: 12 }),
    );
    renderPage();
    expect(await screen.findByText('First')).toBeTruthy();
    expect(calls()[0]).toBe('/v1/pricing-groups?page=1&limit=10');
    fireEvent.click(screen.getByRole('button', { name: /common\.next/ }));
    expect(await screen.findByText('Second')).toBeTruthy();
  });

  it('searches the pricing groups on the server', async () => {
    getMock.mockResolvedValue({ data: [group('First')], total: 1 });
    renderPage();
    expect(await screen.findByText('First')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('common.search'), {
      target: { value: 'fleet' },
    });
    await waitFor(() => {
      expect(calls()).toContain('/v1/pricing-groups?page=1&limit=10&search=fleet');
    });
  });

  it('says that no pricing group was found, not no tariff', async () => {
    getMock.mockResolvedValue({ data: [], total: 0 });
    renderPage();
    expect(await screen.findByText('pricing.noGroupsFound')).toBeTruthy();
  });
});
