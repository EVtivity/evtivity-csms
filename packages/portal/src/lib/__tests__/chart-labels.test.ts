// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { axisLabelRoom, timeLabelAnchor } from '../chart-labels';

describe('chart labels stay inside the chart', () => {
  it('makes room for the longest axis label', () => {
    expect(axisLabelRoom(['0', '1 kW'])).toBe(44);
    expect(axisLabelRoom(['0.00 kWh', '0.10 kWh'])).toBeGreaterThan(8 * 5.5);
  });

  it('turns the first and last time label into the chart', () => {
    expect([0, 1, 2].map((i) => timeLabelAnchor(i, 3))).toEqual(['start', 'middle', 'end']);
    expect(timeLabelAnchor(0, 1)).toBe('middle');
  });
});
