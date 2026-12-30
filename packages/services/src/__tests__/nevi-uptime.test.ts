// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  NOT_IN_SERVICE,
  NOT_RECORDED,
  portWindowFigures,
  uptimeWindows,
  type Interval,
  type PortHistory,
} from '../report-generators/nevi-uptime.js';

const at = (iso: string): number => Date.parse(iso);
const span = (from: string, to: string): Interval => [at(from), at(to)];
const NOW = at('2025-05-10T12:00:00Z');
const Q1 = uptimeWindows(1, 2025);

function port(overrides: Partial<PortHistory> = {}): PortHistory {
  return {
    inServiceSince: at('2023-01-15T09:00:00Z'),
    recordedFrom: at('2023-01-15T09:00:00Z'),
    retiredAt: null,
    outages: [],
    excluded: [],
    ...overrides,
  };
}

const figures = (history: PortHistory, now = NOW) =>
  Q1.map((window) => portWindowFigures(history, window, now));
const uptimes = (history: PortHistory, now = NOW) =>
  figures(history, now).map((f) => (f != null && typeof f === 'object' ? f.uptimePercent : f));

describe('uptimeWindows', () => {
  // The dates of Table 9 of the EV-ChART guidance; its end dates are the last days included.
  it.each([
    [1, ['2024-02-01', '2024-03-01', '2024-04-01'], ['2025-02-01', '2025-03-01', '2025-04-01']],
    [4, ['2024-11-01', '2024-12-01', '2025-01-01'], ['2025-11-01', '2025-12-01', '2026-01-01']],
  ])('gives quarter %i three windows of twelve months in UTC', (quarter, starts, ends) => {
    const windows = uptimeWindows(quarter, 2025);
    expect(windows.map((w) => w.start)).toEqual(starts.map((d) => at(`${d}T00:00:00Z`)));
    expect(windows.map((w) => w.end)).toEqual(ends.map((d) => at(`${d}T00:00:00Z`)));
  });
});

