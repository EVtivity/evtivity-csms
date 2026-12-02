// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import type postgres from 'postgres';
import { cardsOutsideScopeAtStation } from '../lib/fleet-card-scope.js';

interface Call {
  text: string;
  values: unknown[];
}

function makeSql(rows: Record<string, unknown>[]): { sql: postgres.Sql; calls: Call[] } {
  const calls: Call[] = [];
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join('?'), values });
    return Promise.resolve(rows);
  }) as unknown as postgres.Sql;
  return { sql, calls };
}

describe('cardsOutsideScopeAtStation (local authorization list)', () => {
  it('runs no query for no tokens', async () => {
    const { sql, calls } = makeSql([]);
    expect(await cardsOutsideScopeAtStation(sql, [], 'sta_1')).toEqual(new Set());
    expect(calls).toHaveLength(0);
  });

  it('reads only fleet cards with a scope other than network, at this station, in one query', async () => {
    const { sql, calls } = makeSql([]);
    await cardsOutsideScopeAtStation(sql, ['dtk_1', 'dtk_2'], 'sta_1');
    expect(calls).toHaveLength(1);
    const text = calls[0]?.text.replace(/\s+/g, ' ') ?? '';
    expect(text).toContain('dt.fleet_id IS NOT NULL');
    expect(text).toContain("dt.charge_scope <> 'network'");
    expect(text).toContain('fs.fleet_id = dt.fleet_id AND fs.station_id = ?');
    expect(text).toContain('s.token_id = dt.id AND st.id = ?');
    expect(calls[0]?.values).toEqual(['sta_1', 'sta_1', ['dtk_1', 'dtk_2']]);
  });

  it('returns the cards whose scope leaves this station out', async () => {
    const { sql } = makeSql([
      // fleet_stations scope at another fleet's station: outside
      { id: 'dtk_fs_out', charge_scope: 'fleet_stations', fleet_station: false, in_sites: true },
      // fleet_stations scope at its fleet's station: inside
      { id: 'dtk_fs_in', charge_scope: 'fleet_stations', fleet_station: true, in_sites: false },
      // sites scope at a station of another site: outside
      { id: 'dtk_site_out', charge_scope: 'sites', fleet_station: true, in_sites: false },
      // sites scope at a station of one of its sites: inside
      { id: 'dtk_site_in', charge_scope: 'sites', fleet_station: false, in_sites: true },
      // an unknown scope allows nothing (fail closed)
      { id: 'dtk_unknown', charge_scope: 'partner', fleet_station: true, in_sites: true },
    ]);
    const outside = await cardsOutsideScopeAtStation(
      sql,
      ['dtk_fs_out', 'dtk_fs_in', 'dtk_site_out', 'dtk_site_in', 'dtk_unknown'],
      'sta_1',
    );
    expect([...outside].sort()).toEqual(['dtk_fs_out', 'dtk_site_out', 'dtk_unknown']);
  });
});
