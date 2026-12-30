// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { count, eq, inArray, or, type SQL } from 'drizzle-orm';
import type { db } from '@evtivity/database';
import {
  ocpiTariffMappings,
  pricingGroupDrivers,
  pricingGroupFleets,
  pricingGroups,
  pricingGroupSites,
  pricingGroupStations,
  tariffs,
} from '@evtivity/database';

type Executor = Pick<typeof db, 'select'>;

/** What loses its price, or goes too, when a pricing group is deleted. */
export const PRICING_GROUP_USERS = [
  'stations',
  'sites',
  'drivers',
  'fleets',
  'roamingTariffs',
] as const;
export type PricingGroupUser = (typeof PRICING_GROUP_USERS)[number];

/** Who uses a pricing group, and the group that prices them when no other one applies. */
export interface PricingGroupUsage extends Record<PricingGroupUser, number> {
  defaultGroupName: string | null;
}

/**
 * The tariffs published to roaming partners that are made from the group or from
 * one of its tariffs: the database deletes them with it.
 */
function roamingTariffsOf(executor: Executor, groupId: string): SQL | undefined {
  return or(
    eq(ocpiTariffMappings.pricingGroupId, groupId),
    inArray(
      ocpiTariffMappings.tariffId,
      executor.select({ id: tariffs.id }).from(tariffs).where(eq(tariffs.pricingGroupId, groupId)),
    ),
  );
}

/** Counts of the whole company: only for a user with access to every site. */
export async function pricingGroupUsage(
  executor: Executor,
  groupId: string,
): Promise<PricingGroupUsage> {
  const [stations] = await executor
    .select({ count: count() })
    .from(pricingGroupStations)
    .where(eq(pricingGroupStations.pricingGroupId, groupId));
  const [sites] = await executor
    .select({ count: count() })
    .from(pricingGroupSites)
    .where(eq(pricingGroupSites.pricingGroupId, groupId));
  const [drivers] = await executor
    .select({ count: count() })
    .from(pricingGroupDrivers)
    .where(eq(pricingGroupDrivers.pricingGroupId, groupId));
  const [fleets] = await executor
    .select({ count: count() })
    .from(pricingGroupFleets)
    .where(eq(pricingGroupFleets.pricingGroupId, groupId));
  const [roamingTariffs] = await executor
    .select({ count: count() })
    .from(ocpiTariffMappings)
    .where(roamingTariffsOf(executor, groupId));
  const [defaultGroup] = await executor
    .select({ name: pricingGroups.name })
    .from(pricingGroups)
    .where(eq(pricingGroups.isDefault, true));
  return {
    stations: stations?.count ?? 0,
    sites: sites?.count ?? 0,
    drivers: drivers?.count ?? 0,
    fleets: fleets?.count ?? 0,
    roamingTariffs: roamingTariffs?.count ?? 0,
    defaultGroupName: defaultGroup?.name ?? null,
  };
}

/** The ids behind `pricingGroupUsage` (OCPI tariff ids for the roaming tariffs), for the delete. */
export async function pricingGroupUserIds(
  executor: Executor,
  groupId: string,
): Promise<Record<PricingGroupUser, string[]>> {
  const stations = await executor
    .select({ id: pricingGroupStations.stationId })
    .from(pricingGroupStations)
    .where(eq(pricingGroupStations.pricingGroupId, groupId));
  const sites = await executor
    .select({ id: pricingGroupSites.siteId })
    .from(pricingGroupSites)
    .where(eq(pricingGroupSites.pricingGroupId, groupId));
  const drivers = await executor
    .select({ id: pricingGroupDrivers.driverId })
    .from(pricingGroupDrivers)
    .where(eq(pricingGroupDrivers.pricingGroupId, groupId));
  const fleets = await executor
    .select({ id: pricingGroupFleets.fleetId })
    .from(pricingGroupFleets)
    .where(eq(pricingGroupFleets.pricingGroupId, groupId));
  const roamingTariffs = await executor
    .select({ id: ocpiTariffMappings.ocpiTariffId })
    .from(ocpiTariffMappings)
    .where(roamingTariffsOf(executor, groupId));
  const ids = (rows: { id: string }[]): string[] => rows.map((row) => row.id);
  return {
    stations: ids(stations),
    sites: ids(sites),
    drivers: ids(drivers),
    fleets: ids(fleets),
    roamingTariffs: ids(roamingTariffs),
  };
}

/** More ids than this are kept in the history as their number. */
const AUDIT_ID_LIMIT = 200;

/** Who lost the deleted group, as the fields of its audit row; only the kinds that had it. */
export function pricingGroupUsersAudit(
  users: Record<PricingGroupUser, string[]>,
): Record<string, string[] | number> {
  const fields = {
    stationIds: users.stations,
    siteIds: users.sites,
    driverIds: users.drivers,
    fleetIds: users.fleets,
    roamingTariffIds: users.roamingTariffs,
  };
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([, ids]) => ids.length > 0)
      .map(([field, ids]) => [field, ids.length > AUDIT_ID_LIMIT ? ids.length : ids]),
  );
}
