// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one decision of a certificate batch: which group may start. Pure: certificate-batch.ts reads
// the facts and stores what comes out.

/** Where a charger of a batch stands, the ones to look at first (`batchRunResultSql`). */
export const BATCH_RUN_RESULTS = [
  /** Not Back Online, or told to switch and gone for as long. */
  'not_back',
  'failed',
  'installing',
  'waiting_for_car',
  /** Its group has started, and it is not connected. */
  'offline',
  'not_started',
  'done',
  'cancelled',
] as const;
export type BatchRunResult = (typeof BATCH_RUN_RESULTS)[number];

/** A charger of the current group. */
export interface BatchRunFacts {
  result: BatchRunResult;
  /**
   * Of an offline one: `recent` for the first minutes, `dropped` when it was connected at the start
   * of the batch, `before` when it was offline already.
   */
  offline: 'recent' | 'dropped' | 'before' | null;
}

/** Waits that hold no group back, except the one of the first charger with a new root. */
const WAITS_LONG: BatchRunResult[] = ['waiting_for_car', 'offline'];

export interface BatchFacts {
  currentGroup: number;
  lastGroup: number;
  /** The first charger that gets a new root: nobody follows before it is back (S11). */
  firstAlone: boolean;
  /** The current group. */
  group: BatchRunFacts[];
  /** A charger of any group that did not come back, and that no operator has excused. */
  lostStationId: string | null;
  /** Open runs of the whole batch. */
  open: number;
}

export type BatchDecision =
  | { action: 'wait' }
  | { action: 'start'; group: number }
  /** Most of a group failed, so the rest probably will: an operator looks before `group` starts. */
  | { action: 'pause'; group: number }
  | { action: 'stop'; stationId: string }
  | { action: 'complete' };

/**
 * What a running batch does next, one step a look. It decides only who is prepared next; who may
 * change, and so be out of service, is up to the gate (certificate-gate.ts).
 */
export function nextGroup(facts: BatchFacts): BatchDecision {
  const { currentGroup, lastGroup, firstAlone, group, lostStationId, open } = facts;
  if (lostStationId != null) return { action: 'stop', stationId: lostStationId };
  if (firstAlone && group.some(({ result }) => WAITS_LONG.includes(result))) {
    return { action: 'wait' };
  }
  // A charger with a car, and one that stays offline, run alone later: one of them never holds a
  // thousand others.
  const holds = ({ result, offline }: BatchRunFacts): boolean =>
    result === 'installing' || result === 'not_started' || offline === 'recent';
  if (group.some(holds)) return { action: 'wait' };
  // Many at once is a server or a site, not the chargers: passing group after group would only
  // collect them.
  const dropped = group.filter(({ offline }) => offline === 'dropped').length;
  if (dropped > 1 && dropped * 2 > group.length) return { action: 'wait' };
  if (currentGroup >= lastGroup) return open === 0 ? { action: 'complete' } : { action: 'wait' };
  const count = (...results: BatchRunResult[]): number =>
    group.filter(({ result }) => results.includes(result)).length;
  // Against those that have finished: the others say nothing yet.
  const failed = count('failed', 'not_back');
  const finished = failed + count('done');
  return { action: failed * 2 > finished ? 'pause' : 'start', group: currentGroup + 1 };
}
