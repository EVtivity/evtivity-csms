// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The SIM page: header, the Details tab (CSMS status apart from the provider
// status, Deactivate, Reactivate, Edit dialog, Delete), the Provider Data tab
// (Refresh, provider status, Network Reset, timeline), the Attachments tab and
// the History tab, each write hidden or disabled as its route requires.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

const { apiMock, authState, flagState, toastMock } = vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return {
    apiMock: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
    authState: {
      permissions: ['sims:read', 'sims:write', 'stations:write', 'audit:read'],
      allSites: true,
    },
    flagState: { simEnabled: true, isLoading: false },
    toastMock: vi.fn(),
  };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts != null && Object.keys(opts).length > 0 ? `${key}:${JSON.stringify(opts)}` : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/lib/timezone', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/timezone')>();
  return { ...actual, useUserTimezone: () => 'UTC' };
});
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return {
    ...actual,
    useHasPermission: (perm: string) => authState.permissions.includes(perm),
    useHasAllSiteAccess: () => authState.allSites,
    useHasCompanyWidePermission: (perm: string) =>
      authState.allSites && authState.permissions.includes(perm),
  };
});
vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({
    flags: { simEnabled: flagState.simEnabled },
    isLoading: flagState.isLoading,
  }),
}));
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));
vi.mock('@/components/entity-nav-buttons', () => ({
  EntityNavButtons: (props: { resource: string; basePath: string; currentId?: string }) => (
    <div
      data-testid="entity-nav"
      data-resource={props.resource}
      data-base={props.basePath}
      data-current={props.currentId}
    />
  ),
}));
vi.mock('@/components/EntityHistoryTab', () => ({
  EntityHistoryTab: (props: { entityType: string; entityId: string | null }) => (
    <div data-testid="entity-history" data-type={props.entityType} data-id={props.entityId} />
  ),
}));

import { SimDetail } from '@/pages/SimDetail';
import { permissionCatalog } from '@evtivity/lib/permissions';
import { ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';

// Every list permission, so the shared pickers render (they check the source list).
useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

const ATTACHMENT = {
  id: 7,
  stationId: 'sta_1',
  stationOcppId: 'CS-001',
  siteId: 'sit_1',
  siteName: 'Depot',
  paymentTerminalId: null,
  source: 'reported' as const,
  attachedAt: '2026-10-20T09:00:00.000Z',
  confirmed: false,
  confirmedAt: null,
};

function simDetail(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'sim_1',
    iccid: '8944500102198304826',
    imsi: '234500000000001',
    label: 'Depot spare',
    notes: 'In the cabinet',
    provider: 'hologram',
    providerRef: '123456',
    status: 'active',
    deactivatedAt: null,
    deactivatedBy: null,
    deactivatedByUser: null,
    lastStatus: {
      state: 'suspended',
      providerState: 'PAUSED',
      inSession: false,
      openSessionBeganAt: null,
      apn: 'hologram',
      profileName: null,
      lastSessionAt: null,
      usage: null,
    },
    statusFetchedAt: '2026-10-21T10:00:00.000Z',
    lastFetchedAt: '2026-10-21T10:00:00.000Z',
    lookupMissedAt: null,
    lookupMissReason: null,
    createdAt: '2026-10-01T10:00:00.000Z',
    updatedAt: '2026-10-21T10:00:00.000Z',
    attachment: ATTACHMENT,
    attachedBy: null,
    capabilities: {
      networkName: true,
      radioAccessTechnology: true,
      cellId: true,
      usage: true,
      sessions: true,
      alerts: true,
      networkReset: true,
    },
    network: null,
    recentAlerts: [],
    historyDays: 31,
    reportingDelayHours: null,
    fetchDays: 7,
    retentionDays: 90,
    coverageTimeZone: 'UTC',
    ...overrides,
  };
}

