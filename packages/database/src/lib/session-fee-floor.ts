// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { grossPriceCents } from '@evtivity/lib';
import { loadStationPricingChain, resolveStationTariff } from './tariff-resolution.js';
import type { ChargingKind } from '@evtivity/lib';
import { evseStartKinds, loadStationEvseKinds, startChargingKinds } from './charging-kind.js';
import { getCompanyTaxBasis } from './system-settings.js';
import { startWorthCents } from './limit-room.js';

/**
 * A hold below the session fee cannot cover a single session: a guest's
 * station stops at once with CostLimitReached (the hold is its maxCost). These
 * readers give the session fee a hold must cover, tax included, in cents,
 * rounded up so a hold of that amount covers it.
 */

/** The session fee, with tax, of the tariff that applies to the driver (null: a guest) at the station now. 0 without one. */
export async function sessionFeeGrossCents(
  q: { stationUuid: string; driverUuid: string | null; at?: Date },
  sql: postgres.Sql,
): Promise<number> {
  // The highest fee among the kinds a start at the station may be priced at
  // (AC and DC tariffs): a hold covers whichever EVSE the guest uses.
  const basis = await getCompanyTaxBasis();
  let max = 0;
  for (const chargingKind of await startChargingKinds(sql, { stationUuid: q.stationUuid })) {
    const tariff = await resolveStationTariff({ ...q, chargingKind }, sql);
    if (tariff == null) continue;
    max = Math.max(max, grossPriceCents(tariff.pricePerSession, tariff.taxRate, basis));
  }
  return max;
}

/**
 * The highest session fee, with tax, among the active tariffs that apply at the
 * site's stations to a driver without a pricing group (site, station or default
 * group, any time of day). 0 when the site has no station or no fee.
 */
export async function siteMaxSessionFeeGrossCents(
  siteId: string,
  sql: postgres.Sql,
): Promise<number> {
  const stations = await sql<Array<{ id: string }>>`
    SELECT id FROM charging_stations WHERE site_id = ${siteId}
  `;
  const basis = await getCompanyTaxBasis();
  let max = 0;
  for (const station of stations) {
    // Every group of the chain: a group without a tariff that applies passes
    // to the next one, so any of their tariffs can price a session.
    const chain = await loadStationPricingChain({ stationUuid: station.id, driverUuid: null }, sql);
    for (const tariff of chain.flatMap((p) => p.tariffs)) {
      max = Math.max(max, grossPriceCents(tariff.pricePerSession, tariff.taxRate, basis));
    }
  }
  return max;
}

/** The kinds a start may be priced at: of the EVSE, else of the EVSEs the station has. */
async function startKinds(
  q: { stationUuid: string; evseUuid?: string | null },
  sql: postgres.Sql,
): Promise<Array<ChargingKind | null>> {
  if (q.evseUuid != null) return startChargingKinds(sql, q);
  const evses = await loadStationEvseKinds(sql, q.stationUuid);
  const kinds = new Set([...evses.values()].flatMap(evseStartKinds));
  return kinds.size === 0 ? [null] : [...kinds];
}

/**
 * What a start at the station needs of a money limit: the session fee and the first kWh at the
 * tariff it would get now (startWorthCents), as the payment gate resolves it: by the driver, for
 * a fleet's RFID card no member holds by its fleet (`fleetUuid`). At the EVSE when it is known,
 * else the lowest among the EVSEs of the station, so nobody is refused who could charge; a cent
 * without a tariff. The tariffs for both kinds count only where the kind can be unknown: their
 * price at a DC-only station let starts through that the payment gate then refused.
 */
export async function stationStartWorthCents(
  q: {
    stationUuid: string;
    evseUuid?: string | null;
    driverUuid: string | null;
    fleetUuid?: string | null;
  },
  sql: postgres.Sql,
): Promise<number> {
  const basis = await getCompanyTaxBasis();
  const worths: number[] = [];
  for (const chargingKind of await startKinds(q, sql)) {
    const tariff = await resolveStationTariff({ ...q, chargingKind }, sql);
    if (tariff != null) worths.push(startWorthCents(tariff, basis));
  }
  return worths.length === 0 ? 1 : Math.min(...worths);
}
