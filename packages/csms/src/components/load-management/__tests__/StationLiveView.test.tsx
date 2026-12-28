// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

vi.hoisted(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (options == null) return key;
      const rest = { ...options };
      delete rest['defaultValue'];
      return Object.keys(rest).length === 0 ? key : `${key} ${JSON.stringify(rest)}`;
    },
    i18n: { language: 'en' },
  }),
}));

import { StationLiveView, type LiveStation } from '../StationLiveView';
import { signInReadEverything, signOutTestViewer } from '@/__tests__/helpers/auth-state';

// Read access to every page, so the links render as links.
beforeEach(signInReadEverything);
afterEach(signOutTestViewer);

const charging: LiveStation = {
  id: 'sta_1',
  stationId: 'EM4-MASTER-02',
  isOnline: true,
  hasActiveSession: true,
  currentDrawKw: 18.2,
  allocatedLimitKw: 30.3,
  maxPowerKw: 77,
  loadPriority: 5,
  allocationLimitedBy: 'circuit_limit',
  evseLimits: [
    { evseNumber: 1, limitA: 16, limitKw: 11, reason: 'tariff_limit' },
    { evseNumber: 3, limitA: 0, limitKw: 0, reason: 'ac_min_pause' },
  ],
  sessions: [
    {
      sessionId: 'ses_a',
      evseNumber: 1,
      startedAt: '2026-12-02T10:00:00.000Z',
      drawKw: 11,
      paused: false,
      tariff: { id: 'trf_p', name: 'Premium', loadPriority: 8, maxCurrentA: 16 },
      driver: { id: 'drv_1', name: 'Lena Berg' },
    },
    {
      sessionId: 'ses_b',
      evseNumber: 3,
      startedAt: '2026-12-02T10:05:00.000Z',
      drawKw: null,
      paused: true,
      tariff: null,
      driver: { id: 'drv_2', name: null },
    },
  ],
};

const idle: LiveStation = {
  ...charging,
  id: 'sta_2',
  stationId: 'CS-IDLE',
  hasActiveSession: false,
  sessions: [],
};

function renderView(stations: LiveStation[], strategy: 'equal_share' | 'priority_based') {
  return render(
    <MemoryRouter>
      <StationLiveView stations={stations} strategy={strategy} />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
});

