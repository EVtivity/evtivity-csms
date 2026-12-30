// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const getMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', () => ({ api: { get: getMock } }));

import { BrowserRouter, useLocation, useNavigate } from 'react-router';
import { usePaginatedQuery } from '../use-paginated-query';
import { useUrlSearch } from '../use-url-search';

function wrapper({ children }: { children: ReactNode }): React.JSX.Element {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** The app's BrowserRouter: the hooks read the URL as the browser holds it. */
function routedWrapper({ children }: { children: ReactNode }): React.JSX.Element {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <BrowserRouter>{children}</BrowserRouter>
    </QueryClientProvider>
  );
}

/** One client shared by several hooks, as the pages of one app share it. */
function sharedWrapper(client: QueryClient) {
  return function SharedWrapper({ children }: { children: ReactNode }): React.JSX.Element {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe('usePaginatedQuery', () => {
  beforeEach(() => {
    getMock.mockReset();
    getMock.mockResolvedValue({ data: [], total: 0 });
  });

  it('sends no search by default', async () => {
    const { result } = renderHook(() => usePaginatedQuery('sessions', '/v1/sessions'), {
      wrapper,
    });
    await waitFor(() => {
      expect(getMock).toHaveBeenCalled();
    });
    expect(result.current.search).toBe('');
    expect(getMock.mock.calls[0]?.[0]).toBe('/v1/sessions?page=1&limit=10');
  });

  it('has no result count while the list loads and after it did not load', async () => {
    const hook = renderHook(() => usePaginatedQuery('sessions', '/v1/sessions'), { wrapper });
    expect(hook.result.current.resultCount).toBeNull();
    await waitFor(() => {
      expect(hook.result.current.resultCount).toBe(0);
    });
    getMock.mockRejectedValue(new Error('down'));
    const failed = renderHook(() => usePaginatedQuery('drivers', '/v1/drivers'), { wrapper });
    await waitFor(() => {
      expect(failed.result.current.isError).toBe(true);
    });
    expect(failed.result.current.resultCount).toBeNull();
    expect(failed.result.current.total).toBe(0);
  });

  it('takes the search from the URL, writes a new term back and starts at page 1', async () => {
    window.history.replaceState(null, '', '/sessions?search=vid%3A0a1b2c3d4e5f');
    getMock.mockResolvedValue({ data: [], total: 45 });
    const { result } = renderHook(
      () => {
        const listSearch = useUrlSearch();
        return {
          list: usePaginatedQuery('sessions', '/v1/sessions', undefined, { search: listSearch }),
          location: useLocation(),
        };
      },
      { wrapper: routedWrapper },
    );
    expect(result.current.list.search).toBe('vid:0a1b2c3d4e5f');
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        '/v1/sessions?page=1&limit=10&search=vid%3A0a1b2c3d4e5f',
      );
    });
    act(() => {
      result.current.list.setPage(3);
    });
    act(() => {
      result.current.list.setSearch('RFID-1');
    });
    expect(result.current.list.page).toBe(1);
    expect(new URLSearchParams(result.current.location.search).get('search')).toBe('RFID-1');
    await waitFor(() => {
      expect(getMock).toHaveBeenLastCalledWith('/v1/sessions?page=1&limit=10&search=RFID-1');
    });
    act(() => {
      result.current.list.setSearch('');
    });
    expect(new URLSearchParams(result.current.location.search).has('search')).toBe(false);
  });

  it('starts at page 1 when the URL search changes from outside (Back)', () => {
    window.history.replaceState(null, '', '/sites?search=north');
    getMock.mockResolvedValue({ data: [], total: 45 });
    const { result } = renderHook(
      () => {
        const listSearch = useUrlSearch();
        return {
          list: usePaginatedQuery('sites', '/v1/sites', undefined, { search: listSearch }),
          navigate: useNavigate(),
        };
      },
      { wrapper: routedWrapper },
    );
    act(() => {
      result.current.list.setPage(4);
    });
    expect(result.current.list.page).toBe(4);
    act(() => {
      void result.current.navigate('/sites?search=south');
    });
    expect(result.current.list.search).toBe('south');
    expect(result.current.list.page).toBe(1);
  });

  it('never shows a late reply to an earlier term over the rows of the current term', async () => {
    let resolveOld: (value: unknown) => void = () => undefined;
    getMock.mockImplementation((url: string) => {
      if (url.includes('search=ab&') || url.endsWith('search=ab')) {
        return new Promise((resolve) => {
          resolveOld = resolve;
        });
      }
      if (url.includes('search=abc')) {
        return Promise.resolve({ data: [{ id: 'new' }], total: 1 });
      }
      return Promise.resolve({ data: [], total: 0 });
    });
    const { result } = renderHook(() => usePaginatedQuery<{ id: string }>('x', '/v1/x'), {
      wrapper,
    });
    act(() => {
      result.current.setSearch('ab');
    });
    act(() => {
      result.current.setSearch('abc');
    });
    await waitFor(() => {
      expect(result.current.data).toEqual([{ id: 'new' }]);
    });
    await act(async () => {
      resolveOld({ data: [{ id: 'old' }], total: 1 });
      await Promise.resolve();
    });
    expect(result.current.data).toEqual([{ id: 'new' }]);
    expect(result.current.search).toBe('abc');
  });

  it('never shares a cache entry between two URLs with the same key prefix', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    getMock.mockImplementation((url: string) => Promise.resolve({ data: [{ url }], total: 1 }));
    const first = renderHook(
      () => usePaginatedQuery<{ url: string }>('session-events', '/v1/sessions/ses_1/events'),
      { wrapper: sharedWrapper(client) },
    );
    await waitFor(() => {
      expect(first.result.current.data?.[0]?.url).toBe('/v1/sessions/ses_1/events?page=1&limit=10');
    });
    const second = renderHook(
      () => usePaginatedQuery<{ url: string }>('session-events', '/v1/sessions/ses_2/events'),
      { wrapper: sharedWrapper(client) },
    );
    // Without the URL in the key the second session showed the first one's rows.
    expect(second.result.current.data).toBeUndefined();
    await waitFor(() => {
      expect(second.result.current.data?.[0]?.url).toBe(
        '/v1/sessions/ses_2/events?page=1&limit=10',
      );
    });
  });

  it('separates filters that share a value under different names', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    getMock.mockImplementation((url: string) => Promise.resolve({ data: [{ url }], total: 1 }));
    const bySite = renderHook(
      () => usePaginatedQuery<{ url: string }>('sessions', '/v1/sessions', { siteId: 'x' }),
      { wrapper: sharedWrapper(client) },
    );
    await waitFor(() => {
      expect(bySite.result.current.data).toBeDefined();
    });
    const byStation = renderHook(
      () => usePaginatedQuery<{ url: string }>('sessions', '/v1/sessions', { stationId: 'x' }),
      { wrapper: sharedWrapper(client) },
    );
    expect(byStation.result.current.data).toBeUndefined();
  });

  it('keeps an array key as the prefix, so invalidating the prefix refetches the list', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderHook(
      () => usePaginatedQuery(['sessions', 'ses_1', 'meter-values'], '/v1/sessions/ses_1/mv'),
      { wrapper: sharedWrapper(client) },
    );
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['sessions'] });
    });
    expect(getMock).toHaveBeenCalledTimes(2);
  });
});

