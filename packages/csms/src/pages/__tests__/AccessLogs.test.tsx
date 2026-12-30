// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, useLocation } from 'react-router';

const { apiMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return { apiMock: { get: vi.fn() } };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  Trans: () => null,
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/lib/timezone', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/timezone')>();
  return { ...actual, useUserTimezone: () => 'UTC' };
});

import { AccessLogs } from '@/pages/AccessLogs';

let lastSearch = '';
function LocationProbe(): null {
  lastSearch = useLocation().search;
  return null;
}

function renderPage(url: string): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  window.history.replaceState(null, '', url);
  render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <AccessLogs />
        <LocationProbe />
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

function lastQueryFor(path: string): URLSearchParams {
  const calls = apiMock.get.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith(path));
  const url = calls[calls.length - 1] ?? '';
  return new URLSearchParams(url.split('?')[1] ?? '');
}

beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.get.mockResolvedValue({ data: [], total: 0 });
});

afterEach(() => {
  cleanup();
});

describe('AccessLogs date range', () => {
  it('sends the day bounds of the URL range on the CSMS tab', async () => {
    renderPage('/logs?from=2026-10-01&to=2026-10-03');
    await waitFor(() => {
      expect(lastQueryFor('/v1/access-logs').get('from')).toBe('2026-10-01T00:00:00.000Z');
    });
    expect(lastQueryFor('/v1/access-logs').get('to')).toBe('2026-10-03T23:59:59.999Z');
    expect(lastQueryFor('/v1/access-logs').get('category')).toBe('csms');
  });

  it('sends the URL sort of each tab, and drops a key the tab does not offer', async () => {
    renderPage('/logs?tab=api&sort=statusCode&order=desc');
    await waitFor(() => {
      expect(lastQueryFor('/v1/access-logs').get('sort')).toBe('statusCode');
    });
    expect(lastQueryFor('/v1/access-logs').get('order')).toBe('desc');
    cleanup();
    apiMock.get.mockClear();
    renderPage('/logs?tab=workers&sort=statusCode');
    await waitFor(() => {
      expect(lastQueryFor('/v1/worker-logs').get('page')).toBe('1');
    });
    expect(lastQueryFor('/v1/worker-logs').get('sort')).toBeNull();
  });

  it('sends the order of the shown words with a sort by action or status', async () => {
    renderPage('/logs?tab=workers&sort=status');
    await waitFor(() => {
      const order = lastQueryFor('/v1/worker-logs').get('valueOrder') ?? '';
      expect(order.split(',').sort()).toEqual(['completed', 'failed', 'started']);
    });
    cleanup();
    renderPage('/logs?sort=action');
    await waitFor(() => {
      const order = lastQueryFor('/v1/access-logs').get('valueOrder') ?? '';
      expect(order.split(',')).toContain('login');
    });
  });

  it('keeps the range on the Workers tab', async () => {
    renderPage('/logs?tab=workers&from=2026-10-01');
    await waitFor(() => {
      expect(lastQueryFor('/v1/worker-logs').get('from')).toBe('2026-10-01T00:00:00.000Z');
    });
    expect(lastQueryFor('/v1/worker-logs').get('to')).toBeNull();
  });

  it('writes a picked day to the URL and clears both', async () => {
    renderPage('/logs?tab=api');
    await waitFor(() => {
      expect(lastQueryFor('/v1/access-logs').get('category')).toBe('api');
    });
    fireEvent.change(screen.getAllByLabelText('common.to')[0] as HTMLElement, {
      target: { value: '2026-10-09' },
    });
    await waitFor(() => {
      expect(new URLSearchParams(lastSearch).get('to')).toBe('2026-10-09');
    });
    expect(new URLSearchParams(lastSearch).get('tab')).toBe('api');
    fireEvent.click(screen.getAllByText('common.clearDates')[0] as HTMLElement);
    await waitFor(() => {
      expect(new URLSearchParams(lastSearch).get('to')).toBeNull();
    });
  });

  it('ignores a day in the URL that is not a date', async () => {
    renderPage('/logs?from=yesterday');
    await waitFor(() => {
      expect(apiMock.get).toHaveBeenCalled();
    });
    expect(lastQueryFor('/v1/access-logs').get('from')).toBeNull();
  });
});

