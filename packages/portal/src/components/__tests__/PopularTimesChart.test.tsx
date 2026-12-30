// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => 'light' }));
type YTooltip = { y: { formatter: (average: number) => string } };
const chart = vi.hoisted(() => ({ colors: [] as string[], tooltip: null as YTooltip | null }));
vi.mock('@/components/ui/apex-chart', () => ({
  ApexChart: ({ options }: { options: { colors: string[]; tooltip: YTooltip } }) => {
    chart.colors = options.colors;
    chart.tooltip = options.tooltip;
    return null;
  },
}));

import { PopularTimesChart } from '../PopularTimesChart';

/** The day shown first, the hour named as now and the hour drawn as now. */
function shown(now: string, timezone: string): { day: string; now: string; bar: number } {
  vi.setSystemTime(new Date(now));
  render(<PopularTimesChart data={[{ dow: 1, hour: 9, avgSessions: 2 }]} timezone={timezone} />);
  const day = screen.getAllByRole('radio').find((r) => r.getAttribute('aria-checked') === 'true');
  const result = {
    day: day?.textContent ?? '',
    now: screen.getByText(/^\d+ [AP]M:$/).textContent,
    bar: chart.colors.findIndex((c) => !c.endsWith('99')),
  };
  cleanup();
  return result;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // The clock of the browser: nine hours behind Berlin, seventeen behind Tokyo.
  vi.stubEnv('TZ', 'America/Los_Angeles');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('Popular Times tooltip', () => {
  it('writes the average in the number format of the page', () => {
    shown('2026-12-28T17:30:00Z', 'UTC');
    expect(chart.tooltip?.y.formatter(1234.5)).toBe('1,234.5 charts.avgSessions');
  });
});

describe('Popular Times in the time zone of the site', () => {
  it('marks the hour of the site, not of the browser', () => {
    expect(new Date('2026-12-28T17:30:00Z').getHours()).toBe(9);
    expect(shown('2026-12-28T17:30:00Z', 'Europe/Berlin')).toEqual({
      day: 'charts.mon',
      now: '6 PM:',
      bar: 18,
    });
  });

  it('opens the day of the site when midnight lies between the two', () => {
    // Sunday 16:30 in Los Angeles, Monday 01:30 in Berlin and 09:30 in Tokyo.
    expect(new Date('2026-12-28T00:30:00Z').getDay()).toBe(0);
    expect(shown('2026-12-28T00:30:00Z', 'Europe/Berlin')).toEqual({
      day: 'charts.mon',
      now: '1 AM:',
      bar: 1,
    });
    expect(shown('2026-12-28T00:30:00Z', 'Asia/Tokyo')).toMatchObject({
      day: 'charts.mon',
      bar: 9,
    });
    // The other way: Monday 08:30 in Berlin is Sunday 21:30 in Honolulu.
    expect(shown('2026-12-28T07:30:00Z', 'Pacific/Honolulu')).toEqual({
      day: 'charts.sun',
      now: '9 PM:',
      bar: 21,
    });
  });
});
