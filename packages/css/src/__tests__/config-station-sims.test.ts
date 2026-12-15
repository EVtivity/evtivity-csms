// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach } from 'vitest';

type ConfigModule = typeof import('../lib/config.js');

async function loadConfig(value: string | undefined): Promise<ConfigModule> {
  vi.resetModules();
  if (value == null) vi.stubEnv('CSS_STATION_SIMS', undefined);
  else vi.stubEnv('CSS_STATION_SIMS', value);
  return import('../lib/config.js');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('CSS_STATION_SIMS', () => {
  it('sets no SIM when unset', async () => {
    const { stationSimOverride } = await loadConfig(undefined);
    expect(stationSimOverride('CS-0001')).toBeUndefined();
  }, 30_000);

  it('reads the ICCID and the optional IMSI per station', async () => {
    const { stationSimOverride } = await loadConfig(
      JSON.stringify({
        'CS-0001': { iccid: ' 8944500000000000009 ', imsi: '234150000000009' },
        'CS-0002': { iccid: '8988303000000000001' },
      }),
    );
    expect(stationSimOverride('CS-0001')).toEqual({
      iccid: '8944500000000000009',
      imsi: '234150000000009',
    });
    expect(stationSimOverride('CS-0002')).toEqual({ iccid: '8988303000000000001' });
    expect(stationSimOverride('CS-0003')).toBeUndefined();
  }, 30_000);

  it.each([
    ['not JSON', '{CS-0001'],
    ['an ICCID over 20 characters', JSON.stringify({ 'CS-1': { iccid: '8'.repeat(21) } })],
    [
      'an IMSI over 20 characters',
      JSON.stringify({ 'CS-1': { iccid: '89', imsi: '3'.repeat(21) } }),
    ],
    ['no ICCID', JSON.stringify({ 'CS-1': { imsi: '234150000000009' } })],
    ['an empty ICCID', JSON.stringify({ 'CS-1': { iccid: '  ' } })],
    ['an unknown field', JSON.stringify({ 'CS-1': { iccid: '89', msisdn: '1' } })],
  ])(
    'refuses %s at startup',
    async (_label, value) => {
      await expect(loadConfig(value)).rejects.toThrow();
    },
    30_000,
  );
});
