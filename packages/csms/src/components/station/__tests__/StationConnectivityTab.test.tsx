// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

const { apiMock, perms, access, toastMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
  perms: new Set<string>(),
  access: { allSites: true },
  toastMock: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      key.startsWith('errors.')
        ? `tr:${key}`
        : opts == null
          ? key
          : `${key} ${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const mocked = {
    useHasPermission: (p: string) => perms.has(p),
    useHasAllSiteAccess: () => access.allSites,
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ toast: toastMock }) }));

import { ApiError } from '@/lib/api';
import { StationConnectivityTab } from '../StationConnectivityTab';
import { zonedDate, type StationSimStatus } from '@/components/sim/sim-connectivity';

const DAY = 86_400_000;
const dayOffset = (days: number): string => zonedDate(new Date(Date.now() - days * DAY), 'UTC');

const MATCHED: StationSimStatus = {
  provider: 'hologram',
  reason: null,
  capabilities: {
    networkName: true,
    radioAccessTechnology: true,
    cellId: false,
    usage: true,
    sessions: true,
    alerts: true,
    networkReset: true,
  },
  status: {
    state: 'active',
    providerState: 'LIVE',
    inSession: false,
    openSessionBeganAt: null,
    apn: 'hologram',
    profileName: 'Global',
    lastSessionAt: '2026-10-20T10:00:00Z',
    usage: { bytes: 1024, periodEnd: '2026-10-31T00:00:00Z', limitBytes: null },
  },
  statusFetchedAt: '2026-10-21T10:00:00Z',
  network: { name: 'T-Mobile', radioAccessTechnology: 'LTE', cellId: null, observedAt: 'x' },
  attachment: {
    id: 41,
    simId: 'sim_1',
    source: 'entered',
    attachedAt: '2026-10-21T09:00:00.000Z',
    attachedBy: { id: 'usr_1', name: 'Ada Admin' },
    confirmedAt: '2026-10-21T10:00:00Z',
  },
  lastFetchedAt: '2026-10-21T10:00:00Z',
  station: null,
  coverageTimeZone: 'UTC',
  historyDays: 90,
  reportingDelayHours: 6,
  fetchDays: 7,
  retentionDays: 90,
};

const UNCONFIRMED: NonNullable<StationSimStatus['attachment']> = {
  id: 42,
  simId: 'sim_2',
  source: 'reported',
  attachedAt: '2026-10-21T09:30:00.000Z',
  attachedBy: null,
  confirmedAt: null,
};

/** An attachment nothing was fetched for yet: the provider part waits for Confirm SIM. */
const UNCONFIRMED_SIM: Partial<StationSimStatus> = {
  attachment: UNCONFIRMED,
  status: null,
  statusFetchedAt: null,
  network: null,
  lastFetchedAt: null,
  recentAlerts: [],
};

const EMPTY_TIMELINE = {
  items: [],
  nextCursor: null,
  total: 0,
  page: 1,
  previousAt: null,
  from: '2026-10-21T00:00:00Z',
  to: '2026-10-22T00:00:00Z',
  capped: false,
  lastFetchedAt: null,
  days: [],
};

let timeline: Record<string, unknown> = EMPTY_TIMELINE;

function renderTab(
  sim: Partial<StationSimStatus> = {},
  iccid: string | null = '8901',
  stationSignalEnabled = false,
): void {
  apiMock.get.mockImplementation((url: string) => {
    if (url === '/v1/stations/st1/sim') return Promise.resolve({ ...MATCHED, ...sim });
    if (url.startsWith('/v1/stations/st1/sim/timeline')) return Promise.resolve(timeline);
    return Promise.reject(new Error(`unexpected ${url}`));
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StationConnectivityTab
          stationId="st1"
          iccid={iccid}
          timezone="UTC"
          stationSignalEnabled={stationSignalEnabled}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function getCalls(): string[] {
  return apiMock.get.mock.calls.map((c) => String(c[0]));
}

beforeEach(() => {
  perms.clear();
  perms.add('stations:read');
  perms.add('stations:write');
  perms.add('sims:write');
  perms.add('settings.integrations:read');
  access.allSites = true;
  timeline = EMPTY_TIMELINE;
  apiMock.post.mockResolvedValue({
    provider: { result: 'ok', sessionsStored: 12, alertsStored: 1 },
    station: { result: 'skipped', reason: 'signal_off' },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('StationConnectivityTab', () => {
  it('reads the stored status and timeline only, and never refetches on focus', async () => {
    renderTab();
    expect(await screen.findByTestId('sim-provider-status')).toBeTruthy();
    await waitFor(() => {
      expect(getCalls().some((u) => u.startsWith('/v1/stations/st1/sim/timeline'))).toBe(true);
    });
    expect(getCalls().every((u) => u.startsWith('/v1/stations/st1/sim'))).toBe(true);
    expect(apiMock.post).not.toHaveBeenCalled();
    const before = apiMock.get.mock.calls.length;
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(apiMock.get.mock.calls.length).toBe(before);
    focusManager.setFocused(undefined);
  });

  it('shows Refresh, the fetched time and the provider status in one card titled by the tab', async () => {
    renderTab();
    const status = await screen.findByTestId('sim-provider-status');
    const panels = screen.getAllByTestId('tab-panel');
    const card = panels[0];
    if (card == null) throw new Error('no card');
    expect(within(card).getAllByRole('heading')[0]?.textContent).toBe('stations.sim.tab');
    expect(card.contains(status)).toBe(true);
    const controls = within(card).getByTestId('sim-refresh-controls');
    const fetched = within(card).getByTestId('sim-fetched-at');
    // Refresh and the fetched time sit above the provider status rows.
    expect(
      controls.compareDocumentPosition(fetched) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(fetched.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'stations.sim.detachSim' })).toBeTruthy();
    expect(screen.queryByText('stations.sim.fromProviderTitle')).toBeNull();
  });

  it('shows an empty state inside the Connectivity card, below Refresh', async () => {
    renderTab({
      provider: null,
      reason: 'not_found',
      capabilities: null,
      status: null,
      attachment: null,
    });
    const empty = await screen.findByTestId('sim-empty-not_found');
    const card = screen.getAllByTestId('tab-panel')[0];
    if (card == null) throw new Error('no card');
    expect(card.contains(empty)).toBe(true);
    expect(within(card).getByTestId('sim-refresh-controls')).toBeTruthy();
    expect(within(card).queryByTestId('sim-fetched-at')).toBeNull();
    expect(within(empty).getByRole('button', { name: 'stations.sim.lookUpAgain' })).toBeTruthy();
  });

  it('preselects the default period and offers 1, 3, 7, 14 and 31 days and Custom Range', async () => {
    renderTab();
    const select = await screen.findByLabelText<HTMLSelectElement>('stations.sim.period');
    expect(select.value).toBe('7');
    expect([...select.options].map((o) => o.value)).toEqual(['1', '3', '7', '14', '31']);
    expect(screen.getByRole('button', { name: 'stations.sim.customRange' })).toBeTruthy();
  });

  it('never opens the date dialog while the period select changes', async () => {
    renderTab();
    const select = await screen.findByLabelText<HTMLSelectElement>('stations.sim.period');
    for (const value of ['14', '31', '1']) fireEvent.change(select, { target: { value } });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(select.value).toBe('1');
  });

  it('preselects the largest period the window allows when the default reaches past it', async () => {
    renderTab({ fetchDays: 31, historyDays: 90, retentionDays: 14 });
    const select = await screen.findByLabelText<HTMLSelectElement>('stations.sim.period');
    expect(select.value).toBe('14');
  });

  it('says what a Refresh calls, by whether station signal reads are on', async () => {
    renderTab();
    expect(await screen.findByText('stations.sim.refreshHintProviderOnly')).toBeTruthy();
    expect(screen.queryByText('stations.sim.refreshHint')).toBeNull();
    cleanup();
    renderTab({}, '8901', true);
    expect(await screen.findByText('stations.sim.refreshHint')).toBeTruthy();
    expect(screen.queryByText('stations.sim.refreshHintProviderOnly')).toBeNull();
  });

  it('disables periods beyond the history window or the retention with the reason', async () => {
    renderTab({ historyDays: 10, retentionDays: 90 });
    const select = await screen.findByLabelText<HTMLSelectElement>('stations.sim.period');
    const option = (v: string) => [...select.options].find((o) => o.value === v);
    expect(option('7')?.disabled).toBe(false);
    expect(option('14')?.disabled).toBe(true);
    expect(option('14')?.title).toContain('stations.sim.periodBeyondHistory');
    cleanup();
    renderTab({ historyDays: 90, retentionDays: 7 });
    const second = await screen.findByLabelText<HTMLSelectElement>('stations.sim.period');
    const blocked = [...second.options].find((o) => o.value === '31');
    expect(blocked?.disabled).toBe(true);
    expect(blocked?.title).toContain('stations.sim.periodBeyondRetention');
  });

  it('shows why longer periods are not offered as visible text', async () => {
    renderTab({ historyDays: 10, retentionDays: 90 });
    expect(
      await screen.findByText(
        'stations.sim.periodBlockedHistory {"provider":"Hologram","days":10}',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/stations\.sim\.periodBlockedRetention/)).toBeNull();
    cleanup();
    // Before the first Refresh no provider is known: the note reads whole without its name.
    renderTab({ provider: null, historyDays: 7, retentionDays: 90 });
    expect(
      await screen.findByText('stations.sim.periodBlockedHistoryNoProvider {"days":7}'),
    ).toBeTruthy();
    const period = screen.getByLabelText<HTMLSelectElement>('stations.sim.period');
    expect([...period.options].find((o) => o.value === '14')?.title).toBe(
      'stations.sim.periodBeyondHistoryNoProvider {"days":7}',
    );
    cleanup();
    renderTab({ historyDays: 90, retentionDays: 7 });
    expect(await screen.findByText('stations.sim.periodBlockedRetention {"days":7}')).toBeTruthy();
    cleanup();
    renderTab();
    await screen.findByLabelText('stations.sim.period');
    expect(screen.queryByText(/stations\.sim\.periodBlocked/)).toBeNull();
  });

  it('re-clamps the chosen period when a reload shortens the retention', async () => {
    renderTab();
    const select = await screen.findByLabelText<HTMLSelectElement>('stations.sim.period');
    fireEvent.change(select, { target: { value: '31' } });
    expect(select.value).toBe('31');
    apiMock.get.mockImplementation((url: string) => {
      if (url === '/v1/stations/st1/sim') return Promise.resolve({ ...MATCHED, retentionDays: 14 });
      if (url.startsWith('/v1/stations/st1/sim/timeline')) return Promise.resolve(timeline);
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    fireEvent.click(screen.getByRole('button', { name: /stations\.sim\.refresh$/ }));
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLSelectElement>('stations.sim.period').value).toBe('7');
    });
  });

  it('uses the coverage time zone of the reply for the range dialog days', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    apiMock.get.mockImplementation((url: string) => {
      if (url === '/v1/stations/st1/sim') {
        return Promise.resolve({ ...MATCHED, coverageTimeZone: 'Pacific/Kiritimati' });
      }
      if (url.startsWith('/v1/stations/st1/sim/timeline')) return Promise.resolve(timeline);
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <StationConnectivityTab
            stationId="st1"
            iccid="8901"
            timezone="Etc/GMT+12"
            stationSignalEnabled={false}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.customRange' }));
    const dialog = await screen.findByRole('dialog');
    const to = within(dialog).getByLabelText<HTMLInputElement>('common.endDate');
    expect(to.value).toBe(zonedDate(new Date(), 'Pacific/Kiritimati'));
  });

  it('Refresh sends the chosen days and shows one result line per part', async () => {
    renderTab();
    fireEvent.change(await screen.findByLabelText('stations.sim.period'), {
      target: { value: '3' },
    });
    fireEvent.click(screen.getByRole('button', { name: /stations\.sim\.refresh$/ }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/stations/st1/sim/refresh', { days: 3 });
    });
    const lines = await screen.findByTestId('sim-refresh-result');
    expect(lines.textContent).toContain(
      'stations.sim.result.providerOk {"sessions":"stations.sim.result.sessionCount {\\"count\\":12,\\"formatted\\":\\"12\\"}","alerts":"stations.sim.result.alertCount {\\"count\\":1,\\"formatted\\":\\"1\\"}"}',
    );
    expect(lines.textContent).toContain('stations.sim.result.stationSkipped.signalOff');
  });

  it('shows the translated error of a refused Refresh', async () => {
    apiMock.post.mockRejectedValue(new ApiError(400, { error: 'x', code: 'SIM_FEATURE_DISABLED' }));
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /stations\.sim\.refresh$/ }));
    expect(await screen.findByText('tr:errors.SIM_FEATURE_DISABLED')).toBeTruthy();
  });

  it('says a Refresh of an inactive SIM was refused and reloads the SIM status', async () => {
    apiMock.post.mockRejectedValue(new ApiError(409, { error: 'x', code: 'SIM_INACTIVE' }));
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /stations\.sim\.refresh$/ }));
    const reads = getCalls().filter((url) => url === '/v1/stations/st1/sim').length;
    expect(await screen.findByText('tr:errors.SIM_INACTIVE')).toBeTruthy();
    await waitFor(() => {
      expect(getCalls().filter((url) => url === '/v1/stations/st1/sim').length).toBeGreaterThan(
        reads,
      );
    });
  });

  it('shows the result line of each provider part skip reason', async () => {
    for (const [reason, key] of [
      ['attached_elsewhere', 'attachedElsewhere'],
      ['attach_conflict', 'attachConflict'],
      ['no_iccid', 'noIccid'],
    ]) {
      apiMock.post.mockResolvedValue({
        provider: { result: 'skipped', reason },
        station: { result: 'skipped', reason: 'signal_off' },
      });
      renderTab();
      fireEvent.click(await screen.findByRole('button', { name: /stations\.sim\.refresh$/ }));
      expect((await screen.findByTestId('sim-refresh-result')).textContent).toContain(
        `stations.sim.result.providerSkipped.${String(key)}`,
      );
      cleanup();
    }
  });

  it('shows the wait of a rate limited Refresh', async () => {
    apiMock.post.mockRejectedValue(
      new ApiError(429, { error: 'x', code: 'SIM_PROVIDER_RATE_LIMITED', retryAfter: 30 }),
    );
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /stations\.sim\.refresh$/ }));
    expect(await screen.findByText('stations.sim.rateLimitedRetry {"seconds":30}')).toBeTruthy();
  });

  it('Custom Range opens the date dialog and Fetch sends the range', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.customRange' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('common.startDate'), {
      target: { value: dayOffset(3) },
    });
    fireEvent.change(within(dialog).getByLabelText('common.endDate'), {
      target: { value: dayOffset(2) },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.fetch' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledTimes(1);
    });
    const body = apiMock.post.mock.calls[0]?.[1] as { from: string; to: string };
    expect(body.from).toBe(`${dayOffset(3)}T00:00:00.000Z`);
    expect(body.to).toBe(`${dayOffset(1)}T00:00:00.000Z`);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('shows a failed coverage read in the dialog with Retry', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.customRange' }));
    const dialog = await screen.findByRole('dialog');
    apiMock.get.mockImplementation((url: string) => {
      if (url === '/v1/stations/st1/sim') return Promise.resolve(MATCHED);
      if (url.includes('limit=1')) return Promise.reject(new Error('down'));
      if (url.startsWith('/v1/stations/st1/sim/timeline')) return Promise.resolve(timeline);
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    fireEvent.change(within(dialog).getByLabelText('common.startDate'), {
      target: { value: dayOffset(4) },
    });
    expect(await within(dialog).findByText('common.loadError')).toBeTruthy();
    const coverageCalls = (): number => getCalls().filter((u) => u.includes('limit=1')).length;
    const before = coverageCalls();
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.retry' }));
    await waitFor(() => {
      expect(coverageCalls()).toBeGreaterThan(before);
    });
  });

  it('limits the dialog dates to the window and today', async () => {
    renderTab({ historyDays: 90, retentionDays: 30 });
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.customRange' }));
    const dialog = await screen.findByRole('dialog');
    const start = within(dialog).getByLabelText<HTMLInputElement>('common.startDate');
    const end = within(dialog).getByLabelText<HTMLInputElement>('common.endDate');
    // The window bounds both days; the two calendars are linked (no start after
    // the end, no end before the start).
    expect(start.dataset['min']).toBe(dayOffset(30));
    expect(start.dataset['max']).toBe(end.value !== '' ? end.value : dayOffset(0));
    expect(end.dataset['min']).toBe(start.value !== '' ? start.value : dayOffset(30));
    expect(end.dataset['max']).toBe(dayOffset(0));
    for (const input of [start, end]) expect(input.getAttribute('aria-label')).toBeNull();
  });

  it('refuses a range longer than 31 days in the dialog', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.customRange' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('common.startDate'), {
      target: { value: dayOffset(40) },
    });
    fireEvent.change(within(dialog).getByLabelText('common.endDate'), {
      target: { value: dayOffset(1) },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.fetch' }));
    expect(await within(dialog).findByText('stations.sim.rangeTooLong {"days":31}')).toBeTruthy();
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('says Not Fetched Yet before the first Refresh', async () => {
    renderTab({
      provider: null,
      reason: 'not_looked_up',
      capabilities: null,
      status: null,
      statusFetchedAt: null,
      attachment: null,
      lastFetchedAt: null,
    });
    const empty = await screen.findByTestId('sim-empty-not_looked_up');
    expect(within(empty).getByText('stations.sim.notFetchedYet')).toBeTruthy();
  });

  it('links a station without an ICCID to the Details tab', async () => {
    renderTab({
      provider: null,
      reason: 'no_iccid',
      capabilities: null,
      status: null,
      attachment: null,
    });
    const link = await screen.findByRole('link', { name: 'stations.sim.goToDetails' });
    expect(link.getAttribute('href')).toBe('/?tab=info');
  });

  it('links to the SIM provider settings only for users who can read them', async () => {
    const off = {
      provider: null,
      reason: 'no_provider_configured' as const,
      capabilities: null,
      status: null,
      attachment: null,
    };
    renderTab(off);
    const link = await screen.findByRole('link', { name: 'stations.sim.goToSettings' });
    expect(link.getAttribute('href')).toBe('/settings?tab=integrations&sub=simProviders');
    cleanup();
    perms.delete('settings.integrations:read');
    renderTab(off);
    expect(await screen.findByText('stations.sim.emptyNoProvider')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'stations.sim.goToSettings' })).toBeNull();
    cleanup();
    perms.add('settings.integrations:read');
    access.allSites = false;
    renderTab(off);
    expect(await screen.findByText('stations.sim.emptyNoProvider')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'stations.sim.goToSettings' })).toBeNull();
  });

  it('looks a missing SIM up again with a Refresh that skips the miss cache', async () => {
    renderTab({
      provider: null,
      reason: 'not_found',
      capabilities: null,
      status: null,
      attachment: null,
    });
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.lookUpAgain' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/stations/st1/sim/refresh', {
        days: 7,
        retryLookup: true,
      });
    });
  });

  it('explains a SIM attached to another station, linking to it for all-site users with sims:read', async () => {
    const elsewhere = {
      provider: null,
      reason: 'attached_elsewhere' as const,
      capabilities: null,
      status: null,
      attachment: null,
    };
    perms.add('sims:read');
    renderTab(elsewhere, '89012345678901234567');
    expect(await screen.findByText('stations.sim.emptyAttachedElsewhere')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'stations.sim.findSim' });
    expect(link.getAttribute('href')).toBe('/sims?search=89012345678901234567');
    expect(link.className).toContain('text-link');
    cleanup();
    access.allSites = false;
    renderTab(elsewhere, '89012345678901234567');
    await screen.findByText('stations.sim.emptyAttachedElsewhere');
    expect(screen.queryByRole('link', { name: 'stations.sim.findSim' })).toBeNull();
    cleanup();
    access.allSites = true;
    perms.delete('sims:read');
    renderTab(elsewhere, '89012345678901234567');
    await screen.findByText('stations.sim.emptyAttachedElsewhere');
    expect(screen.queryByRole('link', { name: 'stations.sim.findSim' })).toBeNull();
  });

  it('explains an inactive SIM', async () => {
    perms.add('sims:read');
    renderTab(
      {
        provider: null,
        reason: 'sim_inactive',
        capabilities: null,
        status: null,
        attachment: null,
      },
      '89012345678901234567',
    );
    expect(await screen.findByText('stations.sim.emptySimInactive')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'stations.sim.findSim' }).getAttribute('href')).toBe(
      '/sims?search=89012345678901234567',
    );
  });

  it('shows the stored status with its time and the provider state beside the badge', async () => {
    renderTab();
    expect(await screen.findByText('stations.sim.state.active')).toBeTruthy();
    expect(
      screen.getByText('stations.sim.providerState {"provider":"Hologram","state":"LIVE"}'),
    ).toBeTruthy();
    expect(screen.getByText(/stations\.sim\.fetchedAt/)).toBeTruthy();
    expect(screen.getByText('T-Mobile (LTE)')).toBeTruthy();
    expect(screen.getByText(/stations\.sim\.notReported .*stations\.sim\.cellId/)).toBeTruthy();
    expect(screen.queryByTestId('sim-from-station')).toBeNull();
  });

  it('shows the data of a 1NCE SIM against its data plan, which has no billing period', async () => {
    renderTab({
      provider: '1nce',
      status: {
        ...(MATCHED.status as NonNullable<StationSimStatus['status']>),
        usage: { bytes: 900, periodEnd: '2027-12-29T00:00:00Z', limitBytes: 1000 },
      },
    });
    expect(await screen.findByText('stations.sim.planUsage')).toBeTruthy();
    expect(screen.getByText(/^stations\.sim\.planUsageUntil /)).toBeTruthy();
    expect(screen.getByText(/^stations\.sim\.planUsageWarning /)).toBeTruthy();
    expect(screen.queryByText('stations.sim.usage')).toBeNull();
  });

  it('warns when usage passes 80 percent of a reported limit', async () => {
    renderTab({
      status: {
        ...(MATCHED.status as NonNullable<StationSimStatus['status']>),
        usage: { bytes: 900, periodEnd: null, limitBytes: 1000 },
      },
    });
    expect(await screen.findByText(/stations\.sim\.usageWarning/)).toBeTruthy();
    cleanup();
    renderTab();
    await screen.findByTestId('sim-provider-status');
    expect(screen.queryByText(/stations\.sim\.usageWarning/)).toBeNull();
  });

  it('confirms an unconfirmed SIM through a dialog naming the ICCID and provider', async () => {
    apiMock.post.mockResolvedValue({ confirmed: true, confirmedAt: '2026-10-22T00:00:00Z' });
    renderTab({ attachment: UNCONFIRMED }, '89012345678901234567');
    expect(await screen.findByText(/^stations\.sim\.unconfirmedNotice/)).toBeTruthy();
    const reset = screen.getByRole('button', { name: 'stations.sim.resetNetwork' });
    expect((reset as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'stations.sim.confirmSim' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('"iccid":"89012345678901234567"');
    expect(dialog.textContent).toContain('"provider":"Hologram"');
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.confirmSim' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/stations/st1/sim/attachment/confirm', {
        attachmentId: 42,
      });
    });
  });

  it('reloads the SIM status when the attachment changed after the dialog opened', async () => {
    apiMock.post.mockRejectedValue(
      new ApiError(409, { error: 'x', code: 'SIM_ATTACHMENT_CHANGED' }),
    );
    renderTab({ attachment: UNCONFIRMED }, '89012345678901234567');
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.confirmSim' }));
    const dialog = await screen.findByRole('dialog');
    const reads = apiMock.get.mock.calls.filter(([url]) => url === '/v1/stations/st1/sim').length;
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.confirmSim' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        expect.objectContaining({
          variant: 'destructive',
          title: 'tr:errors.SIM_ATTACHMENT_CHANGED',
        }),
      );
    });
    await waitFor(() => {
      expect(
        apiMock.get.mock.calls.filter(([url]) => url === '/v1/stations/st1/sim').length,
      ).toBeGreaterThan(reads);
    });
    // The dialog stays open on the reloaded attachment, so the person sees what they confirm.
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('confirms no SIM the person has not seen when the station gets another one', async () => {
    const ONE = '89012345678901234567';
    const TWO = '89019999999999999999';
    const item = (id: number, iccid: string): NonNullable<StationSimStatus['simHistory']>[0] => ({
      id,
      simId: `sim_${String(id)}`,
      iccid,
      source: 'reported',
      attachedAt: '2026-10-21T09:30:00.000Z',
      detachedAt: null,
      detachReason: null,
      confirmed: false,
    });
    renderTab({ attachment: UNCONFIRMED, simHistory: [item(42, ONE)] }, ONE);
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.confirmSim' }));
    const dialog = await screen.findByRole('dialog');
    apiMock.get.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/v1/stations/st1/sim'
          ? {
              ...MATCHED,
              attachment: { ...UNCONFIRMED, id: 43 },
              simHistory: [item(43, TWO), item(42, ONE)],
            }
          : timeline,
      ),
    );
    apiMock.post.mockRejectedValueOnce(
      new ApiError(409, { error: 'x', code: 'SIM_ATTACHMENT_CHANGED' }),
    );
    const confirm = (): HTMLButtonElement =>
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'stations.sim.confirmSim' });
    fireEvent.click(confirm());
    // The window says so, still names the old SIM and confirms nothing.
    await within(dialog).findByTestId('sim-confirm-changed');
    expect(dialog.textContent).toContain(ONE);
    expect(confirm().disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.confirmShowNew' }));
    expect(dialog.textContent).toContain(TWO);
    apiMock.post.mockResolvedValue({ confirmed: true, confirmedAt: '2026-10-22T00:00:00Z' });
    fireEvent.click(confirm());
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenLastCalledWith('/v1/stations/st1/sim/attachment/confirm', {
        attachmentId: 43,
      });
    });
  });

  it('offers Confirm SIM, View SIM and Detach SIM while no provider knows the entered SIM', async () => {
    perms.add('sims:read');
    renderTab({
      ...UNCONFIRMED_SIM,
      provider: null,
      capabilities: null,
      reason: 'not_found',
      attachment: { ...UNCONFIRMED, source: 'entered' },
    });
    expect(await screen.findByText('stations.sim.unconfirmedNoticeNoProvider')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'stations.sim.viewSim' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'stations.sim.detachSim' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'stations.sim.confirmSim' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('stations.sim.confirmDescriptionNoProvider');
  });

  it.each([
    [409, 'SIM_INACTIVE'],
    [404, 'SIM_NOT_FOUND'],
  ])('reloads the SIM status when Confirm SIM answers %i %s', async (status, code) => {
    apiMock.post.mockRejectedValue(new ApiError(status, { error: 'x', code }));
    renderTab({ attachment: UNCONFIRMED });
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.confirmSim' }));
    const dialog = await screen.findByRole('dialog');
    const reads = getCalls().filter((url) => url === '/v1/stations/st1/sim').length;
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.confirmSim' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        variant: 'destructive',
        title: `tr:errors.${code}`,
      });
    });
    await waitFor(() => {
      expect(getCalls().filter((url) => url === '/v1/stations/st1/sim').length).toBeGreaterThan(
        reads,
      );
    });
  });

  it('explains why Reset Network is disabled before the SIM is confirmed', async () => {
    renderTab({ attachment: UNCONFIRMED });
    const reset = await screen.findByRole('button', { name: 'stations.sim.resetNetwork' });
    expect((reset as HTMLButtonElement).disabled).toBe(true);
    const trigger = screen.getByTestId('sim-reset-disabled');
    expect(trigger.tabIndex).toBe(0);
    expect(trigger.contains(reset)).toBe(true);
    expect(trigger.getAttribute('aria-describedby')).toBeTruthy();
    fireEvent.focus(trigger);
    expect((await screen.findByRole('tooltip')).textContent).toBe('stations.sim.resetNeedsConfirm');
  });

  it('detaches the SIM after a confirmation and reloads the SIM status', async () => {
    apiMock.delete.mockResolvedValue({ success: true });
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.detachSim' }));
    const before = getCalls().length;
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('stations.sim.detachSimDescription')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.detachSim' }));
    await waitFor(() => {
      expect(apiMock.delete).toHaveBeenCalledWith(
        '/v1/stations/st1/sim/attachment?attachmentId=41',
      );
    });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        variant: 'success',
        title: 'stations.sim.detachSimSuccess',
      });
    });
    await waitFor(() => {
      expect(getCalls().slice(before)).toContain('/v1/stations/st1/sim');
    });
  });

  it('reads the SIM again when the station got another one meanwhile', async () => {
    apiMock.delete.mockRejectedValue(
      new ApiError(409, { error: 'x', code: 'SIM_ATTACHMENT_CHANGED' }),
    );
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.detachSim' }));
    const before = getCalls().length;
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.detachSim' }));
    await waitFor(() => {
      expect(getCalls().slice(before)).toContain('/v1/stations/st1/sim');
    });
    expect(toastMock).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
  });

  it.each(['stations:write', 'sims:write'])('changes no SIM without %s', async (missing) => {
    perms.delete(missing);
    renderTab();
    await screen.findByTestId('sim-provider-status');
    expect(screen.queryByRole('button', { name: 'stations.sim.detachSim' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'stations.sim.resetNetwork' })).toBeNull();
  });

  it('links to the SIM page with sims:read for a confirmed attachment', async () => {
    perms.add('sims:read');
    renderTab();
    const link = await screen.findByRole('link', { name: 'stations.sim.viewSim' });
    expect(link.getAttribute('href')).toBe('/sims/sim_1');
    expect(link.className).toContain('text-link');
    cleanup();
    perms.delete('sims:read');
    renderTab();
    await screen.findByTestId('sim-provider-status');
    expect(screen.queryByRole('link', { name: 'stations.sim.viewSim' })).toBeNull();
  });

  it('links to an unconfirmed SIM only for users with access to every site', async () => {
    perms.add('sims:read');
    renderTab({ attachment: UNCONFIRMED });
    expect(
      (await screen.findByRole('link', { name: 'stations.sim.viewSim' })).getAttribute('href'),
    ).toBe('/sims/sim_2');
    cleanup();
    access.allSites = false;
    renderTab({ attachment: UNCONFIRMED });
    await screen.findByText(/^stations\.sim\.unconfirmedNotice/);
    expect(screen.queryByRole('link', { name: 'stations.sim.viewSim' })).toBeNull();
    cleanup();
    renderTab();
    expect(await screen.findByRole('link', { name: 'stations.sim.viewSim' })).toBeTruthy();
  });

  it('shows the wait of a refused network reset', async () => {
    apiMock.post.mockRejectedValue(
      new ApiError(429, { error: 'x', code: 'SIM_PROVIDER_RATE_LIMITED', retryAfter: 45 }),
    );
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.resetNetwork' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.resetNetwork' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        variant: 'destructive',
        title: 'stations.sim.rateLimitedRetry {"seconds":45}',
      });
    });
  });

  it('says an unconfirmed attachment fetches nothing until Confirm SIM, and lists no alerts', async () => {
    renderTab(UNCONFIRMED_SIM);
    expect(
      await screen.findByText('stations.sim.unconfirmedNotice {"provider":"Hologram"}'),
    ).toBeTruthy();
    expect(screen.queryByTestId('sim-recent-alerts')).toBeNull();
  });

  it('names where the ICCID came from in the Confirm SIM dialog', async () => {
    const sourceText = async (attachment: Partial<typeof UNCONFIRMED>): Promise<string> => {
      cleanup();
      renderTab({ ...UNCONFIRMED_SIM, attachment: { ...UNCONFIRMED, ...attachment } });
      fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.confirmSim' }));
      const dialog = await screen.findByRole('dialog');
      return within(dialog).getByTestId('sim-confirm-source').textContent;
    };
    expect(await sourceText({})).toBe('stations.sim.confirmSource.reported');
    const sam = { id: 'usr_2', name: 'Sam Site' };
    for (const source of ['entered', 'attached', 'imported'] as const) {
      expect(await sourceText({ source, attachedBy: sam })).toBe(
        `stations.sim.confirmSource.${source} {"name":"Sam Site"}`,
      );
      // A person the viewer cannot see, or one without a name, is "another user".
      expect(await sourceText({ source, attachedBy: null })).toBe(
        `stations.sim.confirmSource.${source}Unknown`,
      );
      expect(await sourceText({ source, attachedBy: { id: 'usr_3', name: null } })).toBe(
        `stations.sim.confirmSource.${source}Unknown`,
      );
    }
  });

  it('says why a reset was refused for the attachment state and reloads the SIM status', async () => {
    for (const code of ['SIM_INACTIVE', 'SIM_ATTACHMENT_NOT_CONFIRMED']) {
      apiMock.post.mockRejectedValue(new ApiError(409, { error: 'x', code }));
      renderTab();
      fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.resetNetwork' }));
      const dialog = await screen.findByRole('dialog');
      const reads = getCalls().filter((url) => url === '/v1/stations/st1/sim').length;
      fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.resetNetwork' }));
      await waitFor(() => {
        expect(toastMock).toHaveBeenCalledWith({
          variant: 'destructive',
          title: `tr:errors.${code}`,
        });
      });
      await waitFor(() => {
        expect(getCalls().filter((url) => url === '/v1/stations/st1/sim').length).toBeGreaterThan(
          reads,
        );
      });
      cleanup();
      vi.clearAllMocks();
    }
  });

  it('shows the translated error of a reset whose cooldown could not be checked', async () => {
    apiMock.post.mockRejectedValue(
      new ApiError(503, { error: 'x', code: 'SIM_RESET_UNAVAILABLE' }),
    );
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.resetNetwork' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.resetNetwork' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        variant: 'destructive',
        title: 'tr:errors.SIM_RESET_UNAVAILABLE',
      });
    });
  });

  it('hides Confirm SIM without access to every site or stations:write', async () => {
    access.allSites = false;
    renderTab({ attachment: UNCONFIRMED });
    await screen.findByText(/^stations\.sim\.unconfirmedNotice/);
    expect(screen.queryByRole('button', { name: 'stations.sim.confirmSim' })).toBeNull();
    cleanup();
    access.allSites = true;
    perms.delete('stations:write');
    renderTab({ attachment: UNCONFIRMED });
    await screen.findByText(/^stations\.sim\.unconfirmedNotice/);
    expect(screen.queryByRole('button', { name: 'stations.sim.confirmSim' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'stations.sim.resetNetwork' })).toBeNull();
  });

  it('resets the network of a confirmed SIM after the confirmation', async () => {
    apiMock.post.mockResolvedValue({ status: 'accepted' });
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.resetNetwork' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('stations.sim.resetDescription')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.resetNetwork' }));
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/stations/st1/sim/network-reset', {});
    });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        variant: 'success',
        title: 'stations.sim.resetSuccess',
      });
    });
  });

  it('says a reset the provider queued runs within a few minutes', async () => {
    apiMock.post.mockResolvedValue({ status: 'submitted' });
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'stations.sim.resetNetwork' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'stations.sim.resetNetwork' }));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith({
        variant: 'success',
        title: 'stations.sim.resetSubmitted',
      });
    });
  });

  it('hides Reset Network when the provider does not support it', async () => {
    renderTab({
      capabilities: {
        ...(MATCHED.capabilities as NonNullable<StationSimStatus['capabilities']>),
        networkReset: false,
      },
    });
    await screen.findByTestId('sim-provider-status');
    expect(screen.queryByRole('button', { name: 'stations.sim.resetNetwork' })).toBeNull();
  });

  it('labels each coverage day with text and an accessible name', async () => {
    timeline = {
      ...EMPTY_TIMELINE,
      days: [
        { date: dayOffset(6), label: 'has_data' },
        { date: dayOffset(5), label: 'no_sessions' },
        { date: dayOffset(4), label: 'partial' },
        { date: dayOffset(3), label: 'not_fetched' },
        { date: dayOffset(2), label: 'unavailable' },
        { date: dayOffset(0), label: 'pending' },
      ],
    };
    renderTab();
    const strip = await screen.findByTestId('sim-coverage-scroll');
    for (const key of [
      'hasData',
      'noSessions',
      'partial',
      'pending',
      'notFetched',
      'unavailable',
    ]) {
      expect(within(strip).getAllByText(`stations.simCoverage.${key}`).length).toBe(1);
    }
    expect(within(strip).getAllByLabelText(/stations\.simCoverage\.dayLabel/).length).toBe(6);
    expect(screen.getByText('stations.simCoverage.legend')).toBeTruthy();
    // The tone marks the border and icon; the date and label stay in the body text color.
    const notFetched = within(screen.getByTestId(`sim-coverage-day-${dayOffset(3)}`)).getByTestId(
      'sim-coverage-cell',
    );
    expect(notFetched.className).toContain('border-dashed');
    expect(notFetched.className).not.toContain('destructive');
    expect(notFetched.className).toContain('text-foreground');
    expect(notFetched.querySelector('svg')?.getAttribute('class')).toContain('text-warning-text');
    const hasData = within(screen.getByTestId(`sim-coverage-day-${dayOffset(6)}`)).getByTestId(
      'sim-coverage-cell',
    );
    expect(hasData.className).toContain('border-success');
    expect(hasData.className).toContain('text-foreground');
    expect(hasData.querySelector('svg')?.getAttribute('class')).toContain('text-success');
    // A clickable day and a static day have the same box.
    const box = (el: HTMLElement): string[] =>
      el.className
        .split(/\s+/)
        .filter((c) => c !== '' && !/^(bg|border)-/.test(c))
        .sort();
    expect(box(notFetched)).toEqual(box(hasData));
    // Phones: the strip scrolls in its own container instead of widening the page.
    expect(strip.className).toContain('overflow-x-auto');
    expect(strip.className).toContain('max-w-full');
    expect(strip.firstElementChild?.className).toContain('w-max');
  });

  it('opens the date dialog with a Not Fetched day filled in', async () => {
    timeline = { ...EMPTY_TIMELINE, days: [{ date: dayOffset(3), label: 'not_fetched' }] };
    renderTab();
    const day = await screen.findByTestId(`sim-coverage-day-${dayOffset(3)}`);
    fireEvent.click(within(day).getByRole('button'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText<HTMLInputElement>('common.startDate').value).toBe(
      dayOffset(3),
    );
    expect(within(dialog).getByLabelText<HTMLInputElement>('common.endDate').value).toBe(
      dayOffset(3),
    );
  });

  it('shows one Not Fetched row per gap with a Fetch button for its range', async () => {
    timeline = {
      ...EMPTY_TIMELINE,
      items: [
        {
          at: new Date().toISOString(),
          source: 'ocpp',
          kind: 'disconnected',
          details: { reason: 'server_shutdown' },
        },
      ],
      days: [
        { date: dayOffset(4), label: 'not_fetched' },
        { date: dayOffset(3), label: 'not_fetched' },
        { date: dayOffset(2), label: 'has_data' },
      ],
    };
    renderTab();
    const gap = await screen.findByTestId('sim-timeline-gap');
    expect(gap.textContent).toContain('stations.simCoverage.notFetchedRange');
    expect(screen.getByText(/stations\.sim\.disconnectReason\.serverShutdown/)).toBeTruthy();
    fireEvent.click(within(gap).getByRole('button', { name: 'stations.sim.fetch' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText<HTMLInputElement>('common.startDate').value).toBe(
      dayOffset(4),
    );
    expect(within(dialog).getByLabelText<HTMLInputElement>('common.endDate').value).toBe(
      dayOffset(3),
    );
  });

  it('labels each disconnect with its likely cause and what to check next', async () => {
    timeline = {
      ...EMPTY_TIMELINE,
      items: [
        { at: '2026-10-21T10:00:00Z', source: 'ocpp', kind: 'connected', details: {} },
        {
          at: '2026-10-21T09:00:00Z',
          source: 'ocpp',
          kind: 'disconnected',
          details: { offlineCause: 'network' },
        },
        {
          at: '2026-10-21T08:00:00Z',
          source: 'ocpp',
          kind: 'disconnected',
          details: { offlineCause: 'sim_account' },
        },
      ],
    };
    renderTab();
    const list = await screen.findByTestId('sim-timeline');
    expect(within(list).getByText('stations.sim.offlineCause.network')).toBeTruthy();
    expect(within(list).getByText('stations.sim.offlineCause.simAccount')).toBeTruthy();
    const hints = within(list)
      .getAllByTestId('offline-cause-hint')
      .map((h) => h.textContent);
    expect(hints).toEqual([
      'stations.sim.offlineCauseHint.network',
      'stations.sim.offlineCauseHint.simAccount',
    ]);
  });

  it('groups the timeline by day with one icon per event kind', async () => {
    timeline = {
      ...EMPTY_TIMELINE,
      total: 6,
      items: [
        { at: '2026-10-22T10:00:00Z', source: 'ocpp', kind: 'connected', details: {} },
        {
          at: '2026-10-22T08:00:00Z',
          source: 'sim',
          kind: 'session',
          details: {
            provider: 'hologram',
            endedAt: '2026-10-22T09:30:00Z',
            bytes: 2000,
            networkName: 'AT&T',
          },
        },
        { at: '2026-10-21T23:00:00Z', source: 'sim', kind: 'data_limit', details: {} },
        {
          at: '2026-10-21T22:00:00Z',
          source: 'ocpp',
          kind: 'signal_low',
          details: { instance: '1', actualValue: '-101' },
        },
        {
          at: '2026-10-21T21:00:00Z',
          source: 'sim',
          kind: 'sim_detached',
          details: { iccid: '8944500102198304826', reason: 'detached' },
        },
        {
          at: '2026-10-21T20:00:00Z',
          source: 'ocpp',
          kind: 'disconnected',
          details: { offlineCause: 'pending' },
        },
      ],
    };
    renderTab();
    const list = await screen.findByTestId('sim-timeline');
    const days = within(list).getAllByTestId('sim-timeline-day');
    expect(days).toHaveLength(2);
    expect(within(days[0] as HTMLElement).getAllByTestId(/^sim-timeline-item-/)).toHaveLength(2);
    expect(within(days[1] as HTMLElement).getAllByTestId(/^sim-timeline-item-/)).toHaveLength(4);
    const headings = within(list).getAllByRole('heading', { level: 4 });
    expect(headings.map((h) => h.textContent)).toEqual([
      'Thursday, October 22, 2026',
      'Wednesday, October 21, 2026',
    ]);
    const tone = (kind: string): string | null =>
      within(list)
        .getByTestId(`sim-timeline-item-${kind}`)
        .querySelector('[data-tone]')
        ?.getAttribute('data-tone') ?? null;
    expect(tone('connected')).toBe('success');
    expect(tone('session')).toBe('info');
    expect(tone('data_limit')).toBe('destructive');
    expect(tone('signal_low')).toBe('warning');
    expect(tone('sim_detached')).toBe('muted');
    expect(tone('disconnected')).toBe('muted');
    const session = within(list).getByTestId('sim-timeline-item-session');
    // Time in the left column, then the duration, data used and network on one detail line.
    expect(within(session).getByTestId('timeline-item-time').textContent).toBe('8:00:00 AM');
    expect(within(session).getByText('1h 30m · 2 KB · AT&T')).toBeTruthy();
    // A pending cause reads as a warning badge with its text.
    const pending = within(list).getByText('stations.sim.offlineCause.pending');
    expect(pending.className).toContain('warning');
  });

  it('shows the empty timeline state when no event is in the range', async () => {
    renderTab();
    expect(await screen.findByText('stations.sim.timelineEmpty')).toBeTruthy();
    expect(screen.queryByTestId('sim-timeline')).toBeNull();
  });

  it('labels the timeline sources and pages with Prev and Next', async () => {
    timeline = {
      ...EMPTY_TIMELINE,
      items: [
        {
          at: '2026-10-21T10:00:00Z',
          source: 'sim',
          kind: 'session',
          details: { endedAt: '2026-10-21T11:00:00Z', bytes: 2048, networkName: 'AT&T' },
        },
        { at: '2026-10-21T09:00:00Z', source: 'sim', kind: 'data_limit', details: {} },
      ],
      total: 30,
      nextCursor: 'c1',
    };
    renderTab();
    const list = await screen.findByTestId('sim-timeline');
    expect(within(list).getAllByText('stations.sim.sourceSim')).toHaveLength(2);
    expect(within(list).getByText('stations.sim.kind.session')).toBeTruthy();
    expect(within(list).getByText('stations.sim.kind.dataLimit')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /loadMore/ })).toBeNull();
    expect(
      getCalls().some((u) => u.includes('/sim/timeline?') && u.includes('page=1&limit=10')),
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /common\.next/ }));
    await waitFor(() => {
      expect(getCalls().some((u) => u.includes('page=2&limit=10'))).toBe(true);
    });
    expect(getCalls().some((u) => u.includes('cursor='))).toBe(false);
  });

  it('lists the newest stored SIM alerts and says they arrive with a Refresh', async () => {
    renderTab({
      recentAlerts: [
        { kind: 'data_limit', receivedAt: '2026-10-21T09:00:00Z' },
        { kind: 'device_changed', receivedAt: '2026-10-20T09:00:00Z' },
      ],
    });
    const section = await screen.findByTestId('sim-recent-alerts');
    expect(within(section).getByText('stations.sim.kind.dataLimit')).toBeTruthy();
    expect(within(section).getByText('stations.sim.kind.deviceChanged')).toBeTruthy();
    expect(within(section).getByText('stations.sim.alertsRefreshNote')).toBeTruthy();
  });

  it('says no SIM alerts are stored, and hides the list when the provider has none', async () => {
    renderTab({ recentAlerts: [] });
    const section = await screen.findByTestId('sim-recent-alerts');
    expect(within(section).getByText('stations.sim.noRecentAlerts')).toBeTruthy();
    cleanup();
    const capabilities = MATCHED.capabilities;
    if (capabilities == null) throw new Error('MATCHED has capabilities');
    renderTab({ capabilities: { ...capabilities, alerts: false } });
    await screen.findByText(/stations\.sim\.notReported/);
    expect(screen.queryByTestId('sim-recent-alerts')).toBeNull();
  });

  const STATION: NonNullable<StationSimStatus['station']> = {
    protocol: 'ocpp2x',
    deviceModel: 'ok',
    readAt: '2026-10-21T10:00:00Z',
    values: { 'DataLink[Modem1].SignalStrength': '-91', 'DataLink[Modem1].Active': 'true' },
    dataLinks: [
      {
        instance: 'Modem1',
        values: { SignalStrength: '-91', Active: 'true', NetworkAddress: '10.0.0.7' },
        signalUnit: 'dBm',
        signal: { value: -91, unit: 'dBm', inferred: false, dbm: -91, grade: 'poor' },
      },
    ],
    activeNetworkProfile: '1',
    thresholds: { goodDbm: -65, fairDbm: -85 },
  };

  it('renders the station values only when the reply carries them', async () => {
    renderTab();
    await screen.findByText(/stations\.sim\.providerState/);
    expect(screen.queryByTestId('sim-from-station')).toBeNull();
    cleanup();
    renderTab({ station: STATION });
    const section = await screen.findByTestId('sim-from-station');
    expect(within(section).getByText('stations.sim.station.signalStrength')).toBeTruthy();
    expect(within(section).getByText('stations.sim.station.active')).toBeTruthy();
    expect(within(section).getByText('stations.sim.station.yes')).toBeTruthy();
    expect(within(section).getByText('10.0.0.7')).toBeTruthy();
    expect(within(section).getByText('stations.sim.station.activeNetworkProfile')).toBeTruthy();
  });

  it('shows the signal grade with the value and its source', async () => {
    renderTab({ station: STATION });
    const signal = await screen.findByTestId('sim-signal');
    expect(signal.textContent).toContain('stations.sim.station.dbmValue');
    expect(within(signal).getByText('stations.sim.station.grade.poor')).toBeTruthy();
    expect(screen.getByText('stations.sim.station.source')).toBeTruthy();
    const info = screen.getByLabelText('stations.sim.station.gradeInfo');
    expect(info.tabIndex).toBe(0);
    fireEvent.focus(info);
    expect((await screen.findByRole('tooltip')).textContent).toContain(
      'stations.sim.station.gradeCaveat',
    );
  });

  it('offers Read Device Model before the station reported a modem, only with stations:write', async () => {
    apiMock.post.mockResolvedValue({ success: true });
    renderTab({ station: { ...STATION, deviceModel: 'unread', dataLinks: [], readAt: null } });
    const section = await screen.findByTestId('sim-from-station');
    fireEvent.click(
      within(section).getByRole('button', { name: 'stations.sim.station.readDeviceModel' }),
    );
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/v1/stations/st1/configurations/refresh', {});
    });
    cleanup();
    perms.delete('stations:write');
    renderTab({ station: { ...STATION, deviceModel: 'unread', dataLinks: [], readAt: null } });
    const readOnly = await screen.findByTestId('sim-from-station');
    expect(
      within(readOnly).queryByRole('button', { name: 'stations.sim.station.readDeviceModel' }),
    ).toBeNull();
    expect(
      within(readOnly).getByText('stations.sim.station.deviceModelUnreadReadOnly'),
    ).toBeTruthy();
  });

  it('hides the station section when the station reports no modem', async () => {
    renderTab({ station: { ...STATION, deviceModel: 'no_datalink', dataLinks: [] } });
    await screen.findByText(/stations\.sim\.providerState/);
    expect(screen.queryByTestId('sim-from-station')).toBeNull();
  });

  it('lists the OCPP 1.6 keys as the station reported them', async () => {
    renderTab({
      station: {
        ...STATION,
        protocol: 'ocpp1.6',
        deviceModel: null,
        dataLinks: [],
        activeNetworkProfile: null,
        values: { RSSI: '-83', MCC: null },
      },
    });
    const section = await screen.findByTestId('sim-from-station');
    expect(within(section).getByText('RSSI')).toBeTruthy();
    expect(within(section).getByText('-83')).toBeTruthy();
    expect(within(section).getByText('stations.sim.station.ocpp16Keys')).toBeTruthy();
  });

  it('labels the low signal events of the timeline', async () => {
    timeline = {
      ...EMPTY_TIMELINE,
      items: [
        {
          at: '2026-10-21T10:00:00Z',
          source: 'ocpp',
          kind: 'signal_restored',
          details: { instance: 'Modem1', actualValue: '-88' },
        },
        {
          at: '2026-10-21T09:00:00Z',
          source: 'ocpp',
          kind: 'signal_low',
          details: { instance: 'Modem1', actualValue: '-104' },
        },
      ],
    };
    renderTab();
    const list = await screen.findByTestId('sim-timeline');
    expect(within(list).getByText('stations.sim.kind.signalLow')).toBeTruthy();
    expect(within(list).getByText('stations.sim.kind.signalRestored')).toBeTruthy();
    expect(within(list).getByText(/stations\.sim\.signalReading \{"value":"-104"\}/)).toBeTruthy();
  });
});

describe('StationConnectivityTab SIM change', () => {
  const OLD = {
    id: 1,
    simId: 'sim_old',
    iccid: '8944500000000000072',
    source: 'reported',
    attachedAt: '2026-12-15T02:58:41Z',
    detachedAt: '2026-12-15T23:05:57Z',
    detachReason: 'iccid_changed',
    confirmed: true,
  };
  const NEW = {
    id: 2,
    simId: null,
    iccid: '8988303000000000010',
    source: 'reported',
    attachedAt: '2026-12-15T23:05:57Z',
    detachedAt: null,
    detachReason: null,
    confirmed: false,
  };

  it('names the old and the new SIM masked, and that the new one waits for Confirm SIM', async () => {
    renderTab({ ...UNCONFIRMED_SIM, simHistory: [NEW, OLD] });
    const notice = await screen.findByTestId('sim-changed-notice');
    expect(notice.textContent).toContain('"from":"894450…0072"');
    expect(notice.textContent).toContain('"to":"898830…0010"');
    expect(notice.textContent).toContain('stations.sim.changed.unconfirmed');
    expect(notice.textContent).not.toContain('8944500000000000072');
  });

  it('shows no notice when the newest change was not a reported SIM change', async () => {
    renderTab({ simHistory: [{ ...OLD, detachReason: 'detached' }] });
    await screen.findByTestId('station-sim-history');
    expect(screen.queryByTestId('sim-changed-notice')).toBeNull();
  });

  it('lists the station SIMs with from, to, reason and source, linking only a SIM the reader may open', async () => {
    perms.add('sims:read');
    renderTab({ ...UNCONFIRMED_SIM, simHistory: [NEW, OLD] });
    const oldRow = await screen.findByTestId('station-sim-history-1');
    expect(within(oldRow).getByRole('link', { name: '894450…0072' }).getAttribute('href')).toBe(
      '/sims/sim_old',
    );
    expect(within(oldRow).getByText('sims.detail.attachments.reason.iccidChanged')).toBeTruthy();
    expect(within(oldRow).getByText('sims.detail.attachments.sourceLabel.reported')).toBeTruthy();
    const newRow = screen.getByTestId('station-sim-history-2');
    expect(within(newRow).queryByRole('link')).toBeNull();
    expect(within(newRow).getByText('898830…0010')).toBeTruthy();
    expect(within(newRow).getByText('stations.sim.history.unconfirmed')).toBeTruthy();
    expect(within(newRow).getByText('sims.detail.attachments.open')).toBeTruthy();
  });

  it('shows the empty history', async () => {
    renderTab({ simHistory: [] });
    const card = await screen.findByTestId('station-sim-history');
    expect(within(card).getByText('stations.sim.history.empty')).toBeTruthy();
  });

  it('shows the SIM change on the timeline with the ICCID masked', async () => {
    timeline = {
      ...EMPTY_TIMELINE,
      total: 2,
      items: [
        {
          at: '2026-12-15T23:05:57.010Z',
          source: 'sim',
          kind: 'sim_attached',
          details: { iccid: NEW.iccid, attachmentSource: 'reported' },
        },
        {
          at: '2026-12-15T23:05:57.000Z',
          source: 'sim',
          kind: 'sim_detached',
          details: { iccid: OLD.iccid, attachmentSource: 'reported', reason: 'iccid_changed' },
        },
      ],
    };
    renderTab({ simHistory: [NEW, OLD] });
    expect(await screen.findByText('stations.sim.kind.simAttached')).toBeTruthy();
    expect(screen.getByText('stations.sim.kind.simDetached')).toBeTruthy();
    expect(
      screen.getByText(
        '894450…0072 · sims.detail.attachments.sourceLabel.reported · sims.detail.attachments.reason.iccidChanged',
      ),
    ).toBeTruthy();
  });
});
