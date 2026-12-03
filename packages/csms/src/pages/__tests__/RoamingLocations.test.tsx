// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/api', () => ({
  api: { get: getMock, put: vi.fn() },
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: () => true,
}));

import { RoamingLocations } from '../RoamingLocations';

function location(name: string): Record<string, unknown> {
  return {
    id: `sit_${name}`,
    name,
    address: null,
    city: null,
    country: null,
    isPublished: false,
    publishToAll: true,
    ocpiLocationId: null,
  };
}

afterEach(() => {
  cleanup();
  getMock.mockReset();
});

function calls(): string[] {
  return getMock.mock.calls.map(([url]) => String(url));
}

describe('RoamingLocations', () => {
  it('pages the sites on the server: Next asks for page 2', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve({
        data: [location(url.includes('page=2') ? 'Site B' : 'Site A')],
        total: 15,
      }),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <RoamingLocations />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Site A')).toBeTruthy();
    expect(calls()[0]).toBe('/v1/ocpi/locations?page=1&limit=10');
    fireEvent.click(screen.getByRole('button', { name: /common\.next/ }));
    expect(await screen.findByText('Site B')).toBeTruthy();
    expect(calls()).toContain('/v1/ocpi/locations?page=2&limit=10');
  });

  it('searches the sites on the server', async () => {
    getMock.mockResolvedValue({ data: [location('Site A')], total: 1 });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <RoamingLocations />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Site A')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('sites.searchPlaceholder'), {
      target: { value: 'north' },
    });
    await waitFor(() => {
      expect(calls()).toContain('/v1/ocpi/locations?page=1&limit=10&search=north');
    });
  });
});