describe('StationLiveView', () => {
  it('shows the power bar green while the draw equals the limit, red only above it', () => {
    const atLimit = renderView([{ ...charging, currentDrawKw: 30.3 }], 'equal_share');
    expect(atLimit.container.querySelector('.bg-destructive')).toBeNull();
    cleanup();
    const above = renderView([{ ...charging, currentDrawKw: 31 }], 'equal_share');
    expect(above.container.querySelector('.bg-destructive')).not.toBeNull();
  });

  it('shows the station maximum the station pane shows: unit boxes held to their budgets', () => {
    renderView([{ ...charging, maxPowerKw: 352, stationMaxKw: 176.64 }], 'equal_share');
    const figures = screen.getByTestId('power-bar-figures').textContent;
    expect(figures).toContain('176.6 kW');
    expect(figures).not.toContain('352.0 kW');
    cleanup();
    // A reply without it (an older API) falls back to the EVSE ratings summed.
    renderView([{ ...charging, maxPowerKw: 77 }], 'equal_share');
    expect(screen.getByTestId('power-bar-figures').textContent).toContain('77.0 kW');
  });

  it('shows only the stations with a charging session', () => {
    renderView([idle, charging], 'equal_share');
    expect(screen.getByTestId('live-station-EM4-MASTER-02')).toBeTruthy();
    expect(screen.queryByTestId('live-station-CS-IDLE')).toBeNull();
  });

  it('shows the empty state when no station charges', () => {
    renderView([idle], 'equal_share');
    expect(screen.getByText('loadManagement.live.noActive')).toBeTruthy();
  });

  it('lists each session with its limit, reason, tariff, driver and pause mark', () => {
    renderView([charging], 'equal_share');
    const first = screen.getByTestId('live-session-ses_a');
    expect(within(first).getByText('16.0 A')).toBeTruthy();
    expect(within(first).getByText('loadManagement.reasons.tariff_limit')).toBeTruthy();
    expect(within(first).getByText('Premium')).toBeTruthy();
    expect(within(first).getByRole('link', { name: 'Lena Berg' }).getAttribute('href')).toBe(
      '/drivers/drv_1',
    );
    expect(within(first).queryByText('loadManagement.live.paused')).toBeNull();
    const second = screen.getByTestId('live-session-ses_b');
    expect(within(second).getByText('loadManagement.live.paused')).toBeTruthy();
    expect(within(second).getByRole('link', { name: 'common.unnamedDriver' })).toBeTruthy();
    expect(screen.getByText(/loadManagement\.live\.heldBy/)).toBeTruthy();
  });

  it('leaves out the tariff and driver columns the reply leaves out', () => {
    const masked: LiveStation = {
      ...charging,
      sessions: (charging.sessions ?? []).map((s) => {
        const copy = { ...s };
        delete copy.tariff;
        delete copy.driver;
        return copy;
      }),
    };
    renderView([masked], 'equal_share');
    expect(screen.queryByText('loadManagement.live.tariff')).toBeNull();
    expect(screen.queryByText('loadManagement.live.driver')).toBeNull();
    expect(screen.queryByText('Premium')).toBeNull();
  });

  it('shows the station priority under Priority Based only', () => {
    renderView([charging], 'equal_share');
    expect(screen.queryByText(/loadManagement\.live\.stationPriority/)).toBeNull();
    cleanup();
    renderView([charging], 'priority_based');
    expect(screen.getByText(/loadManagement\.live\.stationPriority/)).toBeTruthy();
  });

  it('says why a car is paused and until when', () => {
    const withHold = (pauseHeldUntil: string | null): LiveStation => ({
      ...charging,
      sessions: (charging.sessions ?? []).map((s) => (s.paused ? { ...s, pauseHeldUntil } : s)),
    });
    renderView([withHold('2026-12-02T10:20:00.000Z')], 'priority_based');
    expect(screen.getByTestId('live-pause-ses_b').textContent).toContain(
      'loadManagement.live.pausedUntil',
    );
    expect(screen.queryByTestId('live-pause-ses_a')).toBeNull();
    // Its own line below the table: a cell would cut it.
    expect(screen.getByTestId('live-pause-ses_b').closest('table')).toBeNull();
    cleanup();
    renderView([withHold(null)], 'priority_based');
    expect(screen.getByTestId('live-pause-ses_b').textContent).toContain(
      'loadManagement.live.pausedForRoom',
    );
  });

  it('says why a car at 0 A waits while the limits are not confirmed', () => {
    const [first] = charging.sessions ?? [];
    if (first == null) throw new Error('no session');
    render(
      <MemoryRouter>
        <StationLiveView
          stations={[{ ...charging, sessions: [{ ...first, drawKw: 0, waiting: true }] }]}
          strategy="equal_share"
        />
      </MemoryRouter>,
    );
    expect(screen.getByText('loadManagement.live.waiting')).toBeTruthy();
    expect(screen.getByTestId('live-pause-ses_a').textContent).toContain(
      'loadManagement.live.waitingForLimits',
    );
    expect(screen.queryByText('loadManagement.live.paused')).toBeNull();
  });

  it('says that a station has no limit instead of a limit of 0', () => {
    render(
      <MemoryRouter>
        <StationLiveView stations={[{ ...charging, allocatedLimitKw: null }]} strategy={null} />
      </MemoryRouter>,
    );
    const figures = screen.getByTestId('power-bar-figures');
    expect(figures.textContent).toContain('loadManagement.barLimitNone');
    expect(figures.textContent).not.toContain('0.0 kW');
  });
});
