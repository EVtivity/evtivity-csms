// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import type postgres from 'postgres';
import { stationLimitCheckPassedMethods } from '../station-limit-check.service.js';

interface FakeCheck {
  station_id: string;
  status: string;
  firmware_version: string | null;
  out_of_date_at: string | null;
  result: { method: string } | null;
}

function sqlOf(
  stations: Array<{ id: string; firmware: string | null }>,
  checks: FakeCheck[],
): postgres.Sql {
  return (async (strings: TemplateStringsArray) => {
    const text = strings.join('?');
    if (text.includes('station_limit_checks')) return checks;
    if (text.includes('charging_stations')) return stations;
    throw new Error(`unexpected query: ${text.slice(0, 80)}`);
  }) as unknown as postgres.Sql;
}

describe('stationLimitCheckPassedMethods', () => {
  it('returns the passed method of the newest finished run on the current firmware', async () => {
    const out = await stationLimitCheckPassedMethods(
      sqlOf(
        [{ id: 'sta_1', firmware: '1.0' }],
        [
          {
            station_id: 'sta_1',
            status: 'completed',
            firmware_version: '1.0',
            out_of_date_at: null,
            result: { method: 'evse_defaults_l0' },
          },
        ],
      ),
      ['sta_1'],
    );
    expect(out.get('sta_1')).toBe('evse_defaults_l0');
  });

  it('leaves out a station without a run, a failed run and an out-of-date run', async () => {
    const out = await stationLimitCheckPassedMethods(
      sqlOf(
        [
          { id: 'sta_1', firmware: '1.0' },
          { id: 'sta_2', firmware: '1.0' },
          { id: 'sta_3', firmware: '2.0' },
        ],
        [
          {
            station_id: 'sta_2',
            status: 'completed',
            firmware_version: '1.0',
            out_of_date_at: null,
            result: null,
          },
          {
            station_id: 'sta_3',
            status: 'completed',
            firmware_version: '1.0',
            out_of_date_at: null,
            result: { method: 'station_max' },
          },
        ],
      ),
      ['sta_1', 'sta_2', 'sta_3'],
    );
    expect(out.size).toBe(0);
  });

  it('leaves out a run marked out of date', async () => {
    const out = await stationLimitCheckPassedMethods(
      sqlOf(
        [{ id: 'sta_1', firmware: '1.0' }],
        [
          {
            station_id: 'sta_1',
            status: 'completed',
            firmware_version: '1.0',
            out_of_date_at: '2026-11-29T00:00:00Z',
            result: { method: 'station_max' },
          },
        ],
      ),
      ['sta_1'],
    );
    expect(out.size).toBe(0);
  });

  it('answers an empty map for no stations', async () => {
    const out = await stationLimitCheckPassedMethods(sqlOf([], []), []);
    expect(out.size).toBe(0);
  });
});
