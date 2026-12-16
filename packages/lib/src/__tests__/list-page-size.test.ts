// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  LIST_PAGE_SIZE_SETTING_KEYS,
  isListPageSize,
  isListPageSizeSettingKey,
  listPageSizeDevice,
  pageKeepingFirstRow,
  resolveListPageSizes,
} from '../list-page-size.js';

describe('list page size', () => {
  it('names one key per device class', () => {
    expect(LIST_PAGE_SIZE_SETTING_KEYS).toEqual({
      desktop: 'system.listPageSize.desktop',
      tablet: 'system.listPageSize.tablet',
      mobile: 'system.listPageSize.mobile',
    });
    expect(isListPageSizeSettingKey('system.listPageSize.tablet')).toBe(true);
    expect(isListPageSizeSettingKey('system.listPageSize')).toBe(false);
  });

  it.each([[5], [10], [100]])('accepts %j', (value) => {
    expect(isListPageSize(value)).toBe(true);
  });

  it.each([[4], [101], [10.5], ['10'], [null], [undefined], [Number.NaN], [true]])(
    'refuses %j',
    (value) => {
      expect(isListPageSize(value)).toBe(false);
    },
  );

  it('resolves missing or invalid values to 10', () => {
    expect(resolveListPageSizes(undefined)).toEqual({ desktop: 10, tablet: 10, mobile: 10 });
    expect(resolveListPageSizes({ desktop: 25, tablet: 3, mobile: '20' })).toEqual({
      desktop: 25,
      tablet: 10,
      mobile: 10,
    });
  });

  it('picks the device class at 768 and 1280 px', () => {
    expect(listPageSizeDevice(767)).toBe('mobile');
    expect(listPageSizeDevice(768)).toBe('tablet');
    expect(listPageSizeDevice(1279)).toBe('tablet');
    expect(listPageSizeDevice(1280)).toBe('desktop');
  });

  it('keeps the first row of the page on screen after a size change', () => {
    // Page 3 of 10 rows starts at row 21: with 25 rows that row is on page 1.
    expect(pageKeepingFirstRow(3, 10, 25)).toBe(1);
    // Page 2 of 25 rows starts at row 26: with 10 rows that is page 3.
    expect(pageKeepingFirstRow(2, 25, 10)).toBe(3);
    expect(pageKeepingFirstRow(4, 10, 10)).toBe(4);
    expect(pageKeepingFirstRow(1, 10, 50)).toBe(1);
  });
});
