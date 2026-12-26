// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  siteIds: null as string[] | null,
  stationRows: [] as Array<{ site_id: string | null }>,
  windows: new Map<string, Date | null | 'closed'>(),
}));

vi.mock('@evtivity/database', () => ({
  db: { execute: vi.fn(() => Promise.resolve(mocks.stationRows)) },
}));
vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn(() => Promise.resolve(mocks.siteIds)),
}));
vi.mock('@evtivity/services/station-site-windows', () => ({
  readStationSiteWindows: vi.fn(() => Promise.resolve(mocks.windows)),
}));

import { db } from '@evtivity/database';
import { readStationSiteWindows } from '@evtivity/services/station-site-windows';
import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { inStationLogWindow, laterBound, stationLogSince } from '../lib/station-log-window.js';

const STATION = 'sta_aaaaaaaaaaaa';

describe('stationLogSince', () => {
  beforeEach(() => {
    mocks.siteIds = ['sit_bbbbbbbbbbbb'];
    mocks.stationRows = [{ site_id: 'sit_bbbbbbbbbbbb' }];
    mocks.windows = new Map();
  });

  it('puts no bound on an all-site user and reads nothing', async () => {
    mocks.siteIds = null;
    expect(await stationLogSince(STATION, 'usr_1')).toBeNull();
    expect(db.execute).not.toHaveBeenCalled();
  });

  it("starts a site user's window at the station's time at its current site", async () => {
    const movedAt = new Date('2026-11-03T12:00:00Z');
    mocks.windows = new Map([[STATION, movedAt]]);
    expect(await stationLogSince(STATION, 'usr_2')).toEqual(movedAt);
    expect(readStationSiteWindows).toHaveBeenCalledWith('sit_bbbbbbbbbbbb', [STATION]);
  });

  it('keeps a never-moved station unbounded for a site user', async () => {
    mocks.windows = new Map([[STATION, null]]);
    expect(await stationLogSince(STATION, 'usr_2')).toBeNull();
  });

  it('fails closed for a closed window, a missing window and a station without a site', async () => {
    mocks.windows = new Map([[STATION, 'closed']]);
    expect(await stationLogSince(STATION, 'usr_2')).toBe('closed');
    mocks.windows = new Map();
    expect(await stationLogSince(STATION, 'usr_2')).toBe('closed');
    mocks.stationRows = [{ site_id: null }];
    expect(await stationLogSince(STATION, 'usr_2')).toBe('closed');
  });
});

describe('inStationLogWindow', () => {
  const dialect = new PgDialect();
  const column = sql.raw('t.created_at');

  it('adds no condition for an unbounded window', () => {
    expect(inStationLogWindow(column, null)).toBeUndefined();
  });

  it('keeps no row of a closed window', () => {
    const condition = inStationLogWindow(column, 'closed');
    expect(condition == null ? null : dialect.sqlToQuery(condition).sql).toBe('false');
  });

  it('keeps the rows received from the window start on', () => {
    const since = new Date('2026-12-01T10:00:00Z');
    const condition = inStationLogWindow(column, since);
    const query = condition == null ? null : dialect.sqlToQuery(condition);
    expect(query?.sql).toBe('t.created_at >= $1');
    expect(query?.params).toEqual([since]);
  });
});

describe('laterBound', () => {
  const own = new Date('2026-12-01T00:00:00Z');

  it('keeps the route bound without a window or with an earlier one', () => {
    expect(laterBound(own, null)).toBe(own);
    expect(laterBound(own, new Date('2026-11-30T00:00:00Z'))).toBe(own);
  });

  it('starts at the window when it is later', () => {
    const since = new Date('2026-12-05T00:00:00Z');
    expect(laterBound(own, since)).toBe(since);
  });
});
