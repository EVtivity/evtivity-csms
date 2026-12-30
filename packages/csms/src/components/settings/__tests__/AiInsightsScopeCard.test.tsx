// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { apiMock } = vi.hoisted(() => ({ apiMock: { get: vi.fn(), put: vi.fn() } }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { name?: string; mode?: string }) => {
      const value = opts?.name ?? opts?.mode;
      return value != null ? `${key}(${value})` : key;
    },
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});

import { AiInsightsScopeCard } from '../AiInsightsScopeCard';

// The viewer holds the write permissions of the controls under test, at every site.
vi.mock('@/lib/auth', async () => {
  const { mockUseAuth } = await import('@/__tests__/helpers/auth-mock');
  const granted = new Set<string>(['settings.system:write']);
  const mocked = {
    useHasPermission: (perm: string) => granted.has(perm),
    useHasAllSiteAccess: () => true,
    useHasCompanyWidePermission: (perm: string) => granted.has(perm),
  };
  return { ...mocked, useAuth: mockUseAuth(mocked) };
});

const SCOPE = {
  mode: 'all',
  stationsWithoutSite: 0,
  sites: [
    { id: 'sit_a', name: 'Alpha', selected: true, stationCount: 2, stationsTurnedOff: 0 },
    { id: 'sit_b', name: 'Beta', selected: true, stationCount: 1, stationsTurnedOff: 0 },
  ],
};
const STATIONS = [
  { id: 'sta_1', stationId: 'CS-1', enabled: true },
  { id: 'sta_2', stationId: 'CS-2', enabled: true },
];