describe('portWindowFigures', () => {
  it('counts an outage of the summer before in all three windows (example A)', () => {
    const history = port({ outages: [span('2024-08-01T00:00:00Z', '2024-09-01T00:00:00Z')] });
    // 44,640 of 525,600 minutes: 91.5068, rounded down.
    expect(figures(history)).toEqual(
      Q1.map(() => ({ uptimePercent: 91.5, outageMinutes: 44_640, excludedMinutes: 0 })),
    );
  });

  it('adds a day of outage with each month of the quarter (example B)', () => {
    const history = port({
      outages: [1, 2, 3].map((m) =>
        span(`2025-0${String(m)}-10T00:00Z`, `2025-0${String(m)}-11T00:00Z`),
      ),
    });
    // 99.7260, 99.4521 and 99.1781.
    expect(uptimes(history)).toEqual([99.72, 99.45, 99.17]);
  });

  it('drops an outage once it is more than twelve months ago', () => {
    const history = port({ outages: [span('2024-02-10T00:00:00Z', '2024-02-11T00:00:00Z')] });
    expect(uptimes(history)).toEqual([99.72, 100, 100]);
  });

  it('cuts an outage at the UTC edge of the window', () => {
    const history = port({ outages: [span('2024-01-31T20:00:00Z', '2024-02-01T06:00:00Z')] });
    expect(figures(history)[0]).toMatchObject({ outageMinutes: 360 });
  });

  it('rounds down, never up to the limit, and keeps an exact figure', () => {
    // 15,769 minutes: 96.99981 would round up to 97.
    const below = port({ outages: [[Q1[2].start, Q1[2].start + 15_769 * 60_000]] });
    expect(uptimes(below)[2]).toBe(96.99);
    // 15,768 minutes are 3% exactly; 1,419.12 are 0.27%, a value a binary fraction misses.
    const exact = port({ outages: [[Q1[2].start, Q1[2].start + 15_768 * 60_000]] });
    expect(uptimes(exact)[2]).toBe(97);
    const fraction = port({ outages: [[Q1[2].start, Q1[2].start + 1_419.12 * 60_000]] });
    expect(uptimes(fraction)[2]).toBe(99.73);
  });

  it('keeps 525,600 minutes for a window with February 29 and never goes below 0', () => {
    const leap = uptimeWindows(1, 2024)[1];
    const history = port({
      inServiceSince: at('2022-01-01T00:00:00Z'),
      recordedFrom: at('2022-01-01T00:00:00Z'),
      outages: [[leap.start, leap.end]],
    });
    expect(portWindowFigures(history, leap, NOW)).toEqual({
      uptimePercent: 0,
      outageMinutes: 527_040,
      excludedMinutes: 0,
    });
  });

  it('is not moved by a daylight saving change: March has 44,640 minutes', () => {
    const history = port({ outages: [span('2025-03-01T00:00:00Z', '2025-04-01T00:00:00Z')] });
    expect(figures(history)[2]).toMatchObject({ outageMinutes: 44_640, uptimePercent: 91.5 });
  });

  it('counts an excluded period over a month end in the windows it belongs to', () => {
    const history = port({
      outages: [span('2025-01-31T12:00:00Z', '2025-02-01T12:00:00Z')],
      excluded: [span('2025-01-31T18:00:00Z', '2025-02-01T06:00:00Z')],
    });
    expect(figures(history)).toMatchObject([
      { outageMinutes: 720, excludedMinutes: 360 },
      { outageMinutes: 1440, excludedMinutes: 720 },
      { outageMinutes: 1440, excludedMinutes: 720 },
    ]);
  });

  it('excludes only minutes of outage, each once', () => {
    const history = port({
      outages: [span('2025-01-10T00:00:00Z', '2025-01-10T10:00:00Z')],
      excluded: [
        // Begins while the port worked.
        span('2025-01-09T00:00:00Z', '2025-01-10T02:00:00Z'),
        // Overlaps the one before.
        span('2025-01-10T01:00:00Z', '2025-01-10T03:00:00Z'),
        // Not in an outage at all.
        span('2025-01-20T00:00:00Z', '2025-01-25T00:00:00Z'),
        // Ends before it starts (older data).
        span('2025-01-10T08:00:00Z', '2025-01-10T07:00:00Z'),
      ],
    });
    expect(figures(history)[0]).toMatchObject({ outageMinutes: 600, excludedMinutes: 180 });
  });

  it('lets an open excluded period run to the end of the outage', () => {
    const history = port({
      outages: [span('2025-01-10T00:00:00Z', '2025-01-11T00:00:00Z')],
      excluded: [[at('2025-01-10T12:00:00Z'), Infinity]],
    });
    expect(figures(history)[0]).toMatchObject({ outageMinutes: 1440, excludedMinutes: 720 });
  });

  it('leaves the uptime blank until the port served twelve months, with totals from its start', () => {
    const history = port({
      inServiceSince: at('2024-03-01T15:00:00Z'),
      recordedFrom: at('2024-03-01T15:00:00Z'),
      outages: [span('2025-01-10T00:00:00Z', '2025-01-11T00:00:00Z')],
    });
    // The window of February begins on the day of its first status.
    expect(uptimes(history)).toEqual([null, 99.72, 99.72]);
    expect(figures(history)[0]).toMatchObject({ outageMinutes: 1440 });
  });

  it('says Not in Service before the first status and for a port without one', () => {
    const later = port({
      inServiceSince: at('2025-03-05T00:00:00Z'),
      recordedFrom: at('2025-03-05T00:00:00Z'),
    });
    expect(uptimes(later)).toEqual([NOT_IN_SERVICE, NOT_IN_SERVICE, null]);
    expect(uptimes(port({ inServiceSince: null }))).toEqual(Q1.map(() => NOT_IN_SERVICE));
  });

  it('says Not Recorded while a part of the window is not known, never 100', () => {
    const history = port({ recordedFrom: at('2024-03-01T10:00:00Z') });
    expect(uptimes(history)).toEqual([NOT_RECORDED, 100, 100]);
    expect(uptimes(port({ recordedFrom: null }))).toEqual(Q1.map(() => NOT_RECORDED));
  });

  it('ends the service of a retired port', () => {
    const history = port({
      retiredAt: at('2025-02-15T00:00:00Z'),
      outages: [span('2025-02-14T00:00:00Z', '2025-02-20T00:00:00Z')],
    });
    // January is a full window. From February on the port has no full year of service.
    expect(uptimes(history)).toEqual([100, null, null]);
    expect(figures(history)[2]).toMatchObject({ outageMinutes: 1440 });
    expect(uptimes(port({ retiredAt: at('2023-12-01T00:00:00Z') }))).toEqual(
      Q1.map(() => NOT_IN_SERVICE),
    );
  });

  it('gives a running month its totals so far and a later month nothing', () => {
    const history = port({ outages: [span('2025-02-10T00:00:00Z', '2025-02-11T00:00:00Z')] });
    const now = at('2025-02-20T00:00:00Z');
    expect(uptimes(history, now)).toEqual([100, null, null]);
    expect(figures(history, now)[1]).toMatchObject({ outageMinutes: 1440 });
    expect(figures(history, now)[2]).toBeNull();
  });
});
