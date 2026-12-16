// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  localListSnapshot,
  planLocalListUpdate,
  reportedListVersion,
  type LocalListItem,
} from '../lib/local-list-update.js';

const a: LocalListItem = {
  idToken: 'AAA',
  tokenType: 'ISO14443',
  authStatus: 'Accepted',
  cacheExpiryDateTime: null,
};
const b: LocalListItem = {
  idToken: 'BBB',
  tokenType: 'ISO14443',
  authStatus: 'Accepted',
  cacheExpiryDateTime: '2027-01-01T00:00:00.000Z',
};
const c: LocalListItem = {
  idToken: 'CCC',
  tokenType: 'ISO14443',
  authStatus: 'Accepted',
  cacheExpiryDateTime: null,
};

describe('planLocalListUpdate', () => {
  it('sends a Differential with additions, changes and removals when the station holds the synced version', () => {
    const synced = { version: 4, list: localListSnapshot([a, b]) };
    const update = planLocalListUpdate([{ ...a, authStatus: 'Blocked' }, c], synced, 4);
    expect(update.updateType).toBe('Differential');
    expect(update.localAuthorizationList).toEqual([
      { idToken: { idToken: 'AAA', type: 'ISO14443' }, idTokenInfo: { status: 'Blocked' } },
      { idToken: { idToken: 'CCC', type: 'ISO14443' }, idTokenInfo: { status: 'Accepted' } },
      { idToken: { idToken: 'BBB', type: 'ISO14443' } },
    ]);
  });

  it('sends an empty Differential when nothing changed', () => {
    const synced = { version: 2, list: localListSnapshot([a, b]) };
    const update = planLocalListUpdate([a, b], synced, 2);
    expect(update).toEqual({ updateType: 'Differential', localAuthorizationList: [] });
  });

  it('counts a changed expiry as a change', () => {
    const synced = { version: 2, list: localListSnapshot([b]) };
    const update = planLocalListUpdate([{ ...b, cacheExpiryDateTime: null }], synced, 2);
    expect(update.localAuthorizationList).toEqual([
      { idToken: { idToken: 'BBB', type: 'ISO14443' }, idTokenInfo: { status: 'Accepted' } },
    ]);
  });

  it.each([
    ['no stored list', null, 3],
    ['a version changed elsewhere', { version: 3, list: localListSnapshot([a]) }, 5],
    ['no station answer', { version: 3, list: localListSnapshot([a]) }, null],
    ['a station without a list (0)', { version: 3, list: localListSnapshot([a]) }, 0],
    ['a 1.6 station without the feature (-1)', { version: 3, list: localListSnapshot([a]) }, -1],
    ['a stored version 0', { version: 0, list: [] }, 0],
    ['a stored list that is not a list', { version: 3, list: { broken: true } }, 3],
    [
      'a stored entry without a status',
      { version: 3, list: [{ idToken: 'X', tokenType: 'Y' }] },
      3,
    ],
  ])('sends Full with %s', (_name, synced, stationVersion) => {
    const update = planLocalListUpdate([a, b], synced, stationVersion);
    expect(update.updateType).toBe('Full');
    expect(update.localAuthorizationList).toHaveLength(2);
    expect(update.localAuthorizationList[1]).toEqual({
      idToken: { idToken: 'BBB', type: 'ISO14443' },
      idTokenInfo: { status: 'Accepted', cacheExpiryDateTime: '2027-01-01T00:00:00.000Z' },
    });
  });

  it('keeps tokens of the same value but another type apart', () => {
    const synced = { version: 1, list: localListSnapshot([a]) };
    const update = planLocalListUpdate([{ ...a, tokenType: 'Central' }], synced, 1);
    expect(update.localAuthorizationList).toEqual([
      { idToken: { idToken: 'AAA', type: 'Central' }, idTokenInfo: { status: 'Accepted' } },
      { idToken: { idToken: 'AAA', type: 'ISO14443' } },
    ]);
  });
});

describe('localListSnapshot', () => {
  it('keeps only the list fields', () => {
    expect(localListSnapshot([{ ...a, entryId: 7 } as LocalListItem])).toEqual([a]);
  });
});

describe('reportedListVersion', () => {
  it('reads the 2.x and 1.6 answers', () => {
    expect(reportedListVersion({ versionNumber: 5 })).toBe(5);
    expect(reportedListVersion({ listVersion: -1 })).toBe(-1);
    expect(reportedListVersion({ versionNumber: '5' })).toBeNull();
    expect(reportedListVersion(undefined)).toBeNull();
  });
});
