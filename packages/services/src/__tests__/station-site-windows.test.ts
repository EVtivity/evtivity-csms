// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@evtivity/database', () => ({
  db: { execute },
  operatorStationSql: (alias: string) => `OPERATOR_STATION(${alias})`,
  toDate: (value: string | Date) => new Date(value),
}));

import {
  readStationSiteWindows,
  siteStationWindows,
  stationReplaySince,
} from '../station-site-windows.js';

beforeEach(() => {
  execute.mockReset();
});

describe('stationReplaySince', () => {
  const t = (h: number) => new Date(Date.UTC(2026, 9, 30, h));
  const none = { placedAt: null, lastMove: null, foreignSessionUntil: null };

  it('has no bound for a station nothing shows elsewhere', () => {
    expect(stationReplaySince(none, 'site_b')).toBeNull();
  });

  it('starts at the latest of the placement, the audited move here and a session elsewhere', () => {
    expect(
      stationReplaySince(
        {
          placedAt: t(10),
          lastMove: { at: t(9), siteId: 'site_b' },
          foreignSessionUntil: t(11),
        },
        'site_b',
      ),
    ).toEqual(t(11));
    expect(stationReplaySince({ ...none, placedAt: t(12) }, 'site_b')).toEqual(t(12));
  });

  it('fails closed when the newest audited move went to another site', () => {
    expect(
      stationReplaySince(
        { ...none, placedAt: t(1), lastMove: { at: t(5), siteId: 'site_a' } },
        'site_b',
      ),
    ).toBe('closed');
    expect(stationReplaySince({ ...none, lastMove: { at: t(5), siteId: null } }, 'site_b')).toBe(
      'closed',
    );
  });
});

describe('readStationSiteWindows', () => {
  it('returns an empty map for no stations without a query', async () => {
    expect((await readStationSiteWindows('sit_1', [])).size).toBe(0);
    expect(execute).not.toHaveBeenCalled();
  });

  it('maps each history row through the site window rule', async () => {
    execute.mockResolvedValueOnce([
      { id: 'a', placed_at: null, move_at: null, move_site_id: null, foreign_until: null },
      {
        id: 'b',
        placed_at: '2026-10-01T00:00:00Z',
        move_at: new Date('2026-10-10T00:00:00Z'),
        move_site_id: 'sit_1',
        foreign_until: '2026-10-05T00:00:00Z',
      },
      {
        id: 'c',
        placed_at: null,
        move_at: '2026-10-10T00:00:00Z',
        move_site_id: 'sit_2',
        foreign_until: null,
      },
      { id: 'd', placed_at: null, move_at: null, move_site_id: null, foreign_until: '2026-10-07' },
    ]);
    const out = await readStationSiteWindows('sit_1', ['a', 'b', 'c', 'd']);
    expect(out.get('a')).toBeNull();
    expect(out.get('b')).toEqual(new Date('2026-10-10T00:00:00Z'));
    expect(out.get('c')).toBe('closed');
    expect(out.get('d')).toEqual(new Date('2026-10-07'));
  });
});

describe('siteStationWindows', () => {
  const dialect = new PgDialect();
  const text = (q: SQL): string => dialect.sqlToQuery(q).sql;
  const at = sql.raw('t.at');
  const station = sql.raw('t.station_id');
  const row = (id: string, placedAt: string | null) => ({
    id,
    placed_at: placedAt,
    move_at: null,
    move_site_id: null,
    foreign_until: null,
  });

  it('reads nothing without a site, and bounds nothing while no station stood elsewhere', async () => {
    expect(text((await siteStationWindows([])).contains(station, at))).toBe('true');
    expect(execute).not.toHaveBeenCalled();
    execute
      .mockResolvedValueOnce([{ id: 'a', site_id: 'sit_1' }])
      .mockResolvedValueOnce([row('a', null)]);
    const windows = await siteStationWindows(['sit_1']);
    // Conformance test stations are left out.
    expect(text(execute.mock.calls[0]?.[0] as SQL)).toContain(
      'OPERATOR_STATION(charging_stations)',
    );
    expect(text(windows.contains(station, at))).toBe('true');
    expect(text(windows.since(station))).toBe('NULL::timestamptz');
  });

  it('bounds the moved stations of every site, and for ever one whose time cannot be told', async () => {
    execute
      .mockResolvedValueOnce([
        { id: 'a', site_id: 'sit_1' },
        { id: 'b', site_id: 'sit_1' },
        { id: 'c', site_id: 'sit_2' },
      ])
      .mockResolvedValueOnce([row('a', '2026-11-03T12:00:00Z')])
      .mockResolvedValueOnce([row('c', '2026-11-04T12:00:00Z')]);
    const windows = await siteStationWindows(['sit_1', 'sit_2']);
    const { sql: query, params } = dialect.sqlToQuery(windows.contains(station, at));
    expect(query).toMatch(/^NOT EXISTS .* t\.at < since\)$/);
    expect(params).toEqual([
      'a',
      '2026-11-03T12:00:00.000Z',
      'b',
      'infinity',
      'c',
      '2026-11-04T12:00:00.000Z',
    ]);
  });
});
