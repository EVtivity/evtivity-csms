// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ select: vi.fn(), where: vi.fn(), warn: vi.fn() }));

vi.mock('../config.js', () => ({ db: { select: h.select } }));
vi.mock('../schema/settings.js', () => ({ settings: { key: 'key', value: 'value' } }));
vi.mock('drizzle-orm', () => ({
  eq: (col: unknown, value: unknown) => ({ col, value }),
}));
vi.mock('@evtivity/lib', () => ({ createLogger: () => ({ warn: h.warn }) }));

function settingRows(rows: unknown[]): void {
  h.where.mockImplementation(() => Promise.resolve(rows));
  h.select.mockReturnValue({ from: () => ({ where: h.where }) });
}

function failingRead(): void {
  h.where.mockImplementation(() => Promise.reject(new Error('connection lost')));
  h.select.mockReturnValue({ from: () => ({ where: h.where }) });
}

const MODULE = '../lib/sessions-at-once-setting.js';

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

describe('getSessionsAtOncePerCard', () => {
  it('names the setting key', async () => {
    const mod = await import(MODULE);
    expect(mod.SESSIONS_AT_ONCE_SETTING_KEY).toBe('rfid.sessionsAtOncePerCard');
  });

  it('is 1 when the row is missing', async () => {
    const mod = await import(MODULE);
    settingRows([]);
    expect(await mod.getSessionsAtOncePerCard()).toBe(1);
    expect(h.warn).not.toHaveBeenCalled();
  });

  it.each([[1], [3], [100]])('reads a stored %j', async (value) => {
    const mod = await import(MODULE);
    settingRows([{ value }]);
    expect(await mod.getSessionsAtOncePerCard()).toBe(value);
  });

  it.each([[0], [101], [1.5], ['2'], [null], [true], [{}], [-1]])(
    'reads the stored value %j as 1 and warns',
    async (value) => {
      const mod = await import(MODULE);
      settingRows([{ value }]);
      expect(await mod.getSessionsAtOncePerCard()).toBe(1);
      expect(h.warn).toHaveBeenCalledTimes(1);
    },
  );

  it('reads the database once within 60 seconds, and again after the cache is cleared or expires', async () => {
    vi.useFakeTimers();
    const mod = await import(MODULE);
    settingRows([{ value: 3 }]);
    expect(await mod.getSessionsAtOncePerCard()).toBe(3);
    settingRows([{ value: 5 }]);
    vi.advanceTimersByTime(59_000);
    expect(await mod.getSessionsAtOncePerCard()).toBe(3);
    expect(h.select).toHaveBeenCalledTimes(1);
    mod.clearSessionsAtOnceCache();
    expect(await mod.getSessionsAtOncePerCard()).toBe(5);
    settingRows([{ value: 7 }]);
    vi.advanceTimersByTime(60_001);
    expect(await mod.getSessionsAtOncePerCard()).toBe(7);
  });

  it('keeps the last value when a read fails', async () => {
    vi.useFakeTimers();
    const mod = await import(MODULE);
    settingRows([{ value: 4 }]);
    expect(await mod.getSessionsAtOncePerCard()).toBe(4);
    vi.advanceTimersByTime(60_001);
    failingRead();
    expect(await mod.getSessionsAtOncePerCard()).toBe(4);
    expect(h.warn).toHaveBeenCalledTimes(1);
  });

  it('is 1 when the first read fails', async () => {
    const mod = await import(MODULE);
    failingRead();
    expect(await mod.getSessionsAtOncePerCard()).toBe(1);
    expect(h.warn).toHaveBeenCalledTimes(1);
  });
});
