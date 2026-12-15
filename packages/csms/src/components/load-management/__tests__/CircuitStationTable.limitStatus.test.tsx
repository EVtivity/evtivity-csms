// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

// The auth store the shared write buttons read resolves the theme with matchMedia on load.
vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
    }),
  });
});
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));

import { CircuitStationTable, type CircuitStationStatus } from '../CircuitStationTable';
import { STATION_LIMIT_TONE_ICON_CLASS, stationLimitTone } from '../station-limit-colors';

const STATION: CircuitStationStatus = {
  id: 'sta_one',
  stationId: 'CS-ONE',
  currentDrawKw: 0,
  allocatedLimitKw: 11,
  maxPowerKw: 22,
  isOnline: true,
  hasActiveSession: true,
};

function renderRow(station: CircuitStationStatus): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <CircuitStationTable
          siteId="sit_one"
          stations={[station]}
          selectedId={null}
          onSelect={() => undefined}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

// The station icon with its status shape: one named image, no hover text.
const icon = (): Element => screen.getByTestId('tree-node-status-station');

afterEach(() => {
  cleanup();
});

describe('the station icon of the tree reads the limit status', () => {
  it('is green and named in force without an issue, with no status badge on the row', () => {
    renderRow({ ...STATION, limitStatus: [] });
    expect(icon().getAttribute('class')).toContain('text-success');
    expect(icon().getAttribute('role')).toBe('img');
    expect(icon().getAttribute('aria-label')).toBe('loadManagement.limitStatus.inForce');
    expect(screen.queryByTestId('station-limit-status')).toBeNull();
    expect(screen.queryByTestId('circuit-station-limit-status-CS-ONE')).toBeNull();
    expect(screen.getByText('status.online')).toBeTruthy();
  });

  it.each([
    ['waiting_for_reply', 'neutral', 'text-warning-text'],
    ['waiting_for_reading', 'neutral', 'text-warning-text'],
    ['held_for_limit_check', 'neutral', 'text-warning-text'],
    ['refused_retrying', 'warning', 'text-destructive'],
    ['no_reply_retrying', 'warning', 'text-destructive'],
    ['offline_power_kept', 'warning', 'text-destructive'],
    ['other_limit_found', 'warning', 'text-destructive'],
    ['session_stop_refused', 'warning', 'text-destructive'],
    ['over_limit', 'error', 'text-destructive'],
    ['may_exceed_limit', 'warning', 'text-destructive'],
  ] as const)('colors %s with %s and names it', (state, severity, color) => {
    renderRow({ ...STATION, limitStatus: [{ state, severity }] });
    expect(icon().getAttribute('class')).toContain(color);
    expect(icon().getAttribute('aria-label')).toBe(
      `loadManagement.limitStatus.${state}.label:{"stations":""}`,
    );
  });

  it('names the station a held raise waits for in the icon name, yellow', () => {
    renderRow({
      ...STATION,
      limitStatus: [{ state: 'raise_waiting', severity: 'neutral', stations: ['CS-TWO'] }],
    });
    expect(icon().getAttribute('class')).toContain('text-warning-text');
    expect(icon().getAttribute('aria-label')).toBe(
      'loadManagement.limitStatus.raise_waiting.label:{"stations":"CS-TWO"}',
    );
  });
});

describe('stationLimitTone', () => {
  it('maps no issue to in force, a wait to waiting and every other severity to wrong', () => {
    expect(stationLimitTone(undefined)).toBe('in_force');
    expect(stationLimitTone([])).toBe('in_force');
    expect(stationLimitTone([{ state: 'waiting_for_reading', severity: 'neutral' }])).toBe(
      'waiting',
    );
    expect(stationLimitTone([{ state: 'refused_retrying', severity: 'warning' }])).toBe('wrong');
    expect(stationLimitTone([{ state: 'over_limit', severity: 'error' }])).toBe('wrong');
    expect(STATION_LIMIT_TONE_ICON_CLASS).toEqual({
      in_force: 'text-success',
      waiting: 'text-warning-text',
      wrong: 'text-destructive',
    });
  });
});
