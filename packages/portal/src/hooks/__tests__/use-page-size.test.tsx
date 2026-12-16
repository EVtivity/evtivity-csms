// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const getMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ api: { get: getMock } }));

import { usePageSize } from '../use-page-size';
import { useListPage } from '../use-list-page';
import { PORTAL_FEATURES_QUERY_KEY } from '../use-portal-features';

/** A viewport of this width: `matchMedia` answers the min-width queries for it. */
function viewport(width: number): { resize: (next: number) => void } {
  let current = width;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? '0');
    return {
      get matches() {
        return current >= min;
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_: string, listener: () => void) => {
        listeners.delete(listener);
      },
    };
  });
  return {
    resize: (next: number) => {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

function wrapperWith(listPageSize: unknown) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (listPageSize !== undefined) {
    client.setQueryData(PORTAL_FEATURES_QUERY_KEY, { listPageSize });
  }
  return ({ children }: { children: ReactNode }): React.JSX.Element => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const SIZES = { desktop: 50, tablet: 25, mobile: 5 };

afterEach(() => {
  vi.unstubAllGlobals();
  getMock.mockReset();
});

describe('usePageSize (portal)', () => {
  it.each([
    [1280, 50],
    [1279, 25],
    [768, 25],
    [767, 5],
  ])('at %i px wide reads %i rows', (width, rows) => {
    viewport(width);
    const { result } = renderHook(() => usePageSize(), { wrapper: wrapperWith(SIZES) });
    expect(result.current).toBe(rows);
  });

  it('is 10 until the features answer, and sends no request of its own', () => {
    viewport(1440);
    const { result } = renderHook(() => usePageSize(), { wrapper: wrapperWith(undefined) });
    expect(result.current).toBe(10);
    expect(getMock).not.toHaveBeenCalled();
  });

  it('keeps the first row on screen when a resize changes the page size', () => {
    const screen = viewport(1440);
    const { result } = renderHook(() => useListPage(), { wrapper: wrapperWith(SIZES) });
    act(() => {
      result.current.setPage(2);
    });
    // Page 2 of 50 rows starts at row 51, which is on page 11 of 5 rows.
    act(() => {
      screen.resize(400);
    });
    expect(result.current.pageSize).toBe(5);
    expect(result.current.page).toBe(11);
    expect(result.current.pageCount(12)).toBe(3);
  });
});
