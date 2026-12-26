// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { getMock, placeSpy } = vi.hoisted(() => ({ getMock: vi.fn(), placeSpy: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: { get: getMock, put: vi.fn() } }));
vi.mock('@/lib/auth', () => ({ useHasPermission: () => true }));
// The real placement, recorded: the canopy row reads the lot of the site's region.
vi.mock('@evtivity/lib/site-layout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/lib/site-layout')>();
  return {
    ...actual,
    placePowerEquipment: (...args: Parameters<typeof actual.placePowerEquipment>) => {
      placeSpy(...args);
      return actual.placePowerEquipment(...args);
    },
  };
});

import { siteDimensions } from '@evtivity/lib/site-region';
import { useSolarCarportRow } from '../use-solar-carport-row';

function wrapper({ children }: { children: ReactNode }): ReactNode {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function siteIn(country: string | null): void {
  getMock.mockImplementation((url: string) =>
    Promise.resolve(
      url.endsWith('/layout')
        ? []
        : {
            siteType: 'parking_lot',
            layoutDesignType: null,
            layoutSettings: null,
            powerEquipment: undefined,
            country,
            state: null,
          },
    ),
  );
}

describe('useSolarCarportRow', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('places the equipment on the German lot for a site in Germany', async () => {
    siteIn('DE');
    const { result } = renderHook(() => useSolarCarportRow('sit_1'), { wrapper });
    await waitFor(() => {
      expect(result.current.available).toBe(true);
    });
    result.current.rowOf(undefined);
    expect(placeSpy.mock.lastCall?.[3]).toMatchObject(siteDimensions('de'));
  });

  it('keeps the US lot for a site without a country', async () => {
    siteIn(null);
    const { result } = renderHook(() => useSolarCarportRow('sit_1'), { wrapper });
    await waitFor(() => {
      expect(result.current.available).toBe(true);
    });
    expect(placeSpy.mock.lastCall?.[3]).toMatchObject(siteDimensions('us'));
  });
});
