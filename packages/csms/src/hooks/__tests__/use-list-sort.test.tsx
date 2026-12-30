// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { BrowserRouter, useLocation } from 'react-router';

const language = vi.hoisted(() => ({ current: 'en' }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: language.current } }),
}));

import { useListSort, type SortTexts } from '../use-list-sort';

const KEYS = ['name', 'status', 'createdAt'] as const;
type Texts = SortTexts<(typeof KEYS)[number]>;

function setup(initialUrl: string, texts: Texts = { status: null }) {
  window.history.replaceState(null, '', initialUrl);
  const wrapper = ({ children }: { children: ReactNode }): ReactNode =>
    createElement(BrowserRouter, null, children);
  const { result } = renderHook(
    () => {
      const sort = useListSort(KEYS, texts);
      const location = useLocation();
      return { ...sort, search: location.search };
    },
    { wrapper },
  );
  return result;
}

describe('useListSort', () => {
  it('starts in the default order with no params', () => {
    const result = setup('/sites');
    expect(result.current.sort).toBeNull();
    expect(result.current.params).toEqual({});
  });

  it('cycles ascending, descending, then back to the default order, in the URL', () => {
    const result = setup('/sites?siteId=s1');
    act(() => {
      result.current.toggle('name');
    });
    expect(result.current.sort).toBe('name');
    expect(result.current.order).toBe('asc');
    expect(result.current.params).toEqual({ sort: 'name', order: 'asc' });
    expect(new URLSearchParams(result.current.search).get('siteId')).toBe('s1');

    act(() => {
      result.current.toggle('name');
    });
    expect(result.current.order).toBe('desc');
    expect(result.current.params).toEqual({ sort: 'name', order: 'desc' });

    act(() => {
      result.current.toggle('name');
    });
    expect(result.current.sort).toBeNull();
    const params = new URLSearchParams(result.current.search);
    expect(params.has('sort')).toBe(false);
    expect(params.has('order')).toBe(false);
    expect(params.get('siteId')).toBe('s1');
  });

  it('starts another column ascending', () => {
    const result = setup('/sites?sort=name&order=desc');
    act(() => {
      result.current.toggle('createdAt');
    });
    expect(result.current.params).toEqual({ sort: 'createdAt', order: 'asc' });
  });

  it('reads the sort from a shared link', () => {
    const result = setup('/sites?sort=createdAt&order=desc');
    expect(result.current.sort).toBe('createdAt');
    expect(result.current.order).toBe('desc');
  });

  it('ignores a sort key the table does not offer', () => {
    const result = setup('/sites?sort=password&order=desc');
    expect(result.current.sort).toBeNull();
    expect(result.current.params).toEqual({});
  });

  it('reads an unknown order as ascending', () => {
    const result = setup('/sites?sort=name&order=sideways');
    expect(result.current.params).toEqual({ sort: 'name', order: 'asc' });
  });

  it('sends the values of a worded column in the order of their texts, by the language', () => {
    const status = { a: 'Zeta', b: 'Öl', c: 'Post' };
    const orderIn = (code: string): string | undefined => {
      language.current = code;
      return setup('/sites?sort=status', { status }).current.params['valueOrder'];
    };
    expect(orderIn('de')).toBe('b,c,a');
    // Swedish puts Ö after Z.
    expect(orderIn('sv')).toBe('c,a,b');
    expect(setup('/sites?sort=createdAt', { status }).current.params).toEqual({
      sort: 'createdAt',
      order: 'asc',
    });
  });

  it('sends no order for a column shown as stored or with an order of its own', () => {
    expect(setup('/sites?sort=status', { status: null }).current.params).toEqual({
      sort: 'status',
      order: 'asc',
    });
  });
});
