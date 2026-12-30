// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Which group of a batch comes next.

import { describe, expect, it } from 'vitest';
import { BATCH_RUN_RESULTS, nextGroup } from '../certificate-batch-step.js';
import type { BatchFacts, BatchRunFacts, BatchRunResult } from '../certificate-batch-step.js';

const group = (...results: BatchRunResult[]): BatchRunFacts[] =>
  results.map((result) => ({ result, offline: result === 'offline' ? 'before' : null }));
const offline = (since: BatchRunFacts['offline']): BatchRunFacts => ({
  result: 'offline',
  offline: since,
});
const facts = (over: Partial<BatchFacts> = {}): BatchFacts => ({
  currentGroup: 2,
  firstAlone: false,
  lastGroup: 5,
  group: group('done', 'done', 'done'),
  lostStationId: null,
  open: 30,
  ...over,
});

describe('nextGroup', () => {
  it('starts the next group when every charger of this one is back online', () => {
    expect(nextGroup(facts())).toEqual({ action: 'start', group: 3 });
  });

  it.each(['installing', 'not_started'] as const)('waits while one is %s', (result) => {
    expect(nextGroup(facts({ group: group('done', result, 'done') }))).toEqual({ action: 'wait' });
  });

  it('waits for the first charger that gets a new root, whatever it waits for (S11)', () => {
    for (const result of ['offline', 'waiting_for_car', 'installing'] as const) {
      const first = facts({ currentGroup: 1, firstAlone: true, group: group(result) });
      expect(nextGroup(first), result).toEqual({ action: 'wait' });
    }
    const back = facts({ currentGroup: 1, firstAlone: true, group: group('done') });
    expect(nextGroup(back)).toEqual({ action: 'start', group: 2 });
    // Refused: an operator looks before more get it.
    const refused = facts({ currentGroup: 1, firstAlone: true, group: group('failed') });
    expect(nextGroup(refused)).toEqual({ action: 'pause', group: 2 });
  });

  it.each(['offline', 'waiting_for_car'] as const)(
    'goes on without a charger that is %s: it runs alone later',
    (result) => {
      expect(nextGroup(facts({ group: group('done', result, 'done') }))).toEqual({
        action: 'start',
        group: 3,
      });
    },
  );

  it('stops for a charger that did not come back, whatever its group does (S8)', () => {
    for (const results of [group('done'), group('installing'), group('failed', 'failed')]) {
      expect(nextGroup(facts({ group: results, lostStationId: 'sta_1' }))).toEqual({
        action: 'stop',
        stationId: 'sta_1',
      });
    }
  });

  it('goes on past one an operator has seen', () => {
    expect(nextGroup(facts({ group: group('done', 'done', 'not_back') }))).toEqual({
      action: 'start',
      group: 3,
    });
  });

  it('waits for the first minutes of a disconnect: it says nothing yet', () => {
    const waiting = [...group('done', 'done'), offline('recent')];
    expect(nextGroup(facts({ group: waiting }))).toEqual({ action: 'wait' });
    expect(
      nextGroup(facts({ group: [...group('done', 'done'), offline('dropped')] })),
    ).toMatchObject({
      action: 'start',
    });
  });

  it('waits when many of a group dropped out: that is a server or a site', () => {
    const many = [offline('dropped'), offline('dropped'), ...group('done')];
    expect(nextGroup(facts({ group: many }))).toEqual({ action: 'wait' });
    // Chargers that were offline when the batch started run alone later, however many they are.
    const old = [offline('before'), offline('before'), offline('before')];
    expect(nextGroup(facts({ group: old }))).toMatchObject({ action: 'start' });
    // One charger alone is no sign of anything.
    expect(nextGroup(facts({ group: [offline('dropped')] }))).toMatchObject({ action: 'start' });
  });

  it('pauses before the next group when more than half of the finished ones failed', () => {
    const next = (...results: BatchRunResult[]) => nextGroup(facts({ group: group(...results) }));
    expect(next('failed', 'done', 'done', 'failed')).toMatchObject({ action: 'start' });
    expect(next('failed', 'failed', 'done')).toEqual({ action: 'pause', group: 3 });
    // Those that wait say nothing yet, and one that did not come back failed too.
    expect(next('failed', 'waiting_for_car', 'offline', 'offline')).toMatchObject({
      action: 'pause',
    });
    expect(next('not_back', 'failed', 'done')).toMatchObject({ action: 'pause' });
    expect(next('waiting_for_car', 'offline', 'cancelled')).toMatchObject({ action: 'start' });
    // Nothing is left to protect after the last one.
    const last = { currentGroup: 5, group: group('failed', 'failed') };
    expect(nextGroup(facts({ ...last, open: 0 }))).toEqual({ action: 'complete' });
  });

  it('is completed when the last group is through and nobody is open', () => {
    const last = facts({ currentGroup: 5 });
    expect(nextGroup({ ...last, open: 2 })).toEqual({ action: 'wait' });
    expect(nextGroup({ ...last, open: 0 })).toEqual({ action: 'complete' });
  });

  it('passes a group whose chargers are all gone from the CSMS', () => {
    expect(nextGroup(facts({ group: [] }))).toEqual({ action: 'start', group: 3 });
  });

  it('decides on every result', () => {
    for (const result of BATCH_RUN_RESULTS) {
      expect(nextGroup(facts({ group: group(result, 'done', 'done') })).action).toMatch(
        /^(start|wait)$/,
      );
    }
  });
});
