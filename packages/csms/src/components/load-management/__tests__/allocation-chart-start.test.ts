// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { chartStartMs } from '../allocation-chart-data';

const MIN = 60_000;
const start = 0;
const end = 24 * 60 * MIN;

describe('chartStartMs', () => {
  it('starts shortly before the first limit above 0, not at the range start', () => {
    const first = end - 15 * MIN;
    const series = [
      {
        data: [
          { x: 0, y: 0 },
          { x: first, y: 22 },
          { x: end, y: 22 },
        ],
      },
      {
        data: [
          { x: 0, y: 0 },
          { x: end, y: 0 },
        ],
      },
    ];
    // 15 minutes shown: the lead is the 5-minute floor.
    expect(chartStartMs(series, start, end)).toBe(first - 5 * MIN);
  });

  it('leads by a tenth of the span shown when that is more than 5 minutes', () => {
    const first = end - 10 * 60 * MIN;
    const series = [{ data: [{ x: first, y: 11 }] }];
    expect(chartStartMs(series, start, end)).toBe(first - 60 * MIN);
  });

  it('keeps the range start when no limit was above 0 or the first one opens the range', () => {
    expect(
      chartStartMs(
        [
          {
            data: [
              { x: 0, y: 0 },
              { x: end, y: 0 },
            ],
          },
        ],
        start,
        end,
      ),
    ).toBe(start);
    expect(chartStartMs([{ data: [{ x: 0, y: 5 }] }], start, end)).toBe(start);
    expect(chartStartMs([], start, end)).toBe(start);
  });

  it('never starts before the range', () => {
    const series = [{ data: [{ x: 2 * MIN, y: 5 }] }];
    expect(chartStartMs(series, start, end)).toBe(start);
  });
});
