// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';

const REQUIRED = { OCPP_PORT: '8080', SETTINGS_ENCRYPTION_KEY: 'k' };
const URL_VARS = [
  'CSMS_URL',
  'PORTAL_URL',
  'OCPP_STATION_TLS_URL',
  'OCPP_SERVER_URL',
  'OCPP_TLS_SERVER_URL',
  'OCPI_BASE_URL',
];

async function servedHosts(env: Record<string, string | undefined>): Promise<string[]> {
  vi.resetModules();
  for (const key of URL_VARS) vi.stubEnv(key, undefined);
  for (const [key, value] of Object.entries({ ...REQUIRED, ...env })) vi.stubEnv(key, value);
  const { ocppServedHosts } = await import('../lib/config.js');
  return ocppServedHosts();
}

describe('the hosts the CSMS serves, from the OCPP configuration (security case 772)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('uses the API defaults when nothing is set', async () => {
    expect(await servedHosts({})).toEqual(['localhost', 'ocpp']);
  });

  it('names the host of every public address, the OCPI base URL included', async () => {
    expect(
      await servedHosts({
        CSMS_URL: 'https://CSMS.example.com',
        PORTAL_URL: 'https://portal.example.com',
        OCPP_STATION_TLS_URL: 'wss://ocpp.example.com',
        OCPP_SERVER_URL: 'ws://ocpp-internal:7103',
        OCPP_TLS_SERVER_URL: 'wss://ocpp-tls.example.com:8443',
        OCPI_BASE_URL: 'https://ocpi.example.com/ocpi',
      }),
    ).toEqual([
      'csms.example.com',
      'portal.example.com',
      'ocpp.example.com',
      'ocpp-internal',
      'ocpp-tls.example.com',
      'ocpi.example.com',
    ]);
  });

  it('treats an empty value (compose) as unset', async () => {
    expect(await servedHosts({ CSMS_URL: '', OCPI_BASE_URL: '' })).toEqual(['localhost', 'ocpp']);
  });
});
