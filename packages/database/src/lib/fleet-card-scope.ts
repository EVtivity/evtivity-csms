// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { chargeScopeAllows } from '@evtivity/lib/fleet-usage-limits';
import type { ChargePlace } from '@evtivity/lib/fleet-usage-limits';

type Sql = postgres.Sql | postgres.TransactionSql;

/** A card's charge scope and the facts of the station it is presented at. */
export interface CardChargePlace {
  scope: string;
  place: ChargePlace;
  allowed: boolean;
}

/**
 * Where a fleet card may charge, decided for one of our stations: its scope,
 * whether the station is one of the card's fleet's stations and whether the
 * station's site is one of the card's sites, in one query. Null for a card
 * without a fleet or with the `network` scope (every station allowed) and
 * for an unknown card.
 */
export async function loadCardChargePlace(
  sql: Sql,
  tokenId: string,
  stationDbId: string,
): Promise<CardChargePlace | null> {
  const [row] = await sql<
    Array<{ charge_scope: string; fleet_station: boolean; in_sites: boolean }>
  >`
    SELECT dt.charge_scope,
           EXISTS (SELECT 1 FROM fleet_stations fs
                   WHERE fs.fleet_id = dt.fleet_id AND fs.station_id = ${stationDbId}) AS fleet_station,
           EXISTS (SELECT 1 FROM driver_token_charge_sites s
                   JOIN charging_stations st ON st.site_id = s.site_id
                   WHERE s.token_id = dt.id AND st.id = ${stationDbId}) AS in_sites
    FROM driver_tokens dt
    WHERE dt.id = ${tokenId} AND dt.fleet_id IS NOT NULL AND dt.charge_scope <> 'network'
  `;
  if (row == null) return null;
  const place: ChargePlace = {
    fleetStation: row.fleet_station,
    inScopeSites: row.in_sites,
  };
  return { scope: row.charge_scope, place, allowed: chargeScopeAllows(row.charge_scope, place) };
}

/**
 * Where a member may charge on account to a fleet without presenting a card
 * (a portal or app start): the charge scope of the member's fleet RFID cards
 * of that fleet, decided for one of our stations in one query.
 *
 * - Usable cards (active, not revoked, not expired) decide: none restricted
 *   (one with the `network` scope) is no limit (null); else allowed when any
 *   usable card may charge at the station.
 * - Only unusable cards: fail closed, allowed only when every one of them
 *   may charge there (the most restrictive scope among them).
 * - No fleet card at all: the scope fleet cards are created with, `network`
 *   (no limit, null).
 */
export async function loadMemberChargePlace(
  sql: Sql,
  driverId: string,
  fleetId: string,
  stationDbId: string,
): Promise<CardChargePlace | null> {
  const rows = await sql<
    Array<{ charge_scope: string; usable: boolean; fleet_station: boolean; in_sites: boolean }>
  >`
    SELECT dt.charge_scope,
           (dt.is_active AND dt.revoked_at IS NULL
             AND (dt.expires_at IS NULL OR dt.expires_at > now())) AS usable,
           EXISTS (SELECT 1 FROM fleet_stations fs
                   WHERE fs.fleet_id = dt.fleet_id AND fs.station_id = ${stationDbId}) AS fleet_station,
           EXISTS (SELECT 1 FROM driver_token_charge_sites s
                   JOIN charging_stations st ON st.site_id = s.site_id
                   WHERE s.token_id = dt.id AND st.id = ${stationDbId}) AS in_sites
    FROM driver_tokens dt
    WHERE dt.fleet_id = ${fleetId} AND dt.driver_id = ${driverId}
    ORDER BY dt.id
  `;
  return memberChargePlace(rows);
}

/** The member scope rule of `loadMemberChargePlace` over the member's cards (pure). */
export function memberChargePlace(
  cards: ReadonlyArray<{
    charge_scope: string;
    usable: boolean;
    fleet_station: boolean;
    in_sites: boolean;
  }>,
): CardChargePlace | null {
  if (cards.length === 0) return null;
  const places = cards.map((row) => {
    const place: ChargePlace = { fleetStation: row.fleet_station, inScopeSites: row.in_sites };
    return {
      usable: row.usable,
      scope: row.charge_scope,
      place,
      allowed: chargeScopeAllows(row.charge_scope, place),
    };
  });
  const usable = places.filter((p) => p.usable);
  if (usable.length > 0) {
    if (usable.some((p) => p.scope === 'network')) return null;
    const pick = usable.find((p) => p.allowed) ?? usable[0];
    return pick == null ? null : { scope: pick.scope, place: pick.place, allowed: pick.allowed };
  }
  const pick = places.find((p) => !p.allowed) ?? places.find((p) => p.scope !== 'network');
  if (pick == null) return null;
  return { scope: pick.scope, place: pick.place, allowed: pick.allowed };
}

/**
 * The fleet cards among `tokenIds` that may not charge at a station (scope
 * other than `network` and the station outside it), for the station's local
 * authorization list. One query.
 */
export async function cardsOutsideScopeAtStation(
  sql: Sql,
  tokenIds: readonly string[],
  stationDbId: string,
): Promise<Set<string>> {
  const outside = new Set<string>();
  if (tokenIds.length === 0) return outside;
  const rows = await sql<
    Array<{ id: string; charge_scope: string; fleet_station: boolean; in_sites: boolean }>
  >`
    SELECT dt.id, dt.charge_scope,
           EXISTS (SELECT 1 FROM fleet_stations fs
                   WHERE fs.fleet_id = dt.fleet_id AND fs.station_id = ${stationDbId}) AS fleet_station,
           EXISTS (SELECT 1 FROM driver_token_charge_sites s
                   JOIN charging_stations st ON st.site_id = s.site_id
                   WHERE s.token_id = dt.id AND st.id = ${stationDbId}) AS in_sites
    FROM driver_tokens dt
    WHERE dt.id = ANY(${[...tokenIds]}::text[])
      AND dt.fleet_id IS NOT NULL AND dt.charge_scope <> 'network'
  `;
  for (const row of rows) {
    const place: ChargePlace = {
      fleetStation: row.fleet_station,
      inScopeSites: row.in_sites,
    };
    if (!chargeScopeAllows(row.charge_scope, place)) outside.add(row.id);
  }
  return outside;
}
