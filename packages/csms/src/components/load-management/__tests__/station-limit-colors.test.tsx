// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One color per station limit state everywhere: the tree icon, the pane badge
// and the inline message read the three tones of station-limit-colors.ts.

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
import {
  STATION_LIMIT_SEVERITY,
  STATION_LIMIT_STATES,
  type StationLimitState,
} from '@evtivity/load-rules/station-limit-status';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));

import { CircuitStationTable } from '../CircuitStationTable';
import { StationLimitStatusBadge, StationLimitStatusMessage } from '../StationLimitStatusBadge';
import { stationLimitTone } from '../station-limit-colors';

/** The tone each state must read as: the owner's three colors. */
const EXPECTED: Record<StationLimitState, 'waiting' | 'wrong'> = {
  over_limit: 'wrong',
  above_limit: 'wrong',
  refused_retrying: 'wrong',
  no_reply_retrying: 'wrong',
  session_stop_refused: 'wrong',
  other_limit_found: 'wrong',
  offline_power_kept: 'wrong',
  may_exceed_limit: 'wrong',
  waiting_for_reply: 'waiting',
  waiting_for_reading: 'waiting',
  raise_waiting: 'waiting',
  held_for_limit_check: 'waiting',
};

/** The color word every element of a tone carries in its classes. */
const COLOR = { waiting: 'warning', wrong: 'destructive' } as const;

afterEach(() => {
  cleanup();
});

function renderAll(state: StationLimitState): void {
  const issues = [{ state, severity: STATION_LIMIT_SEVERITY[state] }];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <CircuitStationTable
          siteId="sit_one"
          stations={[
            {
              id: 'sta_one',
              stationId: 'CS-ONE',
              currentDrawKw: 0,
              allocatedLimitKw: 11,
              maxPowerKw: 22,
              isOnline: true,
              hasActiveSession: true,
              limitStatus: issues,
            },
          ]}
          selectedId={null}
          onSelect={() => undefined}
        />
        <StationLimitStatusBadge issues={issues} />
        <StationLimitStatusMessage issues={issues} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('station limit status colors', () => {
  it.each(STATION_LIMIT_STATES.map((s) => [s]))(
    'colors %s alike on the tree icon, the badge and the message',
    (state) => {
      const tone = EXPECTED[state];
      expect(stationLimitTone([{ state, severity: STATION_LIMIT_SEVERITY[state] }])).toBe(tone);
      renderAll(state);
      const color = COLOR[tone];
      const icon = screen.getByTestId('tree-node-icon-station').getAttribute('class') ?? '';
      // The shape carries the tone too: a clock while waiting, a warning when wrong.
      const shape = screen.getByTestId('tree-node-status-station');
      expect(
        shape.querySelector(`svg.lucide-${tone === 'waiting' ? 'clock' : 'triangle-alert'}`),
      ).not.toBeNull();
      expect(shape.querySelector('title')).toBeNull();
      const badge = screen.getByTestId('station-limit-status').className;
      const message = screen.getByTestId('station-limit-status-message').className;
      expect(icon).toContain(`text-${color}`);
      expect(badge).toContain(`bg-${color}`);
      expect(message).toContain(`bg-${color}/10`);
      // Never the blue or the other tone.
      for (const el of [icon, badge, message]) {
        expect(el).not.toMatch(/\binfo\b|bg-info|text-info/);
        expect(el).not.toContain(tone === 'waiting' ? 'destructive' : 'warning');
      }
    },
  );

  it('colors a station in force green, with no badge or message', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <CircuitStationTable
            siteId="sit_one"
            stations={[
              {
                id: 'sta_one',
                stationId: 'CS-ONE',
                currentDrawKw: 0,
                allocatedLimitKw: 11,
                maxPowerKw: 22,
                isOnline: true,
                hasActiveSession: true,
                limitStatus: [],
              },
            ]}
            selectedId={null}
            onSelect={() => undefined}
          />
          <StationLimitStatusBadge issues={[]} />
          <StationLimitStatusMessage issues={[]} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('tree-node-icon-station').getAttribute('class')).toContain(
      'text-success',
    );
    expect(
      screen.getByTestId('tree-node-status-station').querySelector('svg.lucide-circle-check'),
    ).not.toBeNull();
    expect(screen.queryByTestId('station-limit-status')).toBeNull();
    expect(screen.queryByTestId('station-limit-status-message')).toBeNull();
  });

  it('colors a station red when a possible overload follows a waiting cause', () => {
    const issues = [
      { state: 'waiting_for_reply' as const, severity: 'neutral' as const },
      { state: 'may_exceed_limit' as const, severity: 'warning' as const },
    ];
    expect(stationLimitTone(issues)).toBe('wrong');
    render(
      <MemoryRouter>
        <StationLimitStatusBadge issues={issues} />
        <StationLimitStatusMessage issues={issues} />
      </MemoryRouter>,
    );
    // The station own cause leads, in the red of the possible overload.
    expect(screen.getByTestId('station-limit-status').dataset['state']).toBe('waiting_for_reply');
    expect(screen.getByTestId('station-limit-status').className).toContain('bg-destructive');
    expect(screen.getByTestId('station-limit-status-message').className).toContain(
      'bg-destructive/10',
    );
    expect(screen.getByTestId('station-limit-status-others').textContent).toContain(
      'may_exceed_limit',
    );
  });
});
