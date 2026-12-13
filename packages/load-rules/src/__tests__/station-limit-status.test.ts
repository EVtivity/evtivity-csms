// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  orderStationLimitIssues,
  parseSiteLimitHealth,
  stationLimitTone,
  type StationLimitIssue,
} from '../station-limit-status.js';

const issue = (state: StationLimitIssue['state'], severity: StationLimitIssue['severity']) => ({
  state,
  severity,
});

describe('stationLimitTone', () => {
  it('is in force without an issue, waiting for neutral ones, wrong with any red one', () => {
    expect(stationLimitTone([])).toBe('in_force');
    expect(stationLimitTone([issue('waiting_for_reading', 'neutral')])).toBe('waiting');
    expect(
      stationLimitTone([
        issue('waiting_for_reply', 'neutral'),
        issue('may_exceed_limit', 'warning'),
      ]),
    ).toBe('wrong');
  });
});

describe('orderStationLimitIssues', () => {
  it('puts the station own cause before a possible overload, the overload first only alone', () => {
    expect(
      orderStationLimitIssues([
        issue('may_exceed_limit', 'warning'),
        issue('offline_power_kept', 'warning'),
      ]).map((i) => i.state),
    ).toEqual(['offline_power_kept', 'may_exceed_limit']);
    expect(
      orderStationLimitIssues([
        issue('may_exceed_limit', 'warning'),
        issue('waiting_for_reply', 'neutral'),
      ]).map((i) => i.state),
    ).toEqual(['waiting_for_reply', 'may_exceed_limit']);
    expect(orderStationLimitIssues([issue('may_exceed_limit', 'warning')])).toHaveLength(1);
  });
});

describe('parseSiteLimitHealth', () => {
  const valid = {
    version: 1,
    at: '2026-12-11T12:00:00.000Z',
    drawKw: 5,
    capacityKw: 50,
    overCapacity: false,
    stations: [
      {
        id: 'sta_a',
        stationId: 'CS-A',
        limitStatus: [
          { state: 'raise_waiting', severity: 'neutral', stations: ['CS-B', 3] },
          { state: 'a_later_state', severity: 'error' },
        ],
        awaitingReadingSinceMs: 7,
      },
    ],
  };

  it('reads a stored snapshot, takes the severity from the state and drops unknown states', () => {
    expect(parseSiteLimitHealth(valid)?.stations).toEqual([
      {
        id: 'sta_a',
        stationId: 'CS-A',
        limitStatus: [{ state: 'raise_waiting', severity: 'neutral', stations: ['CS-B'] }],
        awaitingReadingSinceMs: 7,
      },
    ]);
  });

  it('refuses another version or a broken row', () => {
    expect(parseSiteLimitHealth(null)).toBeNull();
    expect(parseSiteLimitHealth({ ...valid, version: 2 })).toBeNull();
    expect(parseSiteLimitHealth({ ...valid, drawKw: '5' })).toBeNull();
    expect(parseSiteLimitHealth({ ...valid, stations: [{ id: 'sta_a' }] })).toBeNull();
  });
});
