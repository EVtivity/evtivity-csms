// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The EV-ChART export says from when the outages of the ports are known.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const h = vi.hoisted(() => ({ outagesRecordedFrom: null as string | null }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { date?: string }) =>
      values?.date == null ? key : `${key}:${values.date}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: () => true,
  useAuth: (select: (state: unknown) => unknown) =>
    select({ user: { timezone: 'UTC' }, permissions: [], role: null }),
}));
vi.mock('@/lib/permission-ceiling', () => ({ useRoleCeilingAllows: () => true }));
vi.mock('@/lib/timezone', async (original) => ({
  ...(await original<typeof import('@/lib/timezone')>()),
  useUserTimezone: () => 'UTC',
}));
vi.mock('@/lib/api', () => ({
  api: {
    get: (url: string) =>
      Promise.resolve(
        url === '/v1/nevi/station-data'
          ? { data: [{ stationId: 'sta_1' }], outagesRecordedFrom: h.outagesRecordedFrom }
          : { data: [], total: 0 },
      ),
  },
}));

import { formatDate } from '@/lib/timezone';
import { NeviComplianceTab } from '../reports/NeviComplianceTab';

afterEach(cleanup);

function renderTab(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NeviComplianceTab />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

describe('NEVI export', () => {
  it('names the date from when outages are known', async () => {
    h.outagesRecordedFrom = '2026-03-02T00:00:00.000Z';
    renderTab();
    const date = formatDate(h.outagesRecordedFrom, 'UTC');
    expect(await screen.findByText(`nevi.outagesKnownFrom:${date}`)).toBeTruthy();
  });

  it('says nothing while no status is stored', async () => {
    h.outagesRecordedFrom = null;
    const client = renderTab();
    await vi.waitFor(() => {
      expect(client.getQueryData(['nevi-station-data'])).toBeTruthy();
    });
    expect(screen.queryByText(/nevi\.outagesKnownFrom/)).toBeNull();
  });
});
