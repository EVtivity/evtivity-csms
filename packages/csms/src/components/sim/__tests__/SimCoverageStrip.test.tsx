// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en' },
  }),
}));

import { SimCoverageStrip } from '../SimCoverageStrip';
import type { CoverageDay } from '../sim-connectivity';

afterEach(() => {
  cleanup();
});

const DAYS: CoverageDay[] = [
  { date: '2026-12-15', label: 'has_data' },
  { date: '2026-12-16', label: 'partial' },
  { date: '2026-12-17', label: 'pending' },
];

function expectStretchedChain(date: string): void {
  // Every element from the li down to the cell stretches to the row height, so a day with a
  // two-line label (Partly Fetched) and one with a one-line label (Pending) share one height.
  const li = screen.getByTestId(`sim-coverage-day-${date}`);
  expect(li.className.split(' ')).toContain('flex');
  const cell = li.querySelector<HTMLElement>('[data-testid="sim-coverage-cell"]');
  expect(cell).not.toBeNull();
  expect(cell?.className.split(' ')).toContain('self-stretch');
  for (let el = cell?.parentElement; el != null && el !== li; el = el.parentElement) {
    const classes = el.className.split(' ');
    expect(classes.some((c) => c === 'flex' || c === 'inline-flex')).toBe(true);
    expect(classes.some((c) => c.startsWith('self-') && c !== 'self-stretch')).toBe(false);
  }
}

describe('SimCoverageStrip day cells', () => {
  it('stretches every day cell to the row height in a stretching row', () => {
    render(<SimCoverageStrip days={DAYS} onSelectDay={vi.fn()} />);
    const list = screen.getByRole('list', { name: 'stations.simCoverage.title' });
    expect(list.className.split(' ')).toContain('items-stretch');
    for (const day of DAYS) expectStretchedChain(day.date);
  });

  it('stretches the disabled fetch button cell too', () => {
    render(<SimCoverageStrip days={DAYS} onSelectDay={vi.fn()} disabledReason="inactive" />);
    for (const day of DAYS) expectStretchedChain(day.date);
  });

  it('keeps the month in its own sideways scroll', () => {
    render(<SimCoverageStrip days={DAYS} />);
    expect(screen.getByTestId('sim-coverage-scroll').className).toContain('overflow-x-auto');
  });
});
