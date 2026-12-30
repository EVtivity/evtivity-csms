// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const getMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ api: { get: getMock } }));

import { usePageSize } from '../use-page-size';
import { useListPage } from '../use-list-page';
import { useClientPage } from '../use-client-page';

/** A viewport of this width: `matchMedia` answers the min-width queries for it. */
function viewport(width: number): { resize: (next: number) => void } {
  let current = width;
  const lists = new Set<{ query: string; listener: () => void }>();
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? '0');
    const entry: { query: string; listener: () => void } = { query, listener: () => undefined };
    return {
      get matches() {
        return current >= min;
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => {
        entry.listener = listener;
        lists.add(entry);
      },
      removeEventListener: () => {
        lists.delete(entry);
      },
    };
  });
  return {
    resize: (next: number) => {
      current = next;
      for (const entry of lists) entry.listener();
    },
  };
}

function wrapperWith(listPageSize: unknown) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (listPageSize !== undefined) {
    client.setQueryData(['settings', 'features'], { listPageSize });
  }
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }): React.JSX.Element => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}

const SIZES = { desktop: 50, tablet: 25, mobile: 5 };

afterEach(() => {
  vi.unstubAllGlobals();
  getMock.mockReset();
});

describe('usePageSize', () => {
  it.each([
    [1440, 50],
    [1280, 50],
    [1279, 25],
    [768, 25],
    [767, 5],
    [375, 5],
  ])('at %i px wide reads %i rows', (width, rows) => {
    viewport(width);
    const { wrapper } = wrapperWith(SIZES);
    const { result } = renderHook(() => usePageSize(), { wrapper });
    expect(result.current).toBe(rows);
  });

  it('is 10 on every device class until the features answer, and sends no request', () => {
    for (const width of [1440, 1000, 375]) {
      viewport(width);
      const { wrapper } = wrapperWith(undefined);
      const { result } = renderHook(() => usePageSize(), { wrapper });
      expect(result.current).toBe(10);
    }
    expect(getMock).not.toHaveBeenCalled();
  });

  it('follows a changed setting and a resized window', async () => {
    const screen = viewport(1440);
    const { client, wrapper } = wrapperWith({ desktop: 10, tablet: 10, mobile: 10 });
    const { result } = renderHook(() => usePageSize(), { wrapper });
    expect(result.current).toBe(10);
    act(() => {
      client.setQueryData(['settings', 'features'], { listPageSize: SIZES });
    });
    await waitFor(() => {
      expect(result.current).toBe(50);
    });
    act(() => {
      screen.resize(800);
    });
    expect(result.current).toBe(25);
  });

  it('reads an invalid value as 10', () => {
    viewport(1440);
    const { wrapper } = wrapperWith({ desktop: 500, tablet: 25, mobile: 5 });
    const { result } = renderHook(() => usePageSize(), { wrapper });
    expect(result.current).toBe(10);
  });
});

describe('useListPage', () => {
  it('keeps the first row on screen when the page size changes', () => {
    const screen = viewport(1440);
    const { wrapper } = wrapperWith({ desktop: 10, tablet: 25, mobile: 5 });
    const { result } = renderHook(() => useListPage(), { wrapper });
    act(() => {
      result.current.setPage(4);
    });
    // Page 4 of 10 rows starts at row 31, which is on page 2 of 25 rows.
    act(() => {
      screen.resize(1000);
    });
    expect(result.current.pageSize).toBe(25);
    expect(result.current.page).toBe(2);
    expect(result.current.pageCount(51)).toBe(3);
    expect(result.current.pageCount(0)).toBe(1);
  });

  it('leaves a page that lost its last row for the last page with rows', () => {
    viewport(1440);
    const { wrapper } = wrapperWith(SIZES);
    const { result, rerender } = renderHook(
      ({ total }) => {
        const list = useListPage();
        return { ...list, pages: list.pageCount(total) };
      },
      { wrapper, initialProps: { total: SIZES.desktop * 2 + 1 } },
    );
    act(() => {
      result.current.setPage(3);
    });
    // While the page loads its total is not known.
    rerender({ total: 0 });
    expect(result.current.page).toBe(3);
    rerender({ total: SIZES.desktop * 2 });
    expect(result.current).toMatchObject({ page: 2, pages: 2 });
  });

  it('starts at page 1 on a new reset key and keeps setPage stable', () => {
    viewport(1440);
    const { wrapper } = wrapperWith(SIZES);
    const { result, rerender } = renderHook(({ key }) => useListPage(key), {
      wrapper,
      initialProps: { key: 'a' },
    });
    const first = result.current.setPage;
    act(() => {
      result.current.setPage(3);
    });
    expect(result.current.page).toBe(3);
    rerender({ key: 'b' });
    expect(result.current.page).toBe(1);
    expect(result.current.setPage).toBe(first);
  });
});

describe('useClientPage', () => {
  it('pages the rows at the page size of the viewport', () => {
    viewport(500);
    const { wrapper } = wrapperWith(SIZES);
    const rows = Array.from({ length: 12 }, (_, i) => i + 1);
    const { result } = renderHook(() => useClientPage(rows), { wrapper });
    expect(result.current.pageItems).toEqual([1, 2, 3, 4, 5]);
    expect(result.current.totalPages).toBe(3);
    act(() => {
      result.current.setPage(3);
    });
    expect(result.current.pageItems).toEqual([11, 12]);
  });

  it('shows the last page when the list shrinks below the current page', () => {
    viewport(500);
    const { wrapper } = wrapperWith(SIZES);
    const { result, rerender } = renderHook(({ rows }) => useClientPage(rows), {
      wrapper,
      initialProps: { rows: Array.from({ length: 12 }, (_, i) => i) },
    });
    act(() => {
      result.current.setPage(3);
    });
    rerender({ rows: [0, 1, 2, 3, 4, 5] });
    expect(result.current.page).toBe(2);
  });
});
