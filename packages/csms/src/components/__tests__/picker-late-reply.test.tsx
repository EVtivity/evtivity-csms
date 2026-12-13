// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The driver, fleet and station pickers read through EntityCombobox: the first
// results show on focus, a slow earlier reply never overwrites the results of a
// newer search, and a failed search is a handled query error.

import { afterEach, describe, expect, it, vi } from 'vitest';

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
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
const get = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ api: { get } }));

import { DriverCombobox } from '@/components/driver-combobox';
import { FleetCombobox } from '@/components/fleet-combobox';
import { StationCombobox } from '@/components/station-combobox';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';

// Every list permission, so the shared pickers render (they check the source list).
useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

Element.prototype.scrollIntoView = vi.fn();

function wrap(node: React.ReactNode): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  get.mockReset();
});

const CASES = [
  {
    name: 'DriverCombobox',
    path: '/v1/drivers',
    node: <DriverCombobox value={null} onSelect={() => undefined} />,
    row: (label: string) => ({ id: label, firstName: label, lastName: 'X', email: null }),
    text: (label: string) => `${label} X`,
  },
  {
    name: 'FleetCombobox',
    path: '/v1/fleets',
    node: <FleetCombobox value={null} onSelect={() => undefined} />,
    row: (label: string) => ({ id: label, name: label }),
    text: (label: string) => label,
  },
  {
    name: 'StationCombobox',
    path: '/v1/stations',
    node: <StationCombobox value={null} onSelect={() => undefined} />,
    row: (label: string) => ({ id: label, stationId: label, isOnline: true }),
    text: (label: string) => label,
  },
];

describe.each(CASES)('$name', ({ path, node, row, text }) => {
  it('lists the first results on focus', async () => {
    get.mockResolvedValue({ data: [row('First')], total: 1 });
    wrap(node);
    fireEvent.focus(screen.getByRole('combobox'));
    expect(await screen.findByRole('option', { name: text('First') })).toBeTruthy();
    expect(get).toHaveBeenCalledWith(`${path}?page=1&limit=10`);
  });

  it('keeps the newer search results when an older reply arrives last', async () => {
    let releaseOld: (value: unknown) => void = () => undefined;
    get.mockImplementation((url: string) => {
      if (url.includes('search=Old')) {
        return new Promise((resolve) => {
          releaseOld = resolve;
        });
      }
      if (url.includes('search=New')) return Promise.resolve({ data: [row('New')], total: 1 });
      return Promise.resolve({ data: [], total: 0 });
    });
    wrap(node);
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'Old' } });
    await waitFor(() => {
      expect(get).toHaveBeenCalledWith(expect.stringContaining('search=Old'));
    });
    fireEvent.change(input, { target: { value: 'New' } });
    expect(await screen.findByRole('option', { name: text('New') })).toBeTruthy();
    releaseOld({ data: [row('Old')], total: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByRole('option', { name: text('Old') })).toBeNull();
    expect(screen.getByRole('option', { name: text('New') })).toBeTruthy();
  });

  it('handles a failed search without an unhandled rejection', async () => {
    get.mockRejectedValue(new Error('down'));
    wrap(node);
    fireEvent.focus(screen.getByRole('combobox'));
    await waitFor(() => {
      expect(get).toHaveBeenCalled();
    });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });
});
