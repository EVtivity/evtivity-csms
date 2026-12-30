// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BrowserRouter } from 'react-router';
import { URL_IDS, URL_YES_NO, urlFilterValue, useUrlFilters } from '../use-url-filters';

const FILTERS = {
  status: ['active', 'inactive'],
  online: URL_YES_NO,
  siteId: URL_IDS.site,
  location: 'any',
} as const;

function setup(url: string) {
  window.history.replaceState(null, '', url);
  return renderHook(() => useUrlFilters(FILTERS), { wrapper: BrowserRouter }).result;
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('urlFilterValue', () => {
  it('takes the choices, the ids of the right kind and any text where any is allowed', () => {
    expect(urlFilterValue('active', FILTERS.status)).toBe('active');
    expect(urlFilterValue('broken', FILTERS.status)).toBe('');
    expect(urlFilterValue('sit_abcdefghijk1', URL_IDS.site)).toBe('sit_abcdefghijk1');
    for (const id of ['sit_1', 'sta_abcdefghijk1', 'x', 'sit_abcdefghijk1x']) {
      expect(urlFilterValue(id, URL_IDS.site)).toBe('');
    }
    expect(urlFilterValue('Berlin|', 'any')).toBe('Berlin|');
    expect(urlFilterValue(null, 'any')).toBe('');
  });
});

describe('useUrlFilters', () => {
  it('leaves a value the API would refuse out of the request', () => {
    const result = setup('/x?status=broken&online=true&siteId=nope&location=Berlin');
    expect(result.current.values).toEqual({
      status: '',
      online: 'true',
      siteId: '',
      location: 'Berlin',
    });
    expect(result.current.params).toEqual({ online: 'true', location: 'Berlin' });
  });

  it('replaces such a value and clears every filter, keeping the other parameters', () => {
    const result = setup('/x?status=broken&search=a');
    act(() => {
      result.current.set({ status: 'inactive' });
    });
    expect(window.location.search).toBe('?status=inactive&search=a');
    act(() => {
      result.current.clear();
    });
    expect(window.location.search).toBe('?search=a');
  });
});
