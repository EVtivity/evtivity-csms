// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { MobileAppLinkConfig } from '@evtivity/lib';

const mockGetLinks = vi.fn<() => Promise<MobileAppLinkConfig>>();
vi.mock('@evtivity/database', () => ({ getMobileAppLinkConfig: () => mockGetLinks() }));

const { wellKnownRoutes } = await import('../routes/well-known.js');

const FP = Array.from({ length: 32 }, () => 'AB').join(':');
const CONFIGURED: MobileAppLinkConfig = {
  iosAppIds: ['ABCDE12345.com.acme.charge', 'ABCDE12345.com.acme.fleet'],
  androidAppLinks: [{ packageName: 'com.acme.charge', sha256CertFingerprints: [FP] }],
};

async function get(url: string) {
  const app = Fastify();
  await app.register(wellKnownRoutes);
  return app.inject({ method: 'GET', url });
}

describe('well-known association files', () => {
  beforeEach(() => {
    mockGetLinks.mockReset();
  });

  it('serves the iOS file with every app id for /qr/ and /charge/', async () => {
    mockGetLinks.mockResolvedValue(CONFIGURED);
    const res = await get('/.well-known/apple-app-site-association');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.json()).toEqual({
      applinks: {
        details: [
          {
            appIDs: CONFIGURED.iosAppIds,
            components: [{ '/': '/qr/*' }, { '/': '/charge/*' }],
          },
        ],
      },
    });
  });

  it('serves the Android file with each package and its fingerprints', async () => {
    mockGetLinks.mockResolvedValue(CONFIGURED);
    const res = await get('/.well-known/assetlinks.json');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.json()).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: 'com.acme.charge',
          sha256_cert_fingerprints: [FP],
        },
      },
    ]);
  });

  it('answers 404 for a file whose list is empty, so the phone opens the browser', async () => {
    mockGetLinks.mockResolvedValue({ iosAppIds: [], androidAppLinks: [] });
    for (const url of ['/.well-known/apple-app-site-association', '/.well-known/assetlinks.json']) {
      const res = await get(url);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Not found', code: 'NOT_FOUND' });
    }
  });

  it('serves each file from its own list only', async () => {
    mockGetLinks.mockResolvedValue({ iosAppIds: CONFIGURED.iosAppIds, androidAppLinks: [] });
    expect((await get('/.well-known/apple-app-site-association')).statusCode).toBe(200);
    expect((await get('/.well-known/assetlinks.json')).statusCode).toBe(404);
  });
});
