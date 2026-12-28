// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { state } = vi.hoisted(() => ({
  state: { rows: [] as { key: string; value: unknown }[], locks: 0, onLock: () => {} },
}));

vi.mock('@evtivity/database', () => {
  const select = () => ({
    from: () => ({ where: () => Promise.resolve(state.rows.map((row) => ({ ...row }))) }),
  });
  const tx = {
    select,
    execute: () => {
      state.locks++;
      // What another save commits before this one gets the lock.
      state.onLock();
      return Promise.resolve([]);
    },
    insert: () => ({
      values: ({ key, value }: { key: string; value: unknown }) => ({
        onConflictDoUpdate: () => {
          state.rows = [...state.rows.filter((row) => row.key !== key), { key, value }];
          return Promise.resolve();
        },
      }),
    }),
  };
  return {
    settings: { key: 'key', value: 'value' },
    db: { select, transaction: (work: (t: typeof tx) => Promise<unknown>) => work(tx) },
  };
});

import { saveCheckedSettings } from '../lib/checked-settings.js';

describe('saveCheckedSettings', () => {
  beforeEach(() => {
    state.rows = [{ key: 'sso.enabled', value: false }];
    state.locks = 0;
    state.onLock = () => {};
  });

  it('writes what the check returned and gives the values before', async () => {
    const saved = await saveCheckedSettings('sso.', () =>
      Promise.resolve({ written: [{ key: 'sso.enabled', value: true }], note: 'x' }),
    );
    expect(saved?.note).toBe('x');
    expect(saved?.before).toEqual(new Map([['sso.enabled', false]]));
    expect(state.rows).toEqual([{ key: 'sso.enabled', value: true }]);
  });

  it('checks again when another save changed the group in between', async () => {
    state.onLock = () => {
      state.rows = [...state.rows, { key: 'sso.entryPoint', value: 'https://idp.example' }];
      state.onLock = () => {};
    };
    const seen: unknown[] = [];
    await saveCheckedSettings('sso.', (stored) => {
      seen.push(stored.get('sso.entryPoint'));
      return Promise.resolve({ written: [{ key: 'sso.enabled', value: true }] });
    });
    expect(seen).toEqual([undefined, 'https://idp.example']);
    expect(state.locks).toBe(2);
    expect(state.rows).toHaveLength(2);
  });

  it('writes nothing when the second look refuses', async () => {
    state.onLock = () => {
      state.rows = [{ key: 'sso.enabled', value: 'other' }];
      state.onLock = () => {};
    };
    const saved = await saveCheckedSettings('sso.', (stored) =>
      Promise.resolve(
        stored.get('sso.enabled') === 'other'
          ? null
          : { written: [{ key: 'sso.enabled', value: true }] },
      ),
    );
    expect(saved).toBeNull();
    expect(state.rows).toEqual([{ key: 'sso.enabled', value: 'other' }]);
  });

  it('gives up when the group changes on every try', async () => {
    let n = 0;
    state.onLock = () => {
      state.rows = [{ key: 'sso.enabled', value: n++ }];
    };
    await expect(
      saveCheckedSettings('sso.', () =>
        Promise.resolve({ written: [{ key: 'sso.enabled', value: true }] }),
      ),
    ).rejects.toThrow('changed during every try');
  });
});
