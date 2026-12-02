// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import type postgres from 'postgres';
import { loadMemberChargePlace, memberChargePlace } from '../lib/fleet-card-scope.js';

function card(
  scope: string,
  usable: boolean,
  facts: { fleet_station?: boolean; in_sites?: boolean } = {},
): { charge_scope: string; usable: boolean; fleet_station: boolean; in_sites: boolean } {
  return {
    charge_scope: scope,
    usable,
    fleet_station: facts.fleet_station ?? false,
    in_sites: facts.in_sites ?? false,
  };
}

describe('memberChargePlace (a member start without a card, I1)', () => {
  it('gives a member with no fleet card the scope cards are created with: no limit', () => {
    expect(memberChargePlace([])).toBeNull();
  });

  it('lifts the limit only for a usable card with the network scope', () => {
    expect(memberChargePlace([card('network', true), card('sites', true)])).toBeNull();
  });

  it('ignores an inactive or expired network card while a usable card is restricted', () => {
    const place = memberChargePlace([card('network', false), card('fleet_stations', true)]);
    expect(place?.allowed).toBe(false);
  });

  it('allows a start where any usable card may charge', () => {
    const place = memberChargePlace([
      card('sites', true),
      card('fleet_stations', true, { fleet_station: true }),
    ]);
    expect(place?.allowed).toBe(true);
  });

  it('refuses a start where no usable card may charge, unusable ones aside', () => {
    const place = memberChargePlace([
      card('sites', true),
      card('fleet_stations', false, { fleet_station: true }),
    ]);
    expect(place?.allowed).toBe(false);
  });

  it('keeps the most restrictive scope of only unusable cards (fail closed)', () => {
    expect(memberChargePlace([card('network', false), card('sites', false)])?.allowed).toBe(false);
    expect(
      memberChargePlace([
        card('fleet_stations', false, { fleet_station: true }),
        card('sites', false, { in_sites: true }),
      ])?.allowed,
    ).toBe(true);
    expect(
      memberChargePlace([
        card('fleet_stations', false, { fleet_station: true }),
        card('sites', false),
      ])?.allowed,
    ).toBe(false);
  });

  it('allows nothing for an unknown scope (fail closed)', () => {
    expect(memberChargePlace([card('partner', true, { fleet_station: true })])?.allowed).toBe(
      false,
    );
  });
});

describe('loadMemberChargePlace', () => {
  it("reads the member's cards of the fleet with their usability, in one query", async () => {
    const calls: { text: string; values: unknown[] }[] = [];
    const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ text: strings.join('?'), values });
      return Promise.resolve([card('fleet_stations', true)]);
    }) as unknown as postgres.Sql;
    const place = await loadMemberChargePlace(sql, 'drv_1', 'flt_1', 'sta_1');
    expect(place?.allowed).toBe(false);
    expect(calls).toHaveLength(1);
    const text = calls[0]?.text.replace(/\s+/g, ' ') ?? '';
    expect(text).toContain('dt.is_active AND dt.revoked_at IS NULL');
    expect(text).toContain('dt.expires_at IS NULL OR dt.expires_at > now()');
    expect(text).toContain('dt.fleet_id = ? AND dt.driver_id = ?');
    expect(calls[0]?.values).toEqual(['sta_1', 'sta_1', 'flt_1', 'drv_1']);
  });
});
