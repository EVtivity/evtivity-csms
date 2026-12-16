// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ where: vi.fn(), warn: vi.fn() }));

vi.mock('../config.js', () => ({
  db: { select: () => ({ from: () => ({ where: h.where }) }) },
}));
vi.mock('../schema/settings.js', () => ({ settings: { key: 'key', value: 'value' } }));
vi.mock('drizzle-orm', () => ({ eq: (col: unknown, value: unknown) => ({ col, value }) }));
vi.mock('@evtivity/lib', () => ({ createLogger: () => ({ warn: h.warn }) }));

const { clearLocalControllerSettingCache, isLocalControllerEnabled } =
  await import('../lib/local-controller-setting.js');

beforeEach(() => {
  clearLocalControllerSettingCache();
  h.where.mockReset();
  h.warn.mockReset();
});

describe('isLocalControllerEnabled', () => {
  it('reads a missing row as off (the default)', async () => {
    h.where.mockResolvedValue([]);
    expect(await isLocalControllerEnabled()).toBe(false);
  });

  it('is on only for a stored true', async () => {
    h.where.mockResolvedValue([{ value: 'true' }]);
    expect(await isLocalControllerEnabled()).toBe(false);
    clearLocalControllerSettingCache();
    h.where.mockResolvedValue([{ value: true }]);
    expect(await isLocalControllerEnabled()).toBe(true);
  });

  it('caches the value until cleared', async () => {
    h.where.mockResolvedValue([{ value: true }]);
    await isLocalControllerEnabled();
    h.where.mockResolvedValue([{ value: false }]);
    expect(await isLocalControllerEnabled()).toBe(true);
    clearLocalControllerSettingCache();
    expect(await isLocalControllerEnabled()).toBe(false);
  });

  it('reads off when the database fails and nothing is cached', async () => {
    h.where.mockRejectedValue(new Error('db down'));
    expect(await isLocalControllerEnabled()).toBe(false);
    expect(h.warn).toHaveBeenCalled();
  });
});
