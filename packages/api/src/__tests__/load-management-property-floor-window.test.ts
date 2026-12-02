// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  endFloorWindow,
  judgeFloorWindow,
  type FloorWindowState,
} from './helpers/lm-property/floor-window.js';

// The R9 window the property test allows (owner decision 2026-12-01): a breach
// larger than the floors or longer than the next cycle fails; it needs no record.

function state(cyclesEnded: number): FloorWindowState {
  return {
    cyclesEnded,
    floorWindows: new Map(),
    floorWindowBreaches: 0,
  };
}

describe('R1 floor window judge', () => {
  it('allows a breach within the floors and counts it', () => {
    const s = state(2);
    expect(judgeFloorWindow(s, 'k', 1.38, 1.38, 1e-3)).toBeNull();
    expect(s.floorWindowBreaches).toBe(1);
  });

  it('fails a breach larger than the floors', () => {
    const s = state(2);
    expect(judgeFloorWindow(s, 'k', 1.4, 1.38, 1e-3)).toMatch(/more than/);
  });

  it('fails a breach with no floors at all', () => {
    const s = state(0);
    expect(judgeFloorWindow(s, 'k', 0.5, 0, 0.05)).toMatch(/more than/);
  });

  it('allows the breach until the cycle after the reading cycle ends, and no longer', () => {
    const s = state(2);
    expect(judgeFloorWindow(s, 'k', 1, 1.38, 1e-3)).toBeNull();
    // Cycle 2 (labels from 0) reads it and sends the cuts; cycle 3 must end it.
    s.cyclesEnded = 3;
    expect(judgeFloorWindow(s, 'k', 1, 1.38, 1e-3)).toBeNull();
    s.cyclesEnded = 4;
    expect(judgeFloorWindow(s, 'k', 1, 1.38, 1e-3)).toMatch(/past the end of cycle 3/);
  });

  // Review M-LM1 (seed 1 case 202): a breach that appears while a cycle runs, after its
  // read, is first read by the next cycle, so its window ends with the cycle after that.
  it('starts the window at the first cycle that reads the breach', () => {
    const s: FloorWindowState = { ...state(2), cyclesStarted: 3, breachesAtRead: null };
    // Cycle 2 runs and has read; cycle 3 reads the breach, cycle 4 must end it.
    expect(judgeFloorWindow(s, 'k', 1, 1.38, 1e-3)).toBeNull();
    s.cyclesEnded = 3;
    s.cyclesStarted = 4;
    expect(judgeFloorWindow(s, 'k', 1, 1.38, 1e-3)).toBeNull();
    s.cyclesEnded = 4;
    s.cyclesStarted = 5;
    expect(judgeFloorWindow(s, 'k', 1, 1.38, 1e-3)).toBeNull();
    s.cyclesEnded = 5;
    expect(judgeFloorWindow(s, 'k', 1, 1.38, 1e-3)).toMatch(/first read by cycle 3, .*cycle 4/);
  });

  it('counts the cycle that reads the breach at its read as the first reading cycle', () => {
    const s: FloorWindowState = { ...state(2), cyclesStarted: 3, breachesAtRead: new Set() };
    expect(judgeFloorWindow(s, 'k', 1, 1.38, 1e-3)).toBeNull();
    s.breachesAtRead = null;
    s.cyclesEnded = 4;
    expect(judgeFloorWindow(s, 'k', 1, 1.38, 1e-3)).toMatch(/first read by cycle 2/);
  });

  it('starts a new window once the node was seen within its limit', () => {
    const s = state(2);
    expect(judgeFloorWindow(s, 'k', 1, 1.38, 1e-3)).toBeNull();
    s.cyclesEnded = 4;
    endFloorWindow(s, 'k');
    expect(judgeFloorWindow(s, 'k', 1, 1.38, 1e-3)).toBeNull();
  });

  it('keeps separate windows per check', () => {
    const s = state(1);
    expect(judgeFloorWindow(s, 'a', 1, 1.38, 1e-3)).toBeNull();
    s.cyclesEnded = 3;
    expect(judgeFloorWindow(s, 'b', 1, 1.38, 1e-3)).toBeNull();
    expect(judgeFloorWindow(s, 'a', 1, 1.38, 1e-3)).not.toBeNull();
  });
});
