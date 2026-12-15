// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { BrowserRouter, useLocation } from 'react-router';
import { useTab } from '../use-tab';

function setup(
  initialUrl: string,
  defaultTab: string,
  paramName?: string,
  clearParams?: string[],
): { current: { tab: string; setTab: (t: string) => void; search: string } } {
  // The app's BrowserRouter: the hook reads the URL as the browser holds it.
  window.history.replaceState(null, '', initialUrl);
  const wrapper = ({ children }: { children: ReactNode }): ReactNode =>
    createElement(BrowserRouter, null, children);
  const { result } = renderHook(
    () => {
      const [tab, setTab] =
        paramName === undefined ? useTab(defaultTab) : useTab(defaultTab, paramName, clearParams);
      const location = useLocation();
      return { tab, setTab, search: location.search };
    },
    { wrapper },
  );
  return result;
}

describe('useTab', () => {
  it('returns the default tab when the param is absent', () => {
    const result = setup('/stations/1', 'details');
    expect(result.current.tab).toBe('details');
  });

  it('reads the tab from the URL', () => {
    const result = setup('/stations/1?tab=sessions', 'details');
    expect(result.current.tab).toBe('sessions');
  });

  it('writes a non-default tab to the URL', () => {
    const result = setup('/stations/1?q=x', 'details');
    act(() => {
      result.current.setTab('logs');
    });
    expect(result.current.tab).toBe('logs');
    const params = new URLSearchParams(result.current.search);
    expect(params.get('tab')).toBe('logs');
    expect(params.get('q')).toBe('x');
  });

  it('drops the list sort of the previous tab on a tab change, and keeps it on the same tab', () => {
    const result = setup('/sites/1?tab=stations&sort=name&order=desc', 'details');
    act(() => {
      result.current.setTab('stations');
    });
    expect(new URLSearchParams(result.current.search).get('sort')).toBe('name');
    act(() => {
      result.current.setTab('sessions');
    });
    const params = new URLSearchParams(result.current.search);
    expect(params.get('tab')).toBe('sessions');
    expect(params.has('sort')).toBe(false);
    expect(params.has('order')).toBe(false);
  });

  it('drops the sort of a sub-tab table on a sub-tab change and keeps the main tab', () => {
    const result = setup(
      '/fleets/1?tab=billing&sub=unbilled&sort=driverTotal&order=desc',
      'settings',
      'sub',
    );
    act(() => {
      result.current.setTab('invoices');
    });
    const params = new URLSearchParams(result.current.search);
    expect(params.get('tab')).toBe('billing');
    expect(params.get('sub')).toBe('invoices');
    expect(params.has('sort')).toBe(false);
    expect(params.has('order')).toBe(false);
  });

  it('drops the list search of the previous tab on a tab change, and keeps it on the same tab', () => {
    const result = setup('/logs?tab=api&search=charge', 'csms');
    act(() => {
      result.current.setTab('api');
    });
    expect(new URLSearchParams(result.current.search).get('search')).toBe('charge');
    act(() => {
      result.current.setTab('worker');
    });
    const params = new URLSearchParams(result.current.search);
    expect(params.get('tab')).toBe('worker');
    expect(params.has('search')).toBe(false);
  });

  it('removes the param when switching back to the default tab', () => {
    const result = setup('/stations/1?tab=logs', 'details');
    act(() => {
      result.current.setTab('details');
    });
    expect(result.current.tab).toBe('details');
    expect(result.current.search).toBe('');
  });

  it('keeps a param another hook wrote before the page rendered it', () => {
    const result = setup('/stations/1', 'details');
    act(() => {
      // Another writer of the URL (a filter) and a tab change in one render.
      window.history.replaceState(null, '', '/stations/1?status=abc');
      result.current.setTab('logs');
    });
    const params = new URLSearchParams(result.current.search);
    expect(params.get('tab')).toBe('logs');
    expect(params.get('status')).toBe('abc');
  });

  it('uses a custom param name and clears listed params on change', () => {
    const result = setup('/x?view=a&page=3&sort=name&keep=1', 'a', 'view', ['page', 'sort']);
    expect(result.current.tab).toBe('a');
    act(() => {
      result.current.setTab('b');
    });
    const params = new URLSearchParams(result.current.search);
    expect(params.get('view')).toBe('b');
    expect(params.get('page')).toBeNull();
    expect(params.get('sort')).toBeNull();
    expect(params.get('keep')).toBe('1');
    expect(params.get('tab')).toBeNull();
  });
});
