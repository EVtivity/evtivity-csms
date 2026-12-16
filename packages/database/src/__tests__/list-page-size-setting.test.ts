// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ select: vi.fn(), where: vi.fn(), warn: vi.fn() }));

vi.mock('../config.js', () => ({ db: { select: h.select } }));
vi.mock('../schema/settings.js', () => ({ settings: { key: 'key', value: 'value' } }));
vi.mock('drizzle-orm', () => ({
  inArray: (col: unknown, values: unknown) => ({ col, values }),
}));
vi.mock('@evtivity/lib', () => ({ createLogger: () => ({ warn: h.warn }) }));

function settingRows(rows: Array<{ key: string; value: unknown }>): void {
  h.where.mockImplementation(() => Promise.resolve(rows));
  h.select.mockReturnValue({ from: () => ({ where: h.where }) });
}

function failingRead(): void {
  h.where.mockImplementation(() => Promise.reject(new Error('connection lost')));
  h.select.mockReturnValue({ from: () => ({ where: h.where }) });
}

const MODULE = '../lib/list-page-size-setting.js';
const DEFAULTS = { desktop: 10, tablet: 10, mobile: 10 };

beforeAll(async () => {
  await import(MODULE);
}, 30_000);

beforeEach(() => {
  vi.resetModules();
  h.select.mockReset();
  h.where.mockReset();
  h.warn.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('getListPageSizes', () => {
  it('is 10 for every device class when the rows are missing', async () => {
    const mod = await import(MODULE);
    settingRows([]);
    expect(await mod.getListPageSizes()).toEqual(DEFAULTS);
    expect(h.warn).not.toHaveBeenCalled();
  });

  it('reads each stored size', async () => {
    const mod = await import(MODULE);
    settingRows([
      { key: 'system.listPageSize.desktop', value: 50 },
      { key: 'system.listPageSize.tablet', value: 25 },
      { key: 'system.listPageSize.mobile', value: 5 },
    ]);
    expect(await mod.getListPageSizes()).toEqual({ desktop: 50, tablet: 25, mobile: 5 });
  });

  it.each([[4], [101], [12.5], ['20'], [null]])(
    'reads a stored %j as 10 and warns',
    async (value) => {
      const mod = await import(MODULE);
      settingRows([
        { key: 'system.listPageSize.desktop', value },
        { key: 'system.listPageSize.mobile', value: 20 },
      ]);
      expect(await mod.getListPageSizes()).toEqual({ desktop: 10, tablet: 10, mobile: 20 });
      expect(h.warn).toHaveBeenCalledTimes(1);
    },
  );

  it('reads the database once within 60 seconds, and again after the cache is cleared or expires', async () => {
    vi.useFakeTimers();
    const mod = await import(MODULE);
    settingRows([{ key: 'system.listPageSize.desktop', value: 20 }]);
    expect((await mod.getListPageSizes()).desktop).toBe(20);
    settingRows([{ key: 'system.listPageSize.desktop', value: 30 }]);
    vi.advanceTimersByTime(59_000);
    expect((await mod.getListPageSizes()).desktop).toBe(20);
    expect(h.select).toHaveBeenCalledTimes(1);
    mod.clearListPageSizeCache();
    expect((await mod.getListPageSizes()).desktop).toBe(30);
    settingRows([{ key: 'system.listPageSize.desktop', value: 40 }]);
    vi.advanceTimersByTime(60_001);
    expect((await mod.getListPageSizes()).desktop).toBe(40);
  });

  it('keeps the last sizes when a read fails', async () => {
    vi.useFakeTimers();
    const mod = await import(MODULE);
    settingRows([{ key: 'system.listPageSize.tablet', value: 15 }]);
    expect((await mod.getListPageSizes()).tablet).toBe(15);
    vi.advanceTimersByTime(60_001);
    failingRead();
    expect((await mod.getListPageSizes()).tablet).toBe(15);
    expect(h.warn).toHaveBeenCalledTimes(1);
  });

  it('is the defaults when the first read fails', async () => {
    const mod = await import(MODULE);
    failingRead();
    expect(await mod.getListPageSizes()).toEqual(DEFAULTS);
    expect(h.warn).toHaveBeenCalledTimes(1);
  });
});
