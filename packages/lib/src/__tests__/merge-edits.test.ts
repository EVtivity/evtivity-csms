// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import { mergeEdits } from '../merge-edits.js';

describe('mergeEdits', () => {
  it('takes the stored value of an untouched field and the edited one of a touched field', () => {
    interface Row {
      a: number;
      b: string;
      nested: { c: boolean; d: string | null };
    }
    const base: Row = { a: 1, b: 'x', nested: { c: true, d: null } };
    const stored: Row = { a: 2, b: 'y', nested: { c: true, d: 'theirs' } };
    expect(mergeEdits({ ...base, b: 'mine' }, base, stored)).toEqual({ ...stored, b: 'mine' });
    expect(mergeEdits({ ...base, nested: { c: false, d: null } }, base, stored)).toEqual({
      a: 2,
      b: 'y',
      nested: { c: false, d: 'theirs' },
    });
    expect(mergeEdits(base, base, stored)).toEqual(stored);
  });

  it('applies the additions and removals of a list to the stored list', () => {
    expect(mergeEdits(['a', 'new'], ['a', 'b'], ['a', 'b', 'theirs'])).toEqual([
      'a',
      'theirs',
      'new',
    ]);
    // What another person took away does not come back.
    expect(mergeEdits(['a', 'b', 'new'], ['a', 'b'], ['a'])).toEqual(['a', 'new']);
  });

  it('merges long lists without comparing every entry with every other', () => {
    const list = (name: string) => Array.from({ length: 60_000 }, (_, i) => `${name}${String(i)}`);
    // Counted, not timed: with a comparison per pair these lists need billions.
    const includes = vi.spyOn(Array.prototype, 'includes');
    const merged = mergeEdits(list('new'), list('base'), ['theirs']);
    const calls = includes.mock.calls.length;
    includes.mockRestore();
    expect(merged).toHaveLength(60_001);
    expect(calls).toBeLessThan(10);
  });

  it('keeps a removed name away and a name another person added', () => {
    const base: Record<string, string> = { en: 'One', de: 'Eins' };
    const merged = mergeEdits({ en: 'One' }, base, { ...base, es: 'Uno' });
    expect(JSON.parse(JSON.stringify(merged))).toEqual({ en: 'One', es: 'Uno' });
  });

  it('counts a name that was sent twice once, and keeps the change of another person', () => {
    expect(mergeEdits(['a', 'b', 'b'], ['a'], ['a', 'c'])).toEqual(['a', 'c', 'b']);
  });

  it('lets the edited value win when both changed the same field', () => {
    expect(mergeEdits('mine', 'old', 'theirs')).toBe('mine');
  });
});
