// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { operatorStationSql } from '../lib/conformance-stations.js';
import {
  SITE_LIVE_DRAW_WINDOW_SECONDS,
  controllerMembersLiveDrawKwSql,
  siteLiveDrawKwSql,
} from '../lib/site-live-draw.js';

describe('siteLiveDrawKwSql', () => {
  const sql = siteLiveDrawKwSql('sites.id');

  it('takes the newest reading of each EVSE, not one row per station', () => {
    expect(sql).toContain('DISTINCT ON (mv.station_id, mv.evse_id)');
    expect(sql).toContain('ORDER BY mv.station_id, mv.evse_id, mv.timestamp DESC');
    expect(sql).not.toMatch(/DISTINCT ON \(mv\.station_id\)/);
  });

  it('counts a station-level reading only for a station without an EVSE reading', () => {
    expect(sql).toContain(
      'bool_or(mv.evse_id IS NOT NULL) OVER (PARTITION BY mv.station_id) AS station_has_evse_reading',
    );
    expect(sql).toContain(
      'WHERE latest.evse_id IS NOT NULL OR NOT latest.station_has_evse_reading',
    );
  });

  it('reads overall power of the site operator stations within the window', () => {
    expect(SITE_LIVE_DRAW_WINDOW_SECONDS).toBe(60);
    expect(sql).toContain("mv.measurand = 'Power.Active.Import'");
    expect(sql).toContain('mv.phase IS NULL');
    expect(sql).toContain("mv.timestamp >= now() - interval '60 seconds'");
    expect(sql).toContain('cs.site_id = sites.id');
    expect(sql).toContain(operatorStationSql('cs'));
  });

  it('keeps kW and divides other units by 1000, and is never null', () => {
    expect(sql).toContain(
      "CASE WHEN mv.unit = 'kW' THEN mv.value::numeric ELSE mv.value::numeric / 1000 END",
    );
    expect(sql.startsWith('coalesce((')).toBe(true);
    expect(sql.trimEnd().endsWith('), 0)')).toBe(true);
  });
});

describe('controllerMembersLiveDrawKwSql', () => {
  const sql = controllerMembersLiveDrawKwSql('lc.id');

  it('sums the members of the controller with the site reading rule', () => {
    expect(sql).toContain('cs.local_controller_id = lc.id');
    expect(sql).not.toContain('cs.site_id');
    expect(sql).toContain(operatorStationSql('cs'));
    // The same reading rule as the site draw, only the station filter differs.
    expect(sql.replace('cs.local_controller_id = lc.id', 'X')).toBe(
      siteLiveDrawKwSql('sites.id').replace('cs.site_id = sites.id', 'X'),
    );
  });
});
