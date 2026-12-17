// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mockSelect = vi.fn();
vi.mock('../config.js', () => ({ db: { select: mockSelect } }));
vi.mock('drizzle-orm', () => ({ eq: vi.fn(() => ({ type: 'eq' })) }));
vi.mock('../schema/settings.js', () => ({ settings: { key: 'key', value: 'value' } }));

function chainResolving(result: unknown): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  chain['from'] = vi.fn(() => chain);
  chain['where'] = vi.fn(() =>
    result instanceof Error ? Promise.reject(result) : Promise.resolve(result),
  );
  return chain;
}

beforeAll(async () => {
  await import('../lib/portal-url-setting.js');
}, 30_000);

async function resolveWith(stored: unknown[] | Error, fallback: string): Promise<string> {
  mockSelect.mockReturnValue(chainResolving(stored));
  const mod = await import('../lib/portal-url-setting.js');
  mod.clearCompanyPortalUrlCache();
  return mod.resolvePortalUrl(fallback);
}

describe('resolvePortalUrl', () => {
  beforeEach(() => {
    mockSelect.mockReset();
  });

  it('uses the Company Portal URL when it is set and valid', async () => {
    await expect(
      resolveWith([{ value: 'https://portal.example.com/' }], 'http://localhost:7101'),
    ).resolves.toBe('https://portal.example.com');
  });

  it('falls back to PORTAL_URL without a trailing slash when the setting is empty or missing', async () => {
    await expect(resolveWith([{ value: '' }], 'https://env.example.com/')).resolves.toBe(
      'https://env.example.com',
    );
    await expect(resolveWith([], 'https://env.example.com')).resolves.toBe(
      'https://env.example.com',
    );
  });

  it.each([
    ['https://portal.example.com/?next=x'],
    ['https://portal.example.com/#x'],
    ['ftp://portal.example.com'],
    ['portal.example.com'],
    [42],
  ])('falls back to PORTAL_URL for the invalid stored value %j', async (value) => {
    await expect(resolveWith([{ value }], 'https://env.example.com')).resolves.toBe(
      'https://env.example.com',
    );
  });

  it('falls back to PORTAL_URL for a stored http URL in production, a loopback host excepted', async () => {
    mockSelect.mockReturnValue(chainResolving([{ value: 'http://portal.example.com' }]));
    const mod = await import('../lib/portal-url-setting.js');
    mod.clearCompanyPortalUrlCache();
    await expect(
      mod.resolvePortalUrl('https://env.example.com', { httpsOnly: true }),
    ).resolves.toBe('https://env.example.com');
    await expect(mod.resolvePortalUrl('https://env.example.com')).resolves.toBe(
      'http://portal.example.com',
    );
    mockSelect.mockReturnValue(chainResolving([{ value: 'http://localhost:7101' }]));
    mod.clearCompanyPortalUrlCache();
    await expect(
      mod.resolvePortalUrl('https://env.example.com', { httpsOnly: true }),
    ).resolves.toBe('http://localhost:7101');
  });

  it('falls back to PORTAL_URL when the setting cannot be read', async () => {
    await expect(resolveWith(new Error('db down'), 'https://env.example.com')).resolves.toBe(
      'https://env.example.com',
    );
  });

  it('caches the setting for 60 seconds until the cache is cleared', async () => {
    const mod = await import('../lib/portal-url-setting.js');
    mod.clearCompanyPortalUrlCache();
    mockSelect.mockReturnValue(chainResolving([{ value: 'https://a.example.com' }]));
    await expect(mod.resolvePortalUrl('https://env.example.com')).resolves.toBe(
      'https://a.example.com',
    );
    mockSelect.mockReturnValue(chainResolving([{ value: 'https://b.example.com' }]));
    await expect(mod.resolvePortalUrl('https://env.example.com')).resolves.toBe(
      'https://a.example.com',
    );
    expect(mockSelect).toHaveBeenCalledTimes(1);
    mod.clearCompanyPortalUrlCache();
    await expect(mod.resolvePortalUrl('https://env.example.com')).resolves.toBe(
      'https://b.example.com',
    );
  });
});
