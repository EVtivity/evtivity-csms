// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import type postgres from 'postgres';

const mocks = vi.hoisted(() => ({
  overrides: new Map<string, { iccid: string; imsi?: string }>(),
  warn: vi.fn(),
}));

vi.mock('../lib/config.js', () => ({
  stationSimOverride: (stationId: string) => mocks.overrides.get(stationId),
}));
vi.mock('../lib/logger.js', () => ({
  logger: { warn: mocks.warn, debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { readStationSim } from '../station-sim-read.js';

const cycleRow = { iccid: '89014103211118510720', imsi: '310410123456789' };

function sqlReturning(rows: unknown[] | Error): { sql: postgres.Sql; calls: () => number } {
  let calls = 0;
  const sql = ((..._args: unknown[]) => {
    calls += 1;
    return rows instanceof Error ? Promise.reject(rows) : Promise.resolve(rows);
  }) as unknown as postgres.Sql;
  return { sql, calls: () => calls };
}

describe('readStationSim', () => {
  it('reads the open attachment and the stored ICCID from the database', async () => {
    const { sql } = sqlReturning([
      { iccid: '1', imsi: null, attached_iccid: '8988303000000000001', attached_imsi: null },
    ]);
    expect(await readStationSim(sql, 'CS-1', cycleRow)).toEqual({
      iccid: '8988303000000000001',
    });
  });

  it('takes the CSS_STATION_SIMS entry without reading the database', async () => {
    mocks.overrides.set('CS-2', { iccid: '8944500000000000009' });
    const { sql, calls } = sqlReturning([]);
    expect(await readStationSim(sql, 'CS-2', cycleRow)).toEqual({ iccid: '8944500000000000009' });
    expect(calls()).toBe(0);
  });

  it('falls back to the sync row with a warning when the read fails', async () => {
    const { sql } = sqlReturning(new Error('connection lost'));
    expect(await readStationSim(sql, 'CS-3', cycleRow)).toEqual(cycleRow);
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ stationId: 'CS-3' }),
      expect.stringContaining('Station SIM read failed'),
    );
  });

  it('falls back to the sync row when the station row is gone', async () => {
    const { sql } = sqlReturning([]);
    expect(await readStationSim(sql, 'CS-4', cycleRow)).toEqual(cycleRow);
  });
});