const HISTORY = {
  data: [
    {
      ...ATTACHMENT,
      attachedBy: null,
      confirmedBy: null,
      detachedAt: null,
      detachedBy: null,
      detachReason: null,
    },
    {
      id: 3,
      stationId: 'sta_2',
      stationOcppId: 'CS-002',
      siteId: null,
      siteName: null,
      paymentTerminalId: null,
      source: 'entered',
      attachedAt: '2026-09-01T09:00:00.000Z',
      attachedBy: { id: 'usr_1', name: 'Ada Admin' },
      confirmedAt: '2026-09-01T09:00:00.000Z',
      confirmedBy: 'usr_1',
      detachedAt: '2026-10-01T09:00:00.000Z',
      detachedBy: 'usr_1',
      detachReason: 'iccid_changed',
    },
  ],
  total: 2,
};

let detail: Record<string, unknown> = simDetail();

function routeGet(url: string): Promise<unknown> {
  if (url === '/v1/sims/sim_1') return Promise.resolve(detail);
  if (url.startsWith('/v1/sims/sim_1/attachments')) return Promise.resolve(HISTORY);
  if (url.startsWith('/v1/sims/sim_1/timeline')) {
    return Promise.resolve({
      items: [],
      nextCursor: null,
      from: '2026-10-21T00:00:00.000Z',
      to: '2026-10-22T00:00:00.000Z',
      capped: false,
      lastFetchedAt: null,
      days: [],
    });
  }
  if (url.startsWith('/v1/stations?')) {
    return Promise.resolve({ data: [{ id: 'sta_9', stationId: 'CS-009', isOnline: true }] });
  }
  return Promise.reject(new Error(`unexpected GET ${url}`));
}

function LocationProbe(): React.JSX.Element {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
}

let client: QueryClient;

function renderPage(path = '/sims/sim_1'): void {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/sims/:id" element={<SimDetail />} />
          <Route path="/sims" element={<p>sims list</p>} />
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  detail = simDetail();
  authState.permissions = ['sims:read', 'sims:write', 'stations:write', 'audit:read'];
  authState.allSites = true;
  flagState.simEnabled = true;
  flagState.isLoading = false;
  apiMock.get.mockImplementation(routeGet);
  apiMock.post.mockResolvedValue({});
  apiMock.patch.mockResolvedValue({});
  apiMock.delete.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SimDetail page states', () => {
  it('shows the feature-off notice while the SIM features are off and reads nothing', () => {
    flagState.simEnabled = false;
    renderPage();
    expect(screen.getByText('sims.featureOff')).toBeDefined();
    expect(apiMock.get).not.toHaveBeenCalled();
  });

  it('shows the loading logo while the SIM loads', () => {
    apiMock.get.mockImplementation(() => new Promise(() => undefined));
    renderPage();
    expect(screen.getByRole('status')).toBeDefined();
  });

  it('shows the load error with Retry, and Retry reads again', async () => {
    let calls = 0;
    apiMock.get.mockImplementation((url: string) => {
      if (url === '/v1/sims/sim_1') {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error('boom')) : Promise.resolve(detail);
      }
      return routeGet(url);
    });
    renderPage();
    expect(await screen.findByText('common.loadError')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    expect(await screen.findByRole('heading', { name: 'Depot spare' })).toBeDefined();
  });

  it('says the SIM was not found on a 404', async () => {
    apiMock.get.mockImplementation((url: string) =>
      url === '/v1/sims/sim_1'
        ? Promise.reject(new ApiError(404, { error: 'SIM not found', code: 'SIM_NOT_FOUND' }))
        : routeGet(url),
    );
    renderPage();
    expect(await screen.findByText('SIM not found')).toBeDefined();
  });
});

describe('SimDetail header', () => {
  it('shows the label, the copyable id and Prev and Next over the SIM list', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Depot spare' })).toBeDefined();
    expect(screen.getByText('sim_1')).toBeDefined();
    const nav = screen.getByTestId('entity-nav');
    expect(nav.getAttribute('data-resource')).toBe('sims');
    expect(nav.getAttribute('data-base')).toBe('/sims');
    expect(nav.getAttribute('data-current')).toBe('sim_1');
  });

  it('shows the ICCID as the title when the SIM has no label', async () => {
    detail = simDetail({ label: null });
    renderPage();
    expect(await screen.findByRole('heading', { name: '8944500102198304826' })).toBeDefined();
  });
});

