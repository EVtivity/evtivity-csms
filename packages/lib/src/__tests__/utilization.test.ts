// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import { roundedUtilization, utilizationPercent } from '../utilization.js';

it('keeps the small use of a large site visible', () => {
  expect(roundedUtilization(960, 185 * 24 * 90)).toBe(0.24);
  expect(utilizationPercent(1, 1_000_000)).toBeGreaterThan(0);
});

it('stays between 0 and 100', () => {
  expect(roundedUtilization(5, 0)).toBe(0);
  expect(roundedUtilization(30, 24)).toBe(100);
});
