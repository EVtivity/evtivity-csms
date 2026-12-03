// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }));
vi.mock('@/lib/api', () => ({ api: { get: getMock } }));

import { useDepotSiteOptions } from '../DepotSystemFields';

const depot = { siteType: 'depot' as const };

afterEach(() => {
  cleanup();
  getMock.mockReset();
});

describe('useDepotSiteOptions', () => {
  it('reads every page of sites, so a Depot site past the first 100 is offered', async () => {
    getMock.mockImplementation((url: string) => {
      if (url === '/v1/sites?limit=100&page=1') {
        return Promise.resolve({
          data: [
            { id: 'sit_1', name: 'Yard B', layoutSettings: depot },
            { id: 'sit_2', name: 'Mall', layoutSettings: null },
          ],
          total: 150,
        });
      }
      if (url === '/v1/sites?limit=100&page=2') {
        return Promise.resolve({
          data: [{ id: 'sit_150', name: 'Yard A', layoutSettings: depot }],
          total: 150,
        });
      }
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => useDepotSiteOptions(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => {
      expect(result.current.sites).toEqual([
        { id: 'sit_150', name: 'Yard A' },
        { id: 'sit_1', name: 'Yard B' },
      ]);
    });
    expect(getMock).toHaveBeenCalledTimes(2);
  });
});
