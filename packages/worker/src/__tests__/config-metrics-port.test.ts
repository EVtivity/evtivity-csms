// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// WORKER_METRICS_PORT (platform review PL-L4): the worker's /metrics endpoint
// listens only while the port is set (monitoring on), never by default.

import { describe, it, expect, vi, afterEach } from 'vitest';

async function metricsPort(value: string | undefined): Promise<number | undefined> {
  vi.resetModules();
  vi.stubEnv('SETTINGS_ENCRYPTION_KEY', 'k');
  vi.stubEnv('WORKER_METRICS_PORT', value);
  const { config } = await import('../lib/config.js');
  return config.WORKER_METRICS_PORT;
}

describe('WORKER_METRICS_PORT', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is unset by default and when empty, so no metrics endpoint listens', async () => {
    expect(await metricsPort(undefined)).toBeUndefined();
    expect(await metricsPort('')).toBeUndefined();
  });

  it('takes a set port and refuses anything else', async () => {
    expect(await metricsPort('9092')).toBe(9092);
    await expect(metricsPort('0')).rejects.toThrow();
    await expect(metricsPort('port')).rejects.toThrow();
  });
});