describe('AccessLogs search', () => {
  it('says how far back a search without days reads', async () => {
    renderPage('/logs?search=dana');
    expect(await screen.findByText('logs.searchPeriod')).toBeTruthy();
    cleanup();
    renderPage('/logs?search=dana&from=2026-10-01');
    await waitFor(() => {
      expect(lastQueryFor('/v1/access-logs').get('from')).toBe('2026-10-01T00:00:00.000Z');
    });
    expect(screen.queryByText('logs.searchPeriod')).toBeNull();
    cleanup();
    // With only To, it reads the days before To.
    renderPage('/logs?search=dana&to=2026-10-01');
    expect(await screen.findByText('logs.searchPeriodBefore')).toBeTruthy();
    expect(screen.queryByText('logs.searchPeriod')).toBeNull();
  });

  it('promises only the job name on the Workers tab, for every day', async () => {
    renderPage('/logs?tab=workers&search=report');
    // One search in the filter bar, one above the list on a phone.
    expect(await screen.findAllByPlaceholderText('logs.workerSearchPlaceholder')).toHaveLength(2);
    expect(screen.queryByText('logs.searchPeriod')).toBeNull();
  });
});

describe('AccessLogs filters', () => {
  it('sends the API status class to the server and keeps it in the URL', async () => {
    apiMock.get.mockResolvedValue({
      data: [
        {
          id: 1,
          userId: null,
          driverId: null,
          action: 'GET /v1/x',
          category: 'api',
          authType: null,
          apiKeyName: null,
          method: 'GET',
          path: '/v1/x',
          statusCode: 200,
          durationMs: 1,
          remoteAddress: null,
          userAgent: null,
          metadata: null,
          createdAt: '2026-10-01T00:00:00Z',
          userEmail: null,
          userFirstName: null,
          userLastName: null,
        },
      ],
      total: 1,
    });
    renderPage('/logs?tab=api');
    await screen.findByTestId('api-log-row-1');
    fireEvent.change(screen.getAllByLabelText('logs.status')[0] as HTMLElement, {
      target: { value: '4xx' },
    });
    await waitFor(() => {
      expect(lastQueryFor('/v1/access-logs').get('statusClass')).toBe('4xx');
    });
    expect(lastQueryFor('/v1/access-logs').get('page')).toBe('1');
    expect(new URLSearchParams(lastSearch).get('statusClass')).toBe('4xx');
    // The server decides the rows: a 200 row in the reply stays on screen.
    expect(await screen.findByTestId('api-log-row-1')).toBeTruthy();
  });

  it('reads the API and worker filters from the URL and ignores values the API refuses', async () => {
    renderPage('/logs?tab=api&method=POST&statusClass=5xx');
    await waitFor(() => {
      expect(lastQueryFor('/v1/access-logs').get('statusClass')).toBe('5xx');
    });
    expect(lastQueryFor('/v1/access-logs').get('method')).toBe('POST');
    cleanup();
    apiMock.get.mockClear();
    renderPage('/logs?tab=api&method=TRACE&statusClass=404');
    await waitFor(() => {
      expect(lastQueryFor('/v1/access-logs').get('category')).toBe('api');
    });
    expect(lastQueryFor('/v1/access-logs').get('method')).toBeNull();
    expect(lastQueryFor('/v1/access-logs').get('statusClass')).toBeNull();
    cleanup();
    apiMock.get.mockClear();
    renderPage('/logs?tab=workers&queue=cron-jobs&status=failed');
    await waitFor(() => {
      expect(lastQueryFor('/v1/worker-logs').get('status')).toBe('failed');
    });
    expect(lastQueryFor('/v1/worker-logs').get('queue')).toBe('cron-jobs');
  });

  it('filters the worker logs by any queue that has jobs', async () => {
    renderPage('/logs?tab=workers&queue=station-messages');
    await waitFor(() => {
      expect(lastQueryFor('/v1/worker-logs').get('queue')).toBe('station-messages');
    });
  });

  it('drops the tab filters from the URL on a tab change', async () => {
    renderPage('/logs?tab=api&statusClass=4xx&method=GET');
    await waitFor(() => {
      expect(lastQueryFor('/v1/access-logs').get('statusClass')).toBe('4xx');
    });
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'logs.workersTab' }));
    fireEvent.click(screen.getByRole('tab', { name: 'logs.workersTab' }));
    await waitFor(() => {
      expect(new URLSearchParams(lastSearch).get('tab')).toBe('workers');
    });
    expect(new URLSearchParams(lastSearch).get('statusClass')).toBeNull();
    expect(new URLSearchParams(lastSearch).get('method')).toBeNull();
  });
});
