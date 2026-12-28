// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The prices a station-level view shows before the EVSE is known (idle
// station screens, the site layout screen preview): the station's only
// charging kind, the price AC and DC agree on, else the AC and DC prices side
// by side (AC and DC tariffs). The Both tariff is
// what no AC-only or DC-only session pays, so it is shown alone only for a
// station whose EVSEs have no typed connector.

import type postgres from 'postgres';
import { chargingKindsOf } from '@evtivity/lib';
import type { ChargingKind } from '@evtivity/lib';
import { loadStationEvseKinds, loadStationsEvseKinds } from './charging-kind.js';
import { resolveStationTariff, resolveTariffsOfStations } from './tariff-resolution.js';
import type { StationTariff } from './tariff-resolution.js';

export interface StationDisplayPricing {
  /** The tariff the single-price view shows (null: no tariff applies). */
  tariff: StationTariff | null;
  /** The AC and DC tariffs when the station has both kinds and their prices differ. */
  byKind: { ac: StationTariff; dc: StationTariff } | null;
}

function samePrices(a: StationTariff, b: StationTariff): boolean {
  return (
    a.pricePerKwh === b.pricePerKwh &&
    a.pricePerMinute === b.pricePerMinute &&
    a.pricePerSession === b.pricePerSession &&
    a.idleFeePricePerMinute === b.idleFeePricePerMinute &&
    a.taxRate === b.taxRate
  );
}

/** The view of a station with both kinds: one price when they agree or only one has a tariff. */
function bothKinds(ac: StationTariff | null, dc: StationTariff | null): StationDisplayPricing {
  if (ac != null && dc != null) {
    return samePrices(ac, dc) ? { tariff: ac, byKind: null } : { tariff: ac, byKind: { ac, dc } };
  }
  return { tariff: ac ?? dc, byKind: null };
}

/** The station-level display prices for a driver (null: a walk-up driver). */
export async function resolveStationDisplayPricing(
  sql: postgres.Sql,
  stationUuid: string,
  driverUuid: string | null = null,
): Promise<StationDisplayPricing> {
  const kinds = chargingKindsOf([...(await loadStationEvseKinds(sql, stationUuid)).values()]);
  const resolve = (chargingKind: ChargingKind | null): Promise<StationTariff | null> =>
    resolveStationTariff({ stationUuid, driverUuid, chargingKind }, sql);
  if (kinds.length < 2) {
    return { tariff: await resolve(kinds[0] ?? null), byKind: null };
  }
  const [ac, dc] = await Promise.all([resolve('ac'), resolve('dc')]);
  return bothKinds(ac, dc);
}

/**
 * `resolveStationDisplayPricing` of many stations for a walk-up driver, in the same few queries
 * however many stations it covers. Every station of `stationUuids` is in the map.
 */
export async function resolveStationsDisplayPricing(
  sql: postgres.Sql,
  stationUuids: readonly string[],
): Promise<Map<string, StationDisplayPricing>> {
  const out = new Map<string, StationDisplayPricing>();
  if (stationUuids.length === 0) return out;
  const evseKinds = await loadStationsEvseKinds(sql, stationUuids);
  const kindsByStation = new Map<string, (ChargingKind | null)[]>(
    stationUuids.map((id) => {
      const kinds = chargingKindsOf([...(evseKinds.get(id)?.values() ?? [])]);
      return [id, kinds.length > 0 ? kinds : [null]];
    }),
  );
  const tariffs = await resolveTariffsOfStations({ kindsByStation, driverUuid: null }, sql);
  for (const [id, kinds] of kindsByStation) {
    const byKind = tariffs.get(id);
    out.set(
      id,
      kinds.length < 2
        ? { tariff: byKind?.get(kinds[0] ?? null) ?? null, byKind: null }
        : bothKinds(byKind?.get('ac') ?? null, byKind?.get('dc') ?? null),
    );
  }
  return out;
}
