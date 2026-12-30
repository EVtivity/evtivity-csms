// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The switch above the settings and a new password write the same record: what the user typed in
// the settings stays, and a save sends only the fields this user changed.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  return {
    apiMock: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';
import { DepotSystemDetail } from '../DepotSystemDetail';
import type { DepotSystem } from '../depot-system-types';

useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

const SYSTEM: DepotSystem = {
  id: 'dps_1',
  presystemId: 'BMS-1',
  name: 'Depot North',
  systemType: 'BMS',
  isEnabled: true,
  siteIds: ['sit_a'],
  infoIntervalSeconds: 60,
  requestTimeoutSeconds: 30,
  maxRetries: 3,
  keepaliveTimeoutSeconds: 120,
  locked: false,
  lastConnectedAt: null,
  lastBootAt: null,
  lastMessageAt: null,
  connected: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const SITES = ['a', 'b', 'c'].map((k) => ({
  id: `sit_${k}`,
  name: `Site ${k}`,
  siteType: 'depot',
}));

let stored = SYSTEM;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  stored = SYSTEM;
});

const field = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;

async function show(): Promise<QueryClient> {
  apiMock.get.mockImplementation((url: string) =>
    Promise.resolve(
      url === '/v1/depot-systems/dps_1'
        ? stored
        : url === '/v1/depot-systems/dps_2'
          ? { ...SYSTEM, id: 'dps_2', name: 'Depot Two' }
          : url.startsWith('/v1/sites')
            ? { data: SITES, total: SITES.length }
            : { data: [], total: 0 },
    ),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <DepotSystemDetail id="dps_1" canWrite onBack={vi.fn()} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(field('depot-edit-name').value).toBe('Depot North');
  });
  return client;
}

async function readAgain(client: QueryClient, next: Partial<DepotSystem>): Promise<void> {
  stored = {
    ...stored,
    ...next,
    updatedAt: new Date(Date.parse(stored.updatedAt) + 1).toISOString(),
  };
  await act(async () => {
    await client.invalidateQueries();
    await new Promise((done) => setTimeout(done, 0));
  });
}

describe('the settings of a depot system while the record is written elsewhere', () => {
  it('keep a typed name, and send it without the fields another user changed', async () => {
    const client = await show();
    apiMock.patch.mockResolvedValue({});
    fireEvent.change(field('depot-edit-name'), { target: { value: 'Depot West' } });
    await readAgain(client, { isEnabled: false });
    await readAgain(client, { maxRetries: 5, siteIds: ['sit_a', 'sit_b'] });
    expect(field('depot-edit-name').value).toBe('Depot West');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/depot-systems/dps_1', { name: 'Depot West' });
    });
  });

  it('follow the record when nothing is typed', async () => {
    const client = await show();
    await readAgain(client, { name: 'Depot South' });
    expect(field('depot-edit-name').value).toBe('Depot South');
  });

  it('apply the sites picked here to the current list, so a removed site stays removed', async () => {
    stored = { ...SYSTEM, siteIds: ['sit_a', 'sit_b'] };
    const client = await show();
    apiMock.patch.mockResolvedValue({});
    await waitFor(() => {
      expect(field('depot-edit-site-sit_c')).toBeTruthy();
    });
    fireEvent.click(field('depot-edit-site-sit_c'));
    // Another user takes site a away meanwhile.
    await readAgain(client, { siteIds: ['sit_b'] });
    expect(field('depot-edit-site-sit_a').checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/depot-systems/dps_1', {
        siteIds: ['sit_b', 'sit_c'],
      });
    });
  });

  it('never take a typed name to another system', async () => {
    const client = await show();
    const detail = (id: string): React.JSX.Element => (
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <DepotSystemDetail id={id} canWrite onBack={vi.fn()} />
        </QueryClientProvider>
      </MemoryRouter>
    );
    cleanup();
    const view = render(detail('dps_2'));
    await waitFor(() => {
      expect(field('depot-edit-name').value).toBe('Depot Two');
    });
    view.rerender(detail('dps_1'));
    fireEvent.change(field('depot-edit-name'), { target: { value: 'typed for one' } });
    view.rerender(detail('dps_2'));
    expect(field('depot-edit-name').value).toBe('Depot Two');
  });

  it('offers History only with audit:read', async () => {
    await show();
    expect(screen.getByRole('tab', { name: 'depotSystems.tabs.history' })).toBeTruthy();
    cleanup();
    useAuth.setState({ permissions: ['settings.integrations:read'] });
    try {
      await show();
      expect(screen.queryByRole('tab', { name: 'depotSystems.tabs.history' })).toBeNull();
    } finally {
      useAuth.setState({ permissions: permissionCatalog.all() });
    }
  });
});
