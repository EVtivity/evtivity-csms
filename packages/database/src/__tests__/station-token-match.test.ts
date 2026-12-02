// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { driverTokens } from '../schema/drivers.js';
import { pickStationTokenRows, stationTokenMatch } from '../lib/station-token-match.js';

const dialect = new PgDialect();

function render(value: string, type?: string | null): { sql: string; params: unknown[] } {
  return dialect.sqlToQuery(stationTokenMatch(driverTokens, value, type));
}

function card(idToken: string, tokenType = 'ISO14443') {
  return { idToken, tokenType };
}

describe('stationTokenMatch', () => {
  it('matches the value as sent and any non-vehicle card in another letter case', () => {
    const q = render('TAG');
    expect(q.sql).toContain('"driver_tokens"."id_token" = $');
    expect(q.sql).toContain('lower("driver_tokens"."id_token") = lower($');
    expect(q.sql).toContain('"driver_tokens"."token_type" not in');
    expect(q.params).toContain('TAG');
    expect(q.params).toContain('VIN');
  });

  it('adds the canonical vehicle id for a vehicle-shaped value', () => {
    const q = render('VID:aa:bb:cc:dd:ee:ff');
    expect(q.params).toContain('AABBCCDDEEFF');
    expect(q.sql).toContain('"driver_tokens"."token_type" in');
  });

  it('limits the match to the type when one is given', () => {
    const typed = render('TAG', 'ISO14443');
    expect(typed.params).toContain('ISO14443');
    expect(render('TAG').params).not.toContain('ISO14443');
  });
});

describe('pickStationTokenRows', () => {
  it('prefers the exact spelling over a case variant', () => {
    const exact = card('TAG');
    expect(pickStationTokenRows([card('tag'), exact], 'TAG')).toEqual({
      rows: [exact],
      ambiguous: false,
    });
  });

  it('keeps the case variants of one spelling', () => {
    const a = card('tag');
    expect(pickStationTokenRows([a], 'TAG')).toEqual({ rows: [a], ambiguous: false });
  });

  it('refuses two case variants without an exact spelling', () => {
    expect(pickStationTokenRows([card('tag'), card('Tag')], 'TAG')).toEqual({
      rows: [],
      ambiguous: true,
    });
  });

  it('counts a vehicle id card of the canonical form as a primary match', () => {
    const vin = card('AABBCCDDEEFF', 'MacAddress');
    expect(pickStationTokenRows([vin], 'VID:aa:bb:cc:dd:ee:ff').rows).toEqual([vin]);
  });
});
