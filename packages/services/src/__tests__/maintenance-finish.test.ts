// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one decision what a window still has to finish at a station. The reads,
// commands and stored results run against the real database in API
// 288-maintenance-finish and real connections in OCPP 171-maintenance-finish.

import { describe, it, expect } from 'vitest';
import { finishAction, type FinishCandidate } from '../maintenance-finish.js';

const covered: FinishCandidate = {
  stationDbId: 'sta_1',
  eventId: 'mne_1',
  coveredBy: 'mne_1',
  phase: 'enter',
  offlinePhase: 'enter',
  inoperative: true,
  commandStatus: 'scheduled',
  attempts: 1,
  sessionEnded: false,
  disabled: false,
  available: false,
  commandAgeMin: 0,
  changeAgeMin: 0,
};
const released: FinishCandidate = {
  ...covered,
  coveredBy: null,
  phase: 'release',
  inoperative: false,
};

describe('finishAction: a station a running window covers', () => {
  it.each([
    ['held back by a session', {}, 'out'],
    ['was offline', { commandStatus: 'offline' }, 'out'],
    ['did not answer a moment ago', { commandStatus: 'failed', commandAgeMin: 1.9 }, null],
    ['did not answer 2 minutes ago', { commandStatus: 'failed', commandAgeMin: 2 }, 'out'],
    ['refused', { commandStatus: 'rejected', commandAgeMin: 999 }, null],
    [
      'accepted a moment ago, its reports may still come',
      { commandStatus: 'accepted', available: true, commandAgeMin: 1.9 },
      null,
    ],
    ['is out', { commandStatus: 'accepted', commandAgeMin: 999 }, null],
    [
      'accepted but keeps or gets back an available EVSE',
      { commandStatus: 'accepted', available: true, commandAgeMin: 2 },
      'out',
    ],
    ['has no command of this window yet', { eventId: 'mne_0' }, null],
    ['was just given back by it', { inoperative: false }, null],
    // A disabled station is out of service too: the window keeps its answer.
    ['is disabled', { disabled: true }, 'out'],
  ] as const)('that %s', (_name, change, action) => {
    expect(finishAction({ ...covered, ...change })).toBe(action);
  });

  it('does not wait once the session that held it back has ended, however often it was sent', () => {
    expect(finishAction({ ...covered, attempts: 5 })).toBeNull();
    expect(finishAction({ ...covered, attempts: 5, sessionEnded: true })).toBe('out');
    expect(finishAction({ ...released, attempts: 5, sessionEnded: true })).toBe('in');
  });

  it('waits longer after each try, at most 30 minutes, and never gives up', () => {
    const tries = (attempts: number, commandAgeMin: number) =>
      finishAction({ ...covered, attempts, commandAgeMin });
    expect([tries(2, 3.9), tries(2, 4), tries(4, 15), tries(4, 16)]).toEqual([
      null,
      'out',
      null,
      'out',
    ]);
    expect([tries(50, 29), tries(50, 30)]).toEqual([null, 'out']);
  });
});

describe('finishAction: a station no running window covers', () => {
  it.each([
    ['held back by a session', {}, 'in'],
    ['was offline', { commandStatus: 'offline' }, 'in'],
    ['did not answer', { commandStatus: 'failed', commandAgeMin: 2 }, 'in'],
    ['is back', { commandStatus: 'accepted', commandAgeMin: 999, available: true }, null],
    ['refused', { commandStatus: 'rejected', commandAgeMin: 999 }, null],
    ['is disabled', { disabled: true }, null],
    [
      'did not answer 10 repeats',
      { attempts: 11, commandStatus: 'failed', commandAgeMin: 99 },
      null,
    ],
  ] as const)('that %s', (_name, change, action) => {
    expect(finishAction({ ...released, ...change })).toBe(action);
  });

  it('has no age limit: a station that returns after weeks is given back', () => {
    const weeks = 60 * 24 * 40;
    const late = { commandAgeMin: weeks, changeAgeMin: weeks };
    expect(finishAction({ ...released, commandStatus: 'offline', ...late })).toBe('in');
    expect(finishAction({ ...covered, coveredBy: null, ...late })).toBe('in');
  });

  it('is released when its release was lost, not while it is still queued', () => {
    const lost = { ...covered, coveredBy: null, commandStatus: 'accepted' };
    expect(finishAction({ ...lost, commandAgeMin: 60, changeAgeMin: 9 })).toBeNull();
    expect(finishAction({ ...lost, commandAgeMin: 9, changeAgeMin: 60 })).toBeNull();
    expect(finishAction({ ...lost, commandAgeMin: 60, changeAgeMin: 10 })).toBe('in');
    expect(
      finishAction({ ...lost, commandAgeMin: 60, changeAgeMin: 60, disabled: true }),
    ).toBeNull();
  });
});