const PROVIDER_TAB = '/sims/sim_1?tab=provider-data';

describe('SimDetail tabs', () => {
  it('has Details, Provider Data, Attachments and History, and no Sessions tab', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'sims.detail.tabs.details',
      'sims.detail.tabs.providerData',
      'sims.detail.tabs.attachments',
      'sims.detail.tabs.history',
    ]);
  });

  it('keeps the provider data off the Details tab', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    expect(screen.queryByRole('button', { name: 'stations.sim.refresh' })).toBeNull();
    expect(screen.queryByText('sims.detail.providerStatus')).toBeNull();
    expect(screen.queryByText('stations.sim.timelineTitle')).toBeNull();
  });

  it('shows Refresh, the provider status and the timeline once each on Provider Data', async () => {
    renderPage(PROVIDER_TAB);
    await screen.findByRole('heading', { name: 'Depot spare' });
    expect(screen.getAllByRole('button', { name: 'stations.sim.refresh' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'stations.sim.customRange' })).toHaveLength(1);
    expect(screen.getByText('sims.detail.providerStatus')).toBeDefined();
    expect(screen.getByText('stations.sim.timelineTitle')).toBeDefined();
    expect(screen.queryByText('sims.detail.csmsStatus')).toBeNull();
  });
});

describe('SimDetail Details tab', () => {
  it('shows the CSMS status on Details and the provider status on Provider Data', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    expect(screen.getByText('sims.detail.csmsStatus')).toBeDefined();
    expect(screen.getByText('sims.csmsStatus.active')).toBeDefined();
    fireEvent.click(screen.getByRole('tab', { name: 'sims.detail.tabs.providerData' }));
    expect(await screen.findByText('sims.detail.providerStatus')).toBeDefined();
    expect(screen.getByText('stations.sim.state.suspended')).toBeDefined();
  });

  it('shows the ICCID, IMSI and provider id with the shared copyable id', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    for (const value of ['8944500102198304826', '234500000000001', '123456']) {
      const id = screen.getByTitle(value);
      expect(id.closest('button'), value).not.toBeNull();
    }
    expect(screen.queryByTestId('id-text')).toBeNull();
  });

  it('shows the header actions Deactivate, Edit and Delete in that order', async () => {
    detail = simDetail({ attachment: null });
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    const names = ['sims.detail.actions.deactivate', 'common.edit', 'common.delete'];
    const buttons = names.map((name) => screen.getByRole('button', { name }));
    for (let i = 1; i < buttons.length; i++) {
      const prev = buttons[i - 1];
      const next = buttons[i];
      if (prev == null || next == null) throw new Error('missing button');
      expect(prev.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.queryByText('sims.detail.editTitle')).toBeNull();
    expect(screen.queryByLabelText('sims.detail.label')).toBeNull();
  });

  it('refreshes the SIM for the chosen period and shows the provider line only', async () => {
    apiMock.post.mockResolvedValueOnce({ provider: { result: 'ok', sessionsStored: 2 } });
    renderPage(PROVIDER_TAB);
    await screen.findByRole('heading', { name: 'Depot spare' });
    fireEvent.click(screen.getByRole('button', { name: 'stations.sim.refresh' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sims/sim_1/refresh', { days: 7 });
    });
    const result = await screen.findByTestId('sim-refresh-result');
    expect(result.querySelectorAll('li')).toHaveLength(1);
  });

  it('disables Refresh, Network Reset and Attach with the reason while the SIM is inactive', async () => {
    detail = simDetail({ status: 'inactive', attachment: null });
    renderPage(PROVIDER_TAB);
    await screen.findByRole('heading', { name: 'Depot spare' });
    const refresh = screen.getByRole('button', { name: 'stations.sim.refresh' });
    expect((refresh as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('sim-refresh-disabled').textContent).toContain(
      'sims.detail.inactiveReason',
    );
    const reset = screen.getByRole('button', { name: 'stations.sim.resetNetwork' });
    expect((reset as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('tab', { name: 'sims.detail.tabs.attachments' }));
    const attach = await screen.findByRole('button', { name: 'sims.detail.attachments.attach' });
    expect((attach as HTMLButtonElement).disabled).toBe(true);
  });

  it('resets the network after the confirmation', async () => {
    renderPage(PROVIDER_TAB);
    await screen.findByRole('heading', { name: 'Depot spare' });
    fireEvent.click(screen.getByRole('button', { name: 'stations.sim.resetNetwork' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.resetNetwork' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sims/sim_1/network-reset', {});
    });
  });

  it('names the provider that takes no network reset', async () => {
    apiMock.post.mockRejectedValue(
      new ApiError(409, { error: 'unsupported', code: 'SIM_ACTION_UNSUPPORTED' }),
    );
    renderPage(PROVIDER_TAB);
    await screen.findByRole('heading', { name: 'Depot spare' });
    fireEvent.click(screen.getByRole('button', { name: 'stations.sim.resetNetwork' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.resetNetwork' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        variant: 'destructive',
        title: 'stations.sim.resetUnsupported:{"provider":"Hologram"}',
      });
    });
  });

  it.each([
    [['sims:read', 'sims:write'], true],
    [['sims:read'], false],
  ])('speaks of Deactivate only to a person who has it (%j)', async (permissions, shown) => {
    authState.permissions = permissions;
    renderPage();
    const hint = await screen.findByText(/sims\.detail\.csmsStatusHint/);
    expect(hint.textContent.includes('sims.detail.csmsStatusSetHere')).toBe(shown);
  });

  it('deactivates the SIM after the confirmation', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    const button = screen.getByRole('button', { name: 'sims.detail.actions.deactivate' });
    // The shared Deactivate button: destructive, as on the station and payment terminal pages.
    expect(button.className).toContain('bg-destructive');
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'sims.detail.deactivate' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sims/sim_1/deactivate', {});
    });
  });

  it('reactivates an inactive SIM after the confirmation, in the same place', async () => {
    detail = simDetail({ status: 'inactive', attachment: null });
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    expect(screen.queryByRole('button', { name: 'sims.detail.actions.deactivate' })).toBeNull();
    const button = screen.getByRole('button', { name: 'sims.detail.actions.reactivate' });
    expect(button.className).toContain('bg-success');
    const edit = screen.getByRole('button', { name: 'common.edit' });
    expect(button.compareDocumentPosition(edit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'sims.detail.reactivate' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sims/sim_1/reactivate', {});
    });
  });

  it('disables Delete with the reason while the SIM is attached', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    const del = screen.getByRole('button', { name: 'common.delete' });
    expect((del as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('sim-delete-disabled').textContent).toContain(
      'sims.detail.deleteAttachedReason',
    );
  });

  it('deletes an unattached SIM after the confirmation and opens the SIM list', async () => {
    detail = simDetail({ attachment: null });
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'sims.detail.delete' }));
    await waitFor(() => {
      expect(apiMock.delete).toHaveBeenCalledWith('/v1/sims/sim_1');
    });
    await waitFor(() => {
      expect(screen.getByTestId('location').textContent).toBe('/sims');
    });
  });

  it.each([
    ['sims.detail.actions.deactivate', 'sims.detail.deactivate', 404, 'SIM_NOT_FOUND'],
    ['common.delete', 'sims.detail.delete', 409, 'SIM_ATTACHED'],
  ])(
    '%s refused because the SIM changed: says why, closes the window and shows the SIM of now',
    async (button, confirm, status, code) => {
      detail = simDetail({ attachment: null });
      renderPage();
      await screen.findByRole('heading', { name: 'Depot spare' });
      const refusal = new ApiError(status, { error: `refused ${code}`, code });
      // Only the request of this case: a refusal left over would answer the next test.
      (code === 'SIM_NOT_FOUND' ? apiMock.post : apiMock.delete).mockRejectedValueOnce(refusal);
      // What another person did meanwhile.
      if (code === 'SIM_NOT_FOUND') {
        apiMock.get.mockImplementation((url: string) =>
          url === '/v1/sims/sim_1' ? Promise.reject(refusal) : routeGet(url),
        );
      } else detail = simDetail();
      fireEvent.click(screen.getByRole('button', { name: button }));
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: confirm }));
      await waitFor(() => {
        expect(toastMock).toHaveBeenCalledWith({
          variant: 'destructive',
          title: `refused ${code}`,
        });
      });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      if (code === 'SIM_NOT_FOUND') {
        expect(await screen.findByText('refused SIM_NOT_FOUND')).toBeDefined();
      } else {
        expect(await screen.findByTestId('sim-delete-disabled')).toBeDefined();
      }
    },
  );

  it('keeps the window open after a failure that says nothing about the SIM', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    apiMock.post.mockRejectedValueOnce(new ApiError(500, { error: 'x', code: 'INTERNAL_ERROR' }));
    fireEvent.click(screen.getByRole('button', { name: 'sims.detail.actions.deactivate' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'sims.detail.deactivate' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalled();
    });
    expect(screen.queryByRole('dialog')).not.toBeNull();
  });

  it('hides every write without sims:write', async () => {
    authState.permissions = ['sims:read'];
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    for (const name of ['sims.detail.actions.deactivate', 'common.edit', 'common.delete']) {
      expect(screen.queryByRole('button', { name }), name).toBeNull();
    }
    cleanup();
    renderPage(PROVIDER_TAB);
    await screen.findByRole('heading', { name: 'Depot spare' });
    expect(screen.queryByRole('button', { name: 'stations.sim.resetNetwork' })).toBeNull();
    // Refresh needs sims:read only.
    expect(screen.getByRole('button', { name: 'stations.sim.refresh' })).toBeDefined();
  });

  it('hides Deactivate and Delete from a site-restricted user, keeping Edit and Reset', async () => {
    authState.allSites = false;
    detail = simDetail({ attachment: { ...ATTACHMENT, confirmed: true } });
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    expect(screen.queryByRole('button', { name: 'sims.detail.actions.deactivate' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'common.delete' })).toBeNull();
    expect(screen.getByRole('button', { name: 'common.edit' })).toBeDefined();
    fireEvent.click(screen.getByRole('tab', { name: 'sims.detail.tabs.providerData' }));
    expect(await screen.findByRole('button', { name: 'stations.sim.resetNetwork' })).toBeDefined();
  });
});

