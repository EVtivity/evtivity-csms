// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

import { LayoutLoadWindow, loadWindowStations } from '../LayoutLoadWindow';
import type { LoadManagementStation } from '../site-layout-data';
import { signInReadEverything, signOutTestViewer } from '@/__tests__/helpers/auth-state';

// Read access to every page, so the links render as links.
beforeEach(signInReadEverything);
afterEach(signOutTestViewer);

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});

const st = (id: string, stationId: string, over: Partial<LoadManagementStation> = {}) => ({
  id,
  stationId,
  currentDrawKw: 5,
  allocatedLimitKw: 7,
  stationMaxKw: 22,
  loadPriority: 5,
  isOnline: true,
  hasActiveSession: true,
  ...over,
});

afterEach(cleanup);

describe('loadWindowStations', () => {
  it('lists the focused station alone, else every station in natural id order', () => {
    const all = [st('sta_b', 'CS-10'), st('sta_a', 'CS-2')];
    expect(loadWindowStations(all, null).map((s) => s.stationId)).toEqual(['CS-2', 'CS-10']);
    expect(loadWindowStations(all, 'sta_b').map((s) => s.stationId)).toEqual(['CS-10']);
    // Only stations on a circuit (a reply without the circuit lists all).
    const some = [
      st('sta_b', 'CS-10', { circuitId: 'cir_1' }),
      st('sta_a', 'CS-2', { circuitId: null }),
    ];
    expect(loadWindowStations(some, null).map((s) => s.stationId)).toEqual(['CS-10']);
    expect(loadWindowStations(some, 'sta_a').map((s) => s.stationId)).toEqual(['CS-10']);
    // A selected station load management does not manage shows every station.
    expect(loadWindowStations(all, 'sta_x')).toHaveLength(2);
  });
});

describe('LayoutLoadWindow', () => {
  it('draws the root capacity and each station draw, limit and maximum, and closes', () => {
    const onClose = vi.fn();
    render(
      <MemoryRouter>
        <LayoutLoadWindow
          siteId="sit_1"
          stations={[st('sta_a', 'CS-1', { currentDrawKw: 10.5, allocatedLimitKw: 11 })]}
          roots={[
            {
              id: 'pnl_1',
              name: 'Main Panel',
              breakerRatingAmps: 200,
              maxContinuousKw: 66.6,
              currentDrawKw: 10.5,
              circuits: [],
              childPanels: [],
            },
          ]}
          focusId={null}
          onClose={onClose}
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('layout-load-node-pnl_1').textContent).toContain('Main Panel');
    const bar = screen.getByTestId('layout-load-station-CS-1').textContent;
    expect(bar).toContain('10.5 kW');
    expect(bar).toContain('11.0 kW');
    expect(bar).toContain('22.0 kW');
    expect(
      screen.getByRole('link', { name: 'sites.layoutView.loadView.open' }).getAttribute('href'),
    ).toBe('/sites/sit_1?tab=load-management');
    fireEvent.click(screen.getByRole('button', { name: 'sites.layoutView.loadView.close' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('says that a station has no limit, instead of a limit of 0 kW', () => {
    render(
      <MemoryRouter>
        <LayoutLoadWindow
          siteId="sit_1"
          stations={[st('sta_a', 'CS-1', { allocatedLimitKw: null })]}
          roots={[]}
          focusId={null}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );
    const bar = screen.getByTestId('layout-load-station-CS-1').textContent;
    expect(bar).toContain('loadManagement.barLimitNone');
    expect(bar).not.toContain('0.0 kW');
  });

  it('says so when no station is on a circuit', () => {
    render(
      <MemoryRouter>
        <LayoutLoadWindow
          siteId="sit_1"
          stations={[]}
          roots={[]}
          focusId={null}
          onClose={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('empty-state').textContent).toBe(
      'sites.layoutView.loadView.noStations',
    );
  });
});
