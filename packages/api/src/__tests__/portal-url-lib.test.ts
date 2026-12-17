// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ resolvePortalUrl: vi.fn() }));
vi.mock('@evtivity/database', () => db);
const cfg = vi.hoisted(() => ({
  config: { PORTAL_URL: 'https://env.example.com/', NODE_ENV: 'production' },
}));
vi.mock('../lib/config.js', () => cfg);

type PortalUrlModule = typeof import('../lib/portal-url.js');
let mod: PortalUrlModule;

beforeAll(async () => {
  mod = await vi.importActual<PortalUrlModule>('../lib/portal-url.js');
}, 30_000);

beforeEach(() => {
  db.resolvePortalUrl.mockReset();
});

describe('API portal URL resolver', () => {
  it('resolves through the database resolver with PORTAL_URL as the fallback', async () => {
    db.resolvePortalUrl.mockResolvedValue('https://portal.example.com');
    await expect(mod.portalUrl()).resolves.toBe('https://portal.example.com');
    expect(db.resolvePortalUrl).toHaveBeenCalledWith('https://env.example.com/', {
      httpsOnly: true,
    });
    cfg.config.NODE_ENV = 'development';
    await mod.portalUrl();
    expect(db.resolvePortalUrl).toHaveBeenLastCalledWith('https://env.example.com/', {
      httpsOnly: false,
    });
    cfg.config.NODE_ENV = 'production';
  });

  it('lists the setting and PORTAL_URL while they differ, one address when equal', async () => {
    db.resolvePortalUrl.mockResolvedValue('https://portal.example.com');
    await expect(mod.portalUrls()).resolves.toEqual([
      'https://portal.example.com',
      'https://env.example.com',
    ]);
    db.resolvePortalUrl.mockResolvedValue('https://env.example.com');
    await expect(mod.portalUrls()).resolves.toEqual(['https://env.example.com']);
  });

  it('keeps token links on PORTAL_URL while a Company Portal URL is set', async () => {
    db.resolvePortalUrl.mockResolvedValue('https://company-portal.example.com');
    await expect(mod.deploymentPortalUrl()).resolves.toBe('https://env.example.com');
    expect(db.resolvePortalUrl).not.toHaveBeenCalled();
  });

  it('builds a 3D Secure return from the portal address the page runs on', async () => {
    db.resolvePortalUrl.mockResolvedValue('https://portal.example.com/app');
    await expect(mod.portalBrowserBase('https://env.example.com')).resolves.toBe(
      'https://env.example.com',
    );
    await expect(mod.portalBrowserBase('https://portal.example.com')).resolves.toBe(
      'https://portal.example.com/app',
    );
    await expect(mod.portalBrowserBase('https://evil.example.com')).resolves.toBe(
      'https://portal.example.com/app',
    );
  });
});