async function openEdit(): Promise<HTMLElement> {
  renderPage();
  await screen.findByRole('heading', { name: 'Depot spare' });
  fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
  return screen.getByRole('dialog', { name: 'sims.detail.editTitle' });
}

describe('SimDetail Edit dialog', () => {
  it('disables Save until a value changes, and again once it is changed back', async () => {
    const dialog = await openEdit();
    const save = within(dialog).getByRole('button', { name: 'common.save' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    const label = within(dialog).getByLabelText('sims.detail.label');
    const loaded = (label as HTMLInputElement).value;
    expect(loaded).toBe('Depot spare');
    fireEvent.change(label, { target: { value: `${loaded} 2` } });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(label, { target: { value: loaded } });
    expect((save as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps Save enabled with invalid values, shows field errors only after a submit, and sends nothing then', async () => {
    const dialog = await openEdit();
    const imsi = within(dialog).getByLabelText('sims.detail.imsi');
    fireEvent.change(imsi, { target: { value: '12ab' } });
    expect(screen.queryByText('sims.detail.imsiInvalid')).toBeNull();
    const save = within(dialog).getByRole('button', { name: 'common.save' });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);
    expect(await screen.findByText('sims.detail.imsiInvalid')).toBeDefined();
    expect(apiMock.patch).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeDefined();
  });

  it('saves the label, notes and IMSI, an emptied field as null, and closes', async () => {
    const dialog = await openEdit();
    fireEvent.change(within(dialog).getByLabelText('sims.detail.label'), {
      target: { value: 'Spare 2' },
    });
    fireEvent.change(within(dialog).getByLabelText('sims.detail.notes'), {
      target: { value: '' },
    });
    const form = within(dialog).getByLabelText('sims.detail.label').closest('form');
    expect(form?.noValidate).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/sims/sim_1', {
        label: 'Spare 2',
        notes: null,
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ title: 'common.saved' }));
  });

  it('saves a trimmed value', async () => {
    const dialog = await openEdit();
    fireEvent.change(within(dialog).getByLabelText('sims.detail.label'), {
      target: { value: 'Depot 3 ' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith(
        '/v1/sims/sim_1',
        expect.objectContaining({ label: 'Depot 3' }),
      );
    });
  });

  it('treats a value that differs only by spaces as unchanged', async () => {
    const dialog = await openEdit();
    fireEvent.change(within(dialog).getByLabelText('sims.detail.label'), {
      target: { value: ' Depot spare ' },
    });
    const save = within(dialog).getByRole('button', { name: 'common.save' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
  });

  it('counts the notes as it saves them, without the spaces around them', async () => {
    const dialog = await openEdit();
    const notes = 'n'.repeat(2000);
    fireEvent.change(within(dialog).getByLabelText('sims.detail.notes'), {
      target: { value: `  ${notes}  ` },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.save' }));
    await waitFor(() => {
      expect(apiMock.patch).toHaveBeenCalledWith('/v1/sims/sim_1', { notes });
    });
  });

  it('drops unsaved changes on Cancel and loads the SIM again on the next open', async () => {
    const dialog = await openEdit();
    fireEvent.change(within(dialog).getByLabelText('sims.detail.label'), {
      target: { value: 'Changed' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'common.edit' }));
    expect(within(screen.getByRole('dialog')).getByLabelText('sims.detail.label')).toHaveProperty(
      'value',
      'Depot spare',
    );
    expect(apiMock.patch).not.toHaveBeenCalled();
  });
});

describe('SimDetail Provider Data tab', () => {
  it('reads the SIM timeline', async () => {
    renderPage(PROVIDER_TAB);
    await screen.findByRole('heading', { name: 'Depot spare' });
    await waitFor(() => {
      expect(
        apiMock.get.mock.calls.some(([url]) =>
          String(url).startsWith('/v1/sims/sim_1/timeline?from='),
        ),
      ).toBe(true);
    });
    expect(await screen.findByText('stations.sim.timelineEmpty')).toBeDefined();
  });
});

describe('SimDetail inactive SIM timeline', () => {
  it('disables the Fetch rows and the day clicks with the reason while the SIM is inactive', async () => {
    detail = simDetail({ status: 'inactive', attachment: null });
    apiMock.get.mockImplementation((url: string) =>
      url.startsWith('/v1/sims/sim_1/timeline')
        ? Promise.resolve({
            items: [],
            nextCursor: null,
            from: '2026-10-21T00:00:00.000Z',
            to: '2026-10-22T00:00:00.000Z',
            capped: false,
            lastFetchedAt: null,
            days: [{ date: '2026-10-21', label: 'not_fetched' }],
          })
        : routeGet(url),
    );
    renderPage(PROVIDER_TAB);
    const gap = await screen.findByTestId('sim-timeline-gap');
    const fetch = within(gap).getByRole('button', { name: 'stations.sim.fetch' });
    expect((fetch as HTMLButtonElement).disabled).toBe(true);
    expect(gap.textContent).toContain('sims.detail.inactiveReason');
    const day = screen.getByTestId('sim-coverage-day-2026-10-21');
    const dayButton = within(day).getByRole('button');
    expect((dayButton as HTMLButtonElement).disabled).toBe(true);
    expect(day.textContent).toContain('sims.detail.inactiveReason');
    fireEvent.click(fetch);
    fireEvent.click(dayButton);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('SimDetail no recent alerts', () => {
  it('says no SIM alerts are stored for this SIM, not for a station', async () => {
    renderPage(PROVIDER_TAB);
    await screen.findByRole('heading', { name: 'Depot spare' });
    expect(screen.getByText('sims.detail.noRecentAlerts')).toBeDefined();
    expect(screen.queryByText('stations.sim.noRecentAlerts')).toBeNull();
  });
});

describe('SimDetail Attachments tab', () => {
  it('shows the current attachment with its source in plain words, and Confirm and Detach', async () => {
    renderPage('/sims/sim_1?tab=attachments');
    const card = await screen.findByTestId('sim-current-attachment');
    expect(within(card).getByText('CS-001')).toBeDefined();
    expect(within(card).getByText('sims.detail.attachments.sourceLabel.reported')).toBeDefined();
    fireEvent.click(within(card).getByRole('button', { name: 'stations.sim.confirmSim' }));
    let dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.confirmSim' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sims/sim_1/attachments/7/confirm', {});
    });
    fireEvent.click(within(card).getByRole('button', { name: 'sims.detail.attachments.detach' }));
    dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'sims.detail.attachments.detach' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sims/sim_1/attachments/7/detach', {});
    });
  });

  it('lists the past attachments with their station, source and reason', async () => {
    renderPage('/sims/sim_1?tab=attachments');
    const row = await screen.findByTestId('sim-attachment-row-3');
    expect(within(row).getByText('CS-002')).toBeDefined();
    expect(within(row).getByText('sims.detail.attachments.sourceLabel.entered')).toBeDefined();
    expect(within(row).getByText('sims.detail.attachments.reason.iccidChanged')).toBeDefined();
  });

  it('attaches an unattached SIM to the station picked in the dialog', async () => {
    detail = simDetail({ attachment: null });
    apiMock.post.mockResolvedValueOnce({ ...ATTACHMENT, stationOcppId: 'CS-009' });
    renderPage('/sims/sim_1?tab=attachments');
    expect(await screen.findByText('sims.detail.attachments.notAttached')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'sims.detail.attachments.attach' }));
    const dialog = screen.getByRole('dialog');
    // Submitting without a station shows the field error and sends nothing.
    fireEvent.click(within(dialog).getByRole('button', { name: 'sims.detail.attachments.attach' }));
    expect(await within(dialog).findByText('validation.selectRequired')).toBeDefined();
    expect(apiMock.post).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('sims.detail.attachments.station'), {
      target: { value: 'CS' },
    });
    fireEvent.click(await within(dialog).findByText('CS-009'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'sims.detail.attachments.attach' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/sims/sim_1/attachments', {
        stationId: 'sta_9',
      });
    });
  });

  it.each([
    ['STATION_HAS_SIM', true],
    ['SIM_ATTACHED_ELSEWHERE', false],
    ['SIM_INACTIVE', false],
  ])('after the refusal %s of an attach the window stays open: %s', async (code, stays) => {
    detail = simDetail({ attachment: null });
    renderPage('/sims/sim_1?tab=attachments');
    fireEvent.click(await screen.findByRole('button', { name: 'sims.detail.attachments.attach' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('sims.detail.attachments.station'), {
      target: { value: 'CS' },
    });
    fireEvent.click(await within(dialog).findByText('CS-009'));
    apiMock.post.mockRejectedValueOnce(new ApiError(409, { error: `refused ${code}`, code }));
    if (!stays) detail = simDetail();
    fireEvent.click(within(dialog).getByRole('button', { name: 'sims.detail.attachments.attach' }));
    if (stays) {
      // The person can choose another station.
      expect(await within(dialog).findByText(`refused ${code}`)).toBeDefined();
      expect(toastMock).not.toHaveBeenCalled();
      return;
    }
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({ variant: 'destructive', title: `refused ${code}` });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    // The page shows where the SIM is now.
    expect(await screen.findByTestId('sim-current-attachment')).toBeDefined();
    expect(await screen.findByText('Depot', { selector: 'span' })).toBeDefined();
  });

  it('hides Attach and Confirm without stations:write, keeping Detach', async () => {
    authState.permissions = ['sims:read', 'sims:write'];
    renderPage('/sims/sim_1?tab=attachments');
    const card = await screen.findByTestId('sim-current-attachment');
    expect(within(card).queryByRole('button', { name: 'stations.sim.confirmSim' })).toBeNull();
    expect(
      within(card).getByRole('button', { name: 'sims.detail.attachments.detach' }),
    ).toBeDefined();
  });
});

describe('SimDetail station tab freshness', () => {
  // The station Connectivity tab keeps its SIM data until it is invalidated:
  // every change of the SIM's attachment on the SIM page reloads it.
  function stationSimInvalidated(spy: { mock: { calls: unknown[][] } }): boolean {
    return spy.mock.calls.some(
      ([filters]) =>
        JSON.stringify((filters as { queryKey?: unknown } | undefined)?.queryKey) ===
        JSON.stringify(['station-sim']),
    );
  }

  it('reloads the station SIM data after Confirm and Detach', async () => {
    renderPage('/sims/sim_1?tab=attachments');
    const card = await screen.findByTestId('sim-current-attachment');
    const spy = vi.spyOn(client, 'invalidateQueries');
    fireEvent.click(within(card).getByRole('button', { name: 'stations.sim.confirmSim' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'stations.sim.confirmSim' }),
    );
    await waitFor(() => {
      expect(stationSimInvalidated(spy)).toBe(true);
    });
    spy.mockClear();
    fireEvent.click(within(card).getByRole('button', { name: 'sims.detail.attachments.detach' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'sims.detail.attachments.detach',
      }),
    );
    await waitFor(() => {
      expect(stationSimInvalidated(spy)).toBe(true);
    });
  });

  it('reloads the station SIM data after Attach', async () => {
    detail = simDetail({ attachment: null });
    apiMock.post.mockResolvedValueOnce({ ...ATTACHMENT, stationOcppId: 'CS-009' });
    renderPage('/sims/sim_1?tab=attachments');
    await screen.findByText('sims.detail.attachments.notAttached');
    const spy = vi.spyOn(client, 'invalidateQueries');
    fireEvent.click(screen.getByRole('button', { name: 'sims.detail.attachments.attach' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('sims.detail.attachments.station'), {
      target: { value: 'CS' },
    });
    fireEvent.click(await within(dialog).findByText('CS-009'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'sims.detail.attachments.attach' }));
    await waitFor(() => {
      expect(stationSimInvalidated(spy)).toBe(true);
    });
  });

  it('reloads the station SIM data after Deactivate and Delete', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    const spy = vi.spyOn(client, 'invalidateQueries');
    fireEvent.click(screen.getByRole('button', { name: 'sims.detail.actions.deactivate' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'sims.detail.deactivate' }),
    );
    await waitFor(() => {
      expect(stationSimInvalidated(spy)).toBe(true);
    });
    cleanup();
    detail = simDetail({ attachment: null });
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    const deleteSpy = vi.spyOn(client, 'invalidateQueries');
    fireEvent.click(screen.getByRole('button', { name: 'common.delete' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'sims.detail.delete' }),
    );
    await waitFor(() => {
      expect(stationSimInvalidated(deleteSpy)).toBe(true);
    });
  });
});

describe('SimDetail History tab', () => {
  it('shows the SIM audit history with audit:read', async () => {
    renderPage('/sims/sim_1?tab=history');
    const history = await screen.findByTestId('entity-history');
    expect(history.getAttribute('data-type')).toBe('sim');
    expect(history.getAttribute('data-id')).toBe('sim_1');
  });

  it('has no History tab without audit:read', async () => {
    authState.permissions = ['sims:read'];
    renderPage();
    await screen.findByRole('heading', { name: 'Depot spare' });
    expect(screen.queryByRole('tab', { name: 'sims.detail.tabs.history' })).toBeNull();
  });
});