function wrap(ui: React.ReactNode): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  apiMock.get.mockImplementation((url: string) =>
    Promise.resolve(url.endsWith('/stations') ? STATIONS : SCOPE),
  );
  apiMock.put.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AI Insights Scope card', () => {
  it('starts on All Sites with no site list', async () => {
    wrap(<AiInsightsScopeCard canWrite opsOff={false} />);
    const all = await screen.findByRole('radio', { name: /settings.aiInsightsScope.mode.all/ });
    expect((all as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByTestId('ai-insights-scope-sites')).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /save/i }).disabled).toBe(true);
  });

  it('selects sites, turns a station off and saves only what changed', async () => {
    wrap(<AiInsightsScopeCard canWrite opsOff={false} />);
    fireEvent.click(
      await screen.findByRole('radio', { name: /settings.aiInsightsScope.mode.selected/ }),
    );
    expect(screen.getByText('settings.unsavedChanges')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('switch', { name: 'settings.aiInsightsScope.siteToggle(Beta)' }),
    );
    // Turning a site off asks first and names what stops.
    expect(screen.getByText('settings.aiInsightsScope.siteOff')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.toggleOff.confirm' }));
    // Open Alpha and turn one station off.
    fireEvent.click(within(screen.getByTestId('ai-scope-site-sit_a')).getByRole('button'));
    const stations = await screen.findByTestId('ai-scope-stations-sit_a');
    expect(apiMock.get).toHaveBeenCalledWith('/v1/settings/ai/insights-scope/sites/sit_a/stations');
    fireEvent.click(within(stations).getByRole('switch', { name: 'CS-2' }));
    expect(screen.getByText('settings.aiInsightsScope.stationOff')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.toggleOff.confirm' }));
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenCalledWith('/v1/settings/ai/insights-scope', {
        mode: 'selected',
        sites: [{ siteId: 'sit_b', selected: false }],
        stations: [{ stationId: 'sta_2', enabled: false }],
      });
    });
  });

  /** Turns Beta off on a stored Selected Sites scope and saves; the save is refused. */
  async function refusedSave(storedAfter: 'all' | 'selected'): Promise<void> {
    let mode = 'selected';
    apiMock.get.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith('/stations') ? STATIONS : { ...SCOPE, mode }),
    );
    apiMock.put.mockImplementationOnce(() => {
      mode = storedAfter;
      return Promise.reject(new Error('refused by the server'));
    });
    wrap(<AiInsightsScopeCard canWrite opsOff={false} />);
    fireEvent.click(
      await screen.findByRole('switch', { name: 'settings.aiInsightsScope.siteToggle(Beta)' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'common.toggleOff.confirm' }));
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
  }

  it('says after a refused save that another person stored All Sites, and saves over it on request', async () => {
    await refusedSave('all');
    expect(
      await screen.findByText(
        'settings.aiInsightsScope.changedByOther(settings.aiInsightsScope.mode.all)',
      ),
    ).toBeTruthy();
    // The own choice stays on the page, not saved yet.
    const selected = screen.getByRole<HTMLInputElement>('radio', {
      name: /settings.aiInsightsScope.mode.selected/,
    });
    expect(selected.checked).toBe(true);
    const beta = screen.getByRole('switch', {
      name: 'settings.aiInsightsScope.siteToggle(Beta)',
    });
    expect(beta.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('settings.unsavedChanges')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => {
      expect(apiMock.put).toHaveBeenLastCalledWith('/v1/settings/ai/insights-scope', {
        mode: 'selected',
        sites: [{ siteId: 'sit_b', selected: false }],
        stations: [],
      });
    });
  });

  it('takes the stored All Sites after a refused save when the user picks it', async () => {
    await refusedSave('all');
    await screen.findByText(/changedByOther/);
    fireEvent.click(screen.getByRole('radio', { name: /settings.aiInsightsScope.mode.all/ }));
    expect(screen.queryByText(/changedByOther/)).toBeNull();
    expect(screen.queryByText('settings.unsavedChanges')).toBeNull();
  });

  it('gives the reason of the server when nobody changed the scope', async () => {
    await refusedSave('selected');
    expect(await screen.findByText('refused by the server')).toBeTruthy();
    expect(screen.queryByText(/changedByOther/)).toBeNull();
  });

  it('keeps the site list in a fixed height box that scrolls, with expanded stations inside it', async () => {
    wrap(<AiInsightsScopeCard canWrite opsOff={false} />);
    fireEvent.click(
      await screen.findByRole('radio', { name: /settings.aiInsightsScope.mode.selected/ }),
    );
    const box = screen.getByTestId('ai-insights-scope-sites-scroll');
    expect(box.className).toContain('h-96');
    expect(box.className).toContain('overflow-y-auto');
    expect(box.getAttribute('role')).toBe('region');
    expect(box.getAttribute('aria-label')).toBe('settings.aiInsightsScope.siteListLabel');
    expect(box.getAttribute('tabindex')).toBe('0');
    fireEvent.click(within(screen.getByTestId('ai-scope-site-sit_a')).getByRole('button'));
    const stations = await screen.findByTestId('ai-scope-stations-sit_a');
    expect(box.contains(stations)).toBe(true);
  });

  it('disables a station switch while its site is not selected', async () => {
    apiMock.get.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/stations')
          ? STATIONS
          : {
              ...SCOPE,
              mode: 'selected',
              sites: [{ ...SCOPE.sites[0], selected: false }],
            },
      ),
    );
    wrap(<AiInsightsScopeCard canWrite opsOff={false} />);
    fireEvent.click(within(await screen.findByTestId('ai-scope-site-sit_a')).getByRole('button'));
    const stations = await screen.findByTestId('ai-scope-stations-sit_a');
    const toggle = within(stations).getByRole<HTMLButtonElement>('switch', { name: 'CS-1' });
    expect(toggle.disabled).toBe(true);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('filters the sites by name', async () => {
    apiMock.get.mockResolvedValue({ ...SCOPE, mode: 'selected' });
    wrap(<AiInsightsScopeCard canWrite opsOff={false} />);
    const search = await screen.findByLabelText('settings.aiInsightsScope.search');
    fireEvent.change(search, { target: { value: 'bet' } });
    // The shared search field searches once typing pauses.
    await waitFor(() => {
      expect(screen.queryByTestId('ai-scope-site-sit_a')).toBeNull();
    });
    expect(screen.getByTestId('ai-scope-site-sit_b')).toBeTruthy();
  });

  it('is disabled with a note while system-initiated AI is off, and enabled once it is on', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <AiInsightsScopeCard canWrite opsOff />
      </QueryClientProvider>,
    );
    const selected = await screen.findByRole<HTMLInputElement>('radio', {
      name: /settings.aiInsightsScope.mode.selected/,
    });
    // Disabled through the fieldset, so the property stays false: match :disabled.
    expect(selected.matches(':disabled')).toBe(true);
    expect(screen.getByTestId('ai-insights-scope-ops-off').textContent).toBe(
      'settings.aiSurface.ops.offNote',
    );
    rerender(
      <QueryClientProvider client={client}>
        <AiInsightsScopeCard canWrite opsOff={false} />
      </QueryClientProvider>,
    );
    expect(selected.matches(':disabled')).toBe(false);
    expect(screen.queryByTestId('ai-insights-scope-ops-off')).toBeNull();
  });

  it('is read-only without write access', async () => {
    wrap(<AiInsightsScopeCard canWrite={false} opsOff={false} />);
    const all = await screen.findByRole<HTMLInputElement>('radio', {
      name: /settings.aiInsightsScope.mode.all/,
    });
    expect(all.matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
  });
});
