// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mockSelect = vi.fn();
vi.mock('../config.js', () => ({ db: { select: mockSelect } }));
vi.mock('drizzle-orm', () => ({ like: vi.fn(() => ({ type: 'like' })) }));
vi.mock('../schema/settings.js', () => ({ settings: { key: 'key', value: 'value' } }));

function rows(result: unknown[] | Error) {
  const chain: Record<string, unknown> = {};
  chain['from'] = vi.fn(() => chain);
  chain['where'] = vi.fn(() =>
    result instanceof Error ? Promise.reject(result) : Promise.resolve(result),
  );
  return chain;
}

// Under load (a full run) the first import of the module graph can outlast
// the 5 s test timeout. Load it once here with a longer hook timeout; each
// test still imports a fresh copy after vi.resetModules, from the warm cache.
beforeAll(async () => {
  await import('../lib/mobile-app-settings.js');
}, 30_000);

describe('getMobileAppConfig', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockSelect.mockReset();
  });

  it('reads both lists and caches them', async () => {
    mockSelect.mockReturnValue(
      rows([
        { key: 'mobile.app.urlSchemes', value: ['evtivity'] },
        { key: 'mobile.app.androidPackageNames', value: ['com.evtivity.driver'] },
      ]),
    );
    const { getMobileAppConfig, clearMobileAppConfigCache } =
      await import('../lib/mobile-app-settings.js');
    const expected = { urlSchemes: ['evtivity'], androidPackageNames: ['com.evtivity.driver'] };
    expect(await getMobileAppConfig()).toEqual(expected);
    expect(await getMobileAppConfig()).toEqual(expected);
    expect(mockSelect).toHaveBeenCalledTimes(1);
    clearMobileAppConfigCache();
    await getMobileAppConfig();
    expect(mockSelect).toHaveBeenCalledTimes(2);
  });

  it('treats a missing or invalid stored value as no app', async () => {
    mockSelect.mockReturnValue(rows([{ key: 'mobile.app.urlSchemes', value: ['https'] }]));
    const { getMobileAppConfig } = await import('../lib/mobile-app-settings.js');
    expect(await getMobileAppConfig()).toEqual({ urlSchemes: [], androidPackageNames: [] });
  });

  it('fails closed when the read fails', async () => {
    mockSelect.mockReturnValue(rows(new Error('db down')));
    const { getMobileAppConfig } = await import('../lib/mobile-app-settings.js');
    expect(await getMobileAppConfig()).toEqual({ urlSchemes: [], androidPackageNames: [] });
  });
});

describe('getMobileAppLinkConfig', () => {
  const FP = Array.from({ length: 32 }, () => 'AB').join(':');

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mockSelect.mockReset();
  });

  it('reads the app ids and app links and caches them', async () => {
    mockSelect.mockReturnValue(
      rows([
        { key: 'mobile.app.iosAppIds', value: ['ABCDE12345.com.acme.charge'] },
        {
          key: 'mobile.app.androidAppLinks',
          value: [{ packageName: 'com.acme.charge', sha256CertFingerprints: [FP] }],
        },
      ]),
    );
    const { getMobileAppLinkConfig, clearMobileAppConfigCache } =
      await import('../lib/mobile-app-settings.js');
    const expected = {
      iosAppIds: ['ABCDE12345.com.acme.charge'],
      androidAppLinks: [{ packageName: 'com.acme.charge', sha256CertFingerprints: [FP] }],
    };
    expect(await getMobileAppLinkConfig()).toEqual(expected);
    expect(await getMobileAppLinkConfig()).toEqual(expected);
    expect(mockSelect).toHaveBeenCalledTimes(1);
    clearMobileAppConfigCache();
    await getMobileAppLinkConfig();
    expect(mockSelect).toHaveBeenCalledTimes(2);
  });

  it('treats an invalid stored value as no app', async () => {
    mockSelect.mockReturnValue(
      rows([
        { key: 'mobile.app.iosAppIds', value: ['com.acme.charge'] },
        { key: 'mobile.app.androidAppLinks', value: [{ packageName: 'com.acme.charge' }] },
      ]),
    );
    const { getMobileAppLinkConfig } = await import('../lib/mobile-app-settings.js');
    expect(await getMobileAppLinkConfig()).toEqual({ iosAppIds: [], androidAppLinks: [] });
  });

  it('answers the cached value, else no app, when the read fails', async () => {
    mockSelect.mockReturnValueOnce(
      rows([{ key: 'mobile.app.iosAppIds', value: ['ABCDE12345.com.acme.charge'] }]),
    );
    const mod = await import('../lib/mobile-app-settings.js');
    expect(await mod.getMobileAppLinkConfig()).toEqual({
      iosAppIds: ['ABCDE12345.com.acme.charge'],
      androidAppLinks: [],
    });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
    mockSelect.mockReturnValue(rows(new Error('db down')));
    expect((await mod.getMobileAppLinkConfig()).iosAppIds).toEqual(['ABCDE12345.com.acme.charge']);
    vi.restoreAllMocks();
    mod.clearMobileAppConfigCache();
    expect(await mod.getMobileAppLinkConfig()).toEqual({ iosAppIds: [], androidAppLinks: [] });
  });
});
