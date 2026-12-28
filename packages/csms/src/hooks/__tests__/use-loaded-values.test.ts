// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  changedFields,
  mergeOntoStored,
  useSavedBaseline,
  holdsOlderValue,
  isEditedField,
  useLoadedValues,
} from '../use-loaded-values';

interface Values {
  minLength: number;
}

function setup(initial: Values, onReplace?: () => void) {
  return renderHook(({ loaded }: { loaded: Values }) => useLoadedValues(loaded, onReplace), {
    initialProps: { loaded: initial },
  });
}

describe('useLoadedValues', () => {
  it('replaces the values on a reload while the form is clean', () => {
    const onReplace = vi.fn();
    const { result, rerender } = setup({ minLength: 12 }, onReplace);
    rerender({ loaded: { minLength: 20 } });
    expect(result.current[0]).toEqual({ minLength: 20 });
    expect(onReplace).toHaveBeenCalledTimes(1);
  });

  it('keeps a dirty edit when the settings reload', () => {
    const onReplace = vi.fn();
    const { result, rerender } = setup({ minLength: 12 }, onReplace);
    act(() => {
      result.current[1]({ minLength: 16 });
    });
    rerender({ loaded: { minLength: 20 } });
    expect(result.current[0]).toEqual({ minLength: 16 });
    expect(onReplace).not.toHaveBeenCalled();
  });

  it('does nothing when the reload brings back its own saved values', () => {
    const onReplace = vi.fn();
    const { result, rerender } = setup({ minLength: 12 }, onReplace);
    act(() => {
      result.current[1]({ minLength: 16 });
    });
    const before = result.current[0];
    rerender({ loaded: { minLength: 16 } });
    expect(result.current[0]).toBe(before);
    expect(onReplace).not.toHaveBeenCalled();
  });

  it('ignores a rerender with equal loaded values', () => {
    const onReplace = vi.fn();
    const { result, rerender } = setup({ minLength: 12 }, onReplace);
    const before = result.current[0];
    rerender({ loaded: { minLength: 12 } });
    expect(result.current[0]).toBe(before);
    expect(onReplace).not.toHaveBeenCalled();
  });

  it('takes the stored form of its own save on the next reload', () => {
    const { result, rerender } = setup({ minLength: 12 });
    act(() => {
      result.current[1]({ minLength: 16 });
    });
    act(() => {
      result.current[2]({ minLength: 16 });
    });
    // The server stored another form of the saved value.
    rerender({ loaded: { minLength: 17 } });
    expect(result.current[0]).toEqual({ minLength: 17 });
    // Clean again: the next reload replaces it.
    rerender({ loaded: { minLength: 18 } });
    expect(result.current[0]).toEqual({ minLength: 18 });
  });

  it('keeps an edit made after its own save', () => {
    const { result, rerender } = setup({ minLength: 12 });
    act(() => {
      result.current[1]({ minLength: 16 });
      result.current[2]({ minLength: 16 });
    });
    act(() => {
      result.current[1]({ minLength: 30 });
    });
    rerender({ loaded: { minLength: 17 } });
    expect(result.current[0]).toEqual({ minLength: 30 });
  });

  it('keeps the loaded values as the base of a dirty form', () => {
    const { result, rerender } = setup({ minLength: 12 });
    act(() => {
      result.current[1]({ minLength: 16 });
    });
    rerender({ loaded: { minLength: 20 } });
    expect(result.current[3]).toEqual({ minLength: 12 });
  });

  it('moves the base with a reload that replaces the values or equals them', () => {
    const { result, rerender } = setup({ minLength: 12 });
    rerender({ loaded: { minLength: 20 } });
    expect(result.current[3]).toEqual({ minLength: 20 });
    act(() => {
      result.current[1]({ minLength: 30 });
    });
    rerender({ loaded: { minLength: 30 } });
    expect(result.current[3]).toEqual({ minLength: 30 });
  });
});

describe('isEditedField', () => {
  interface Form {
    host: string;
    password: string;
  }

  function form(initial: Form) {
    return renderHook(({ loaded }: { loaded: Form }) => useLoadedValues(loaded), {
      initialProps: { loaded: initial },
    });
  }

  it('is false for a secret the user did not edit, also after another user rotated it', () => {
    const { result, rerender } = form({ host: 'a', password: 'loaded' });
    act(() => {
      result.current[1]((v) => ({ ...v, host: 'b' }));
    });
    rerender({ loaded: { host: 'a', password: 'rotated' } });
    const [values, , , base] = result.current;
    // The untouched field follows the reload.
    expect(values.password).toBe('rotated');
    expect(isEditedField(values, base, 'password')).toBe(false);
    expect(isEditedField(values, base, 'host')).toBe(true);
  });

  it('is true for a secret the user edited, an emptied one included', () => {
    const { result } = form({ host: 'a', password: 'loaded' });
    act(() => {
      result.current[1]((v) => ({ ...v, password: 'typed' }));
    });
    expect(isEditedField(result.current[0], result.current[3], 'password')).toBe(true);
    act(() => {
      result.current[1]((v) => ({ ...v, password: '' }));
    });
    expect(isEditedField(result.current[0], result.current[3], 'password')).toBe(true);
  });
});

