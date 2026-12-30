// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Whether a charger has a root: what it accepted once is no proof.

import { describe, expect, it } from 'vitest';
import { rootState } from '../root-state.js';
import type { RootFacts, RootState } from '../root-state.js';

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 25, 12, minute));
const facts = (over: Partial<RootFacts> = {}): RootFacts => ({
  changedAt: null,
  startedAt: null,
  rootsListedAt: null,
  listedAt: null,
  knownSince: null,
  connection: null,
  ...over,
});
/** Over TLS to a server certificate of this root, or of another one. */
const connected = (minute: number, thisRoot = true): RootFacts['connection'] => ({
  at: at(minute),
  thisRoot,
});

describe('rootState', () => {
  it.each<[string, Partial<RootFacts>, RootState]>([
    ['nobody asked', {}, 'not_known'],
    ['it only accepted the root', { changedAt: at(1) }, 'not_known'],
    ['it listed it', { rootsListedAt: at(2), listedAt: at(2) }, 'proven'],
    [
      'it listed it after the change, and may go on with the roots of before',
      { changedAt: at(1), rootsListedAt: at(2), listedAt: at(2) },
      'not_known',
    ],
    [
      'a Local Controller listed it after the change: it uses what it lists from then on',
      { readsAtOnce: true, changedAt: at(1), rootsListedAt: at(2), listedAt: at(2) },
      'proven',
    ],
    [
      'a Local Controller started after the list, and its store kept the root',
      { readsAtOnce: true, startedAt: at(3), rootsListedAt: at(2), listedAt: at(2) },
      'proven',
    ],
    [
      'a Local Controller listed it before the change',
      { readsAtOnce: true, changedAt: at(3), rootsListedAt: at(2), listedAt: at(2) },
      'not_known',
    ],
    [
      'a Local Controller lists its roots without it',
      { readsAtOnce: true, rootsListedAt: at(3), listedAt: at(2) },
      'gone',
    ],
    [
      'it started after the change and listed it then',
      { changedAt: at(1), startedAt: at(2), rootsListedAt: at(3), listedAt: at(3) },
      'proven',
    ],
    [
      'its roots changed after the list',
      { changedAt: at(3), rootsListedAt: at(2), listedAt: at(2) },
      'not_known',
    ],
    [
      'it started after the list',
      { startedAt: at(3), rootsListedAt: at(2), listedAt: at(2) },
      'not_known',
    ],
    ['it listed its roots without it', { rootsListedAt: at(2) }, 'gone'],
    ['it listed it once, and not any more', { rootsListedAt: at(5), listedAt: at(2) }, 'gone'],
    [
      'gone stays gone over a start',
      { rootsListedAt: at(5), listedAt: at(2), startedAt: at(6) },
      'gone',
    ],
    [
      'its roots changed after it was gone',
      { rootsListedAt: at(5), changedAt: at(6) },
      'not_known',
    ],
    [
      'the CSMS did not know the root at the time of the list',
      { rootsListedAt: at(5), knownSince: at(6) },
      'not_known',
    ],
    ['a root from the factory: it is connected by it', { connection: connected(1) }, 'proven'],
    [
      'the same, although it does not list it',
      { connection: connected(1), rootsListedAt: at(2) },
      'proven',
    ],
    ['it is connected by another root', { connection: connected(1, false) }, 'not_known'],
    [
      'it came back after the change, with the roots it had read before',
      { changedAt: at(1), connection: connected(2) },
      'not_known',
    ],
    [
      'it started and came back after the change',
      { changedAt: at(1), connection: connected(2), startedAt: at(3) },
      'proven',
    ],
    [
      'the connection is older than the change',
      { changedAt: at(4), connection: connected(2), startedAt: at(3) },
      'not_known',
    ],
    [
      'it lost the root of its open connection',
      { changedAt: at(4), connection: connected(2), rootsListedAt: at(5) },
      'gone',
    ],
    // The question went out at the moment the change did: which came first is not known.
    [
      'the list and the change at the same moment',
      { changedAt: at(2), rootsListedAt: at(2), listedAt: at(2) },
      'not_known',
    ],
  ])('%s', (_name, change, state) => {
    expect(rootState(facts(change))).toBe(state);
  });
});
