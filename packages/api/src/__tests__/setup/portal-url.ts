// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { vi } from 'vitest';

// Unit tests mock the database with results queued per route, so the Company
// Portal URL read behind every portal link would take a result meant for the
// route. Every API unit test therefore gets the PORTAL_URL of the config as the
// resolved portal URL. A test of another address sets
// `vi.mocked(portalUrl).mockResolvedValue(...)`; `portal-url-lib.test.ts` tests
// the real module (`vi.importActual`). Integration tests use the real read.
vi.mock('../../lib/portal-url.js', async () => {
  const { config } = await import('../../lib/config.js');
  // A test that mocks the config without PORTAL_URL gets the default address.
  // Read on every call: tests change config.PORTAL_URL between cases.
  const deployment = (): string =>
    ((config as { PORTAL_URL?: string }).PORTAL_URL ?? 'http://localhost:7101')
      .trim()
      .replace(/\/+$/, '');
  return {
    portalUrl: vi.fn(() => Promise.resolve(deployment())),
    deploymentPortalUrl: vi.fn(() => Promise.resolve(deployment())),
    portalUrls: vi.fn(() => Promise.resolve([deployment()])),
    portalBrowserBase: vi.fn(() => Promise.resolve(deployment())),
  };
});