describe('useLoadedValues with several fields', () => {
  interface Site {
    name: string;
    enabled: boolean;
    siteIds: string[];
    timings: { retries: string; timeout: string };
  }
  const SITE: Site = {
    name: 'North',
    enabled: false,
    siteIds: ['a', 'b', 'c'],
    timings: { retries: '3', timeout: '30' },
  };

  function form(options: { whole?: boolean } = {}, onReplace?: () => void) {
    return renderHook(
      ({ loaded, id }: { loaded: Site; id: string }) =>
        useLoadedValues(loaded, onReplace, { recordId: id, ...options }),
      { initialProps: { loaded: SITE, id: 'one' } },
    );
  }
  type Form = ReturnType<typeof form>['result'];
  const edit = (result: Form, change: Partial<Site>): void => {
    act(() => {
      result.current[1]((v) => ({ ...v, ...change }));
    });
  };

  it('keeps the edited field and follows the reload in the others', () => {
    const { result, rerender } = form();
    edit(result, { name: 'mine' });
    rerender({ loaded: { ...SITE, enabled: true }, id: 'one' });
    expect(result.current[0]).toEqual({ ...SITE, name: 'mine', enabled: true });
    expect(result.current[3]).toEqual({ ...SITE, enabled: true });
  });

  it('follows the reload inside a group of fields', () => {
    const { result, rerender } = form();
    edit(result, { timings: { retries: '9', timeout: '30' } });
    rerender({ loaded: { ...SITE, timings: { retries: '3', timeout: '60' } }, id: 'one' });
    expect(result.current[0].timings).toEqual({ retries: '9', timeout: '60' });
  });

  it('applies the additions and removals of the user to the current list', () => {
    const { result, rerender } = form();
    edit(result, { siteIds: ['b', 'c', 'mine'] });
    rerender({ loaded: { ...SITE, siteIds: ['a', 'b', 'theirs'] }, id: 'one' });
    // The user removed a and added mine; another user removed c and added theirs.
    expect(result.current[0].siteIds).toEqual(['b', 'theirs', 'mine']);
    expect(result.current[3].siteIds).toEqual(['a', 'b', 'theirs']);
  });

  it('keeps a field both changed, with its older value as the base', () => {
    const { result, rerender } = form();
    edit(result, { name: 'mine' });
    rerender({ loaded: { ...SITE, name: 'theirs', enabled: true }, id: 'one' });
    expect(result.current[0].name).toBe('mine');
    expect(result.current[3]).toEqual({ ...SITE, enabled: true });
    expect(holdsOlderValue(result.current[3])).toBe(true);
  });

  it('starts again with another record, also when both hold the same values', () => {
    const onReplace = vi.fn();
    const { result, rerender } = form({}, onReplace);
    edit(result, { name: 'mine' });
    rerender({ loaded: { ...SITE }, id: 'two' });
    expect(result.current[0]).toEqual(SITE);
    expect(result.current[3]).toEqual(SITE);
    expect(onReplace).toHaveBeenCalledTimes(1);
  });

  it('never mixes two versions of a record saved as a whole', () => {
    const { result, rerender } = form({ whole: true });
    edit(result, { name: 'mine' });
    rerender({ loaded: { ...SITE, enabled: true }, id: 'one' });
    expect(result.current[0]).toEqual({ ...SITE, name: 'mine' });
    expect(result.current[3]).toEqual(SITE);
  });
});

describe('useSavedBaseline after another user puts the older value back', () => {
  it('compares with the reloaded value, not with the earlier save', () => {
    const { result, rerender } = renderHook(({ loaded }) => useSavedBaseline(loaded), {
      initialProps: { loaded: { account: '' } },
    });
    act(() => {
      result.current[1]({ account: 'acct_1' });
    });
    expect(result.current[0]).toEqual({ account: 'acct_1' });
    rerender({ loaded: { account: 'acct_1' } });
    expect(result.current[0]).toEqual({ account: 'acct_1' });
    rerender({ loaded: { account: '' } });
    expect(result.current[0]).toEqual({ account: '' });
  });
});

describe('what a save sends', () => {
  it('is the edited fields only', () => {
    const loaded = { name: 'A', price: '0.30', sites: ['s1'], note: 'n' };
    expect(changedFields({ ...loaded, name: 'B' }, loaded)).toEqual({ name: 'B' });
    expect(changedFields({ ...loaded, sites: ['s1', 's2'], note: '' }, loaded)).toEqual({
      sites: ['s1', 's2'],
      note: '',
    });
    expect(changedFields({ ...loaded }, loaded)).toEqual({});
  });

  it('is the edited fields on top of the stored record where the whole record is saved', () => {
    const base = { name: 'A', price: '0.30', sites: ['s1', 's2'] };
    const stored = { name: 'A', price: '0.45', sites: ['s2', 's3'] };
    const typed = { name: 'B', price: '0.30', sites: ['s1', 's2', 's4'] };
    expect(mergeOntoStored(typed, base, stored)).toEqual({
      name: 'B',
      price: '0.45',
      sites: ['s2', 's3', 's4'],
    });
  });
});
