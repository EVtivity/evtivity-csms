// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The window of R9 (owner decision 2026-12-01): a circuit, panel, transformer
// or unit box may be over its limit only while a limit, pause or stop is on its
// way, for at most until the end of the next cycle, only by the 6 A of cars
// that keep drawing under an accepted pause until R4 ends their session, with
// no record required. Anything else over a limit is a bug.

import { breachWindowOpen } from '@evtivity/load-rules/load-management-rules';

/** What the window judge reads and writes on the harness. */
export interface FloorWindowState {
  /** Cycles run to their end so far. */
  cyclesEnded?: number;
  /** Cycles started so far: one more than `cyclesEnded` while a cycle runs. */
  cyclesStarted?: number;
  /** Set only while a cycle reads (its read check): that cycle reads the breach. */
  breachesAtRead?: Set<string> | null;
  /**
   * Per check (node and phase): the cycles ended when the first cycle that
   * reads its breach starts (that cycle's label, counted from 0).
   */
  floorWindows: Map<string, number>;
  /** Checks that found a node over its limit within a window. */
  floorWindowBreaches: number;
}

/**
 * The label of the first cycle that reads a breach seen now: the next cycle,
 * or the running one when this check is its read. A breach that appears while
 * a cycle runs, after its read, is first read by the cycle after it (M-LM1).
 */
function firstReadingCycle(s: FloorWindowState): number {
  const ended = s.cyclesEnded ?? 0;
  const started = s.cyclesStarted ?? ended;
  if (started > ended && s.breachesAtRead == null) return started;
  return ended;
}

/**
 * Judges a node over its limit by `overKw` (or A) where the floors that may
 * stand above it are `floorsKw`. Null when the window allows it; else why not.
 * A breach first read by cycle r may stay over until cycle r + 1 ends, so a
 * check once r + 2 cycles ended fails.
 */
export function judgeFloorWindow(
  s: FloorWindowState,
  key: string,
  overKw: number,
  floorsKw: number,
  tolerance: number,
): string | null {
  if (overKw > floorsKw + tolerance) {
    return `over by ${overKw.toFixed(3)}, more than the ${floorsKw.toFixed(3)} of floors`;
  }
  const ended = s.cyclesEnded ?? 0;
  let read = s.floorWindows.get(key);
  if (read == null) {
    read = firstReadingCycle(s);
    s.floorWindows.set(key, read);
  }
  s.floorWindowBreaches += 1;
  if (!breachWindowOpen(read, ended)) {
    // Cycle labels count from 0, as the property test names them.
    return `first read by cycle ${String(read)}, over past the end of cycle ${String(read + 1)}`;
  }
  return null;
}

/** A check found its node within its limit: any window on it has ended. */
export function endFloorWindow(s: FloorWindowState, key: string): void {
  s.floorWindows.delete(key);
}