describe('usePaginatedQuery page size', () => {
  beforeEach(() => {
    getMock.mockReset();
    getMock.mockResolvedValue({ data: [], total: 60 });
    // No query matches: the viewport reads as mobile.
    vi.stubGlobal('matchMedia', (media: string) => ({
      media,
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the list page size of this viewport and counts pages with it', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['settings', 'features'], {
      listPageSize: { desktop: 50, tablet: 20, mobile: 25 },
    });
    const { result } = renderHook(() => usePaginatedQuery('sessions', '/v1/sessions'), {
      wrapper: sharedWrapper(client),
    });
    await waitFor(() => {
      expect(result.current.totalPages).toBe(3);
    });
    expect(getMock).toHaveBeenCalledWith('/v1/sessions?page=1&limit=25');
    expect(result.current.pageSize).toBe(25);
  });

  it('keeps the first row on screen when the setting changes', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['settings', 'features'], {
      listPageSize: { desktop: 10, tablet: 10, mobile: 10 },
    });
    const { result } = renderHook(() => usePaginatedQuery('sessions', '/v1/sessions'), {
      wrapper: sharedWrapper(client),
    });
    await waitFor(() => {
      expect(result.current.totalPages).toBe(6);
    });
    act(() => {
      result.current.setPage(5);
    });
    act(() => {
      client.setQueryData(['settings', 'features'], {
        listPageSize: { desktop: 10, tablet: 10, mobile: 20 },
      });
    });
    // Page 5 of 10 rows starts at row 41, which is on page 3 of 20 rows.
    await waitFor(() => {
      expect(result.current.page).toBe(3);
    });
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/sessions?page=3&limit=20');
    });
    expect(result.current.totalPages).toBe(3);
  });
});
