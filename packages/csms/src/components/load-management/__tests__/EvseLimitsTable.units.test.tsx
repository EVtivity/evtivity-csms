// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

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
    t: (key: string, opts?: Record<string, unknown>) =>
      opts == null ? key : `${key}:${JSON.stringify(opts)}`,
    i18n: { language: 'en' },
  }),
}));

import { EvseLimitsTable, type EvseLimitsUnitGroup } from '../EvseLimitsTable';
import type { EvseLimitView } from '../evse-limit-text';
import { unitDefaultsSummary } from '../evse-limit-text';

function limit(evseNumber: number, unitId: string, limitA: number): EvseLimitView {
  return {
    evseNumber,
    unitId,
    kind: 'ac',
    limitA,
    limitKw: limitA * 0.69,
    paused: false,
    idle: limitA === 0,
    reason: limitA === 0 ? 'evse_default' : 'station_share',
    limitAt: '2026-12-01T10:00:00.000Z',
    profileId: 1_000_000_000 + evseNumber,
    profile: { evseId: evseNumber },
  };
}

const LIMITS = [
  limit(1, 'unt_a', 16),
  limit(2, 'unt_a', 0),
  limit(3, 'unt_b', 10),
  limit(4, 'unt_b', 0),
];

function unit(unitId: string, name: string): EvseLimitsUnitGroup {
  return {
    unitId,
    name,
    summary: unitDefaultsSummary(
      LIMITS.filter((l) => l.unitId === unitId),
      { kind: 'ac', maxCurrentA: 32, maxPowerKw: null },
    ),
  };
}

afterEach(() => {
  cleanup();
});

describe('EvseLimitsTable grouped by unit box', () => {
  it('puts each box on one full-width row and every EVSE on its own row under it', () => {
    render(
      <EvseLimitsTable limits={LIMITS} units={[unit('unt_a', 'Box A'), unit('unt_b', 'Box B')]} />,
    );
    const columns = screen.getAllByRole('columnheader').length;
    for (const [key, evses] of [
      ['unt_a', [1, 2]],
      ['unt_b', [3, 4]],
    ] as const) {
      const group = screen.getByTestId(`evse-limit-unit-${key}`);
      const cells = within(group).getAllByRole('cell');
      expect(cells).toHaveLength(1);
      expect(cells[0]?.getAttribute('colspan')).toBe(String(columns));
      // A nowrap cell let the box summary stretch the table far past the pane.
      expect(cells[0]?.className).toContain('whitespace-normal');
      // The box name, then its one-line Total / Max / Used right-aligned, no bar.
      expect(within(group).getByTestId(`evse-limit-unit-heading-${key}`).textContent).toContain(
        key === 'unt_a' ? 'Box A' : 'Box B',
      );
      expect(group.textContent).not.toContain('loadManagement.stationMaxPower');
      const figures = within(group).getByTestId('evse-limits-summary-figures');
      // One line: "Total x / Max y A / z % Used", right-aligned (owner request 2026-12-02).
      expect(figures.textContent).toMatch(
        /^loadManagement\.evseLimitsSummary:.* \/ loadManagement\.evseLimitsSummaryUsed:/,
      );
      expect(figures.className).toContain('text-right');
      expect(within(group).queryByTestId('allocation-bar')).toBeNull();
      expect(within(group).getByTestId('evse-limits-summary-row')).toBeTruthy();
      let next = group.nextElementSibling;
      for (const evse of evses) {
        expect(next?.getAttribute('data-testid')).toBe(`evse-limit-row-${String(evse)}`);
        expect(next?.querySelectorAll('td')).toHaveLength(columns);
        next = next?.nextElementSibling ?? null;
      }
    }
    expect(screen.getAllByTestId(/^evse-limit-row-/)).toHaveLength(4);
  });
});
