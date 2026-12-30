// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The report site and station filters search the whole lists, so a site or
// station past the first 100 can be picked.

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

const { getMock, postMock } = vi.hoisted(() => ({ getMock: vi.fn(), postMock: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: { get: getMock, post: postMock },
}));
vi.mock('@/hooks/use-report-types', () => ({
  useReportTypes: () => ({
    offered: [{ type: 'sessions', formats: ['csv'], filters: ['siteId', 'stationId'] }],
    isError: false,
    refetch: () => undefined,
  }),
  reportTypeFormats: () => ['csv'],
  reportTypeFilters: () => ['siteId', 'stationId'],
}));

import { GenerateTab } from '../GenerateTab';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';

// Every list permission, so the shared pickers render (they check the source list).
useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

afterEach(() => {
  cleanup();
  getMock.mockReset();
  postMock.mockReset();
});

describe('GenerateTab site and station filters', () => {
  it('searches the sites, then the stations of the picked site, and sends both', async () => {
    getMock.mockImplementation((url: string) => {
      if (url.startsWith('/v1/sites?')) {
        return Promise.resolve({ data: [{ id: 'sit_7', name: 'Harbor' }], total: 1 });
      }
      if (url.startsWith('/v1/stations?')) {
        return Promise.resolve({ data: [{ id: 'sta_7', stationId: 'CS-7' }], total: 1 });
      }
      // The pickers hold the ids only and read the names of their picks.
      if (url === '/v1/sites/sit_7') return Promise.resolve({ id: 'sit_7', name: 'Harbor' });
      if (url === '/v1/stations/sta_7') {
        return Promise.resolve({ id: 'sta_7', stationId: 'CS-7' });
      }
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    postMock.mockResolvedValue({ id: 'rpt_1', status: 'pending' });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <GenerateTab onGenerated={vi.fn()} />
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByLabelText('reports.name'), { target: { value: 'Monthly' } });

    fireEvent.change(screen.getByLabelText('reports.site'), { target: { value: 'Har' } });
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/sites?page=1&limit=10&search=Har');
    });
    fireEvent.click(await screen.findByRole('option', { name: 'Harbor' }));

    fireEvent.change(screen.getByLabelText('reports.station'), { target: { value: 'CS' } });
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/v1/stations?page=1&limit=10&search=CS&siteId=sit_7');
    });
    fireEvent.click(await screen.findByRole('option', { name: 'CS-7' }));

    fireEvent.submit(screen.getByLabelText('reports.name').closest('form') as HTMLFormElement);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/v1/reports/generate',
        expect.objectContaining({ filters: { siteId: 'sit_7', stationId: 'sta_7' } }),
      );
    });
  });
});
