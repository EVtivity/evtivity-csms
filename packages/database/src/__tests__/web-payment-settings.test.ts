// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ select: vi.fn(), where: vi.fn(), warn: vi.fn() }));

vi.mock('../config.js', () => ({ db: { select: h.select } }));
vi.mock('../schema/settings.js', () => ({ settings: { key: 'key', value: 'value' } }));
vi.mock('drizzle-orm', () => ({
  inArray: (col: unknown, values: unknown) => ({ col, values }),
}));
vi.mock('@evtivity/lib', () => ({ createLogger: () => ({ warn: h.warn }) }));

import {
  clearWebPaymentSettingsCache,
  getWebPaymentSettings,
} from '../lib/web-payment-settings.js';

function settingRows(rows: Array<{ key: string; value: unknown }>): void {
  h.where.mockImplementation(() => Promise.resolve(rows));
  h.select.mockReturnValue({ from: () => ({ where: h.where }) });
}

function failingRead(): void {
  h.where.mockImplementation(() => Promise.reject(new Error('connection lost')));
  h.select.mockReturnValue({ from: () => ({ where: h.where }) });
}

beforeEach(() => {
  clearWebPaymentSettingsCache();
  h.select.mockReset();
  h.where.mockReset();
  h.warn.mockReset();
});

describe('getWebPaymentSettings', () => {
  it('reads the stored values', async () => {
    settingRows([
      { key: 'webPayments.holdEvse.enabled', value: true },
      { key: 'webPayments.holdEvse.seconds', value: 120 },
      { key: 'webPayments.qr.codeQuality', value: 'Low' },
    ]);
    expect(await getWebPaymentSettings()).toEqual({
      holdEnabled: true,
      holdSeconds: 120,
      qrValiditySeconds: 60,
      qrLength: 8,
      qrCodeQuality: 'Low',
    });
  });

  it('caches the values until the cache is cleared', async () => {
    settingRows([{ key: 'webPayments.holdEvse.enabled', value: true }]);
    await getWebPaymentSettings();
    await getWebPaymentSettings();
    expect(h.select).toHaveBeenCalledTimes(1);
    clearWebPaymentSettingsCache();
    await getWebPaymentSettings();
    expect(h.select).toHaveBeenCalledTimes(2);
  });

  it('reads as hold off when the read fails, also after a cached hold expired', async () => {
    vi.useFakeTimers();
    settingRows([{ key: 'webPayments.holdEvse.enabled', value: true }]);
    expect((await getWebPaymentSettings()).holdEnabled).toBe(true);
    vi.advanceTimersByTime(61_000);
    failingRead();
    expect((await getWebPaymentSettings()).holdEnabled).toBe(false);
    expect(h.warn).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
