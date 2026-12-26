// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq, and, inArray } from 'drizzle-orm';
import { db, chargingProfiles } from '@evtivity/database';
import { creditMayHold, type AppliedCredit } from '@evtivity/load-rules/load-limit-credit';
import { type StoredLimit } from '@evtivity/load-rules/load-limit-might';
import { type AppliedAllocation } from '@evtivity/load-rules/load-limit-records';
import type { LoadAllocationStrategy, ServiceLogger } from '@evtivity/lib';
import { createLogger, isOcpp21 } from '@evtivity/lib';
import {
  acceptedLimit,
  UNKNOWN_LIMIT,
  type LimitRecord,
} from '@evtivity/load-rules/load-limit-state';
import { onEvseDefaultsMethod } from '@evtivity/load-rules/load-management-rules';
import {
  allocateZone,
  stationRates,
  zoneStations,
  type PreconditioningWindow,
  type ZoneAllocation,
} from '@evtivity/load-rules/load-management-allocate';
import {
  type HierarchyNode,
  type StationPowerInfo,
} from '@evtivity/load-rules/load-management-model';
import {
  type StationRate,
  profileLimitKw,
  profileRateUnit,
  isLoadManagementProfile,
  isLoadManagementCreditProfile,
  loadManagementCreditProfileId,
} from '@evtivity/load-rules/load-management-profiles';
import type { EnergyAssetsKnowledge } from './load-management-energy-assets.js';
import { departureAwareOrEqualShare } from './load-management-plan-bridge.js';
import { getSitePowerStatus } from './load-management-site-status.js';
import { buildSiteHierarchyWithAssets } from './load-management-hierarchy.js';
import type { ZoneConfig } from '@evtivity/lib/local-controller';
import {
  readDelegatedZones,
  withDelegatedZones,
  zoneBudgetUnconfirmed,
  zoneConfigOf,
  type DelegatedZone,
} from './local-controller-zone.js';

const logger = createLogger('load-management');

/**
 * The stored accepted load management profiles of stations without an entry
 * (`charging_profiles`, source csms_set), as the records a first entry starts
 * from: the stack level 1 limit as a profiled record in the unit it was sent
 * in, and a credit profile (stack level 2) that may still hold as the credit
 * record until its `validTo`, so the credit path replaces or ends it.
 */
export async function storedLimitsOf(
  stations: readonly StationPowerInfo[],
  rates: ReadonlyMap<string, StationRate>,
  nowMs: number = Date.now(),
): Promise<Map<string, StoredLimit>> {
  const result = new Map<string, StoredLimit>();
  if (stations.length === 0) return result;
  const byId = new Map(stations.map((s) => [s.id, s]));
  const rows = await db
    .select({ stationId: chargingProfiles.stationId, profileData: chargingProfiles.profileData })
    .from(chargingProfiles)
    .where(
      and(
        inArray(chargingProfiles.stationId, [...byId.keys()]),
        eq(chargingProfiles.source, 'csms_set'),
      ),
    );
  const bases = new Map<string, LimitRecord>();
  const credits = new Map<string, AppliedCredit>();
  for (const row of rows) {
    const station = byId.get(row.stationId);
    const data = row.profileData as Record<string, unknown> | null;
    if (station == null || data == null) continue;
    const id = data['id'] ?? data['chargingProfileId'];
    const kw = profileLimitKw(data, rates.get(row.stationId));
    if (kw == null) continue;
    const watts = profileRateUnit(data) !== 'A';
    if (isLoadManagementProfile(data) && id === station.profileId) {
      bases.set(row.stationId, acceptedLimit(kw, watts));
      continue;
    }
    const validTo = data['validTo'];
    if (
      isLoadManagementCreditProfile(data) &&
      id === loadManagementCreditProfileId(station.profileId) &&
      typeof validTo === 'string' &&
      creditMayHold(validTo, nowMs)
    ) {
      // The stored profile names its id: a clear of it needs no other.
      credits.set(row.stationId, {
        limit: { ...acceptedLimit(kw, watts), sentProfileIds: [id], sentUntil: validTo },
        until: validTo,
      });
    }
  }
  for (const stationId of new Set([...bases.keys(), ...credits.keys()])) {
    const credit = credits.get(stationId);
    // A credit profile alone: the stack level 1 limit is not known.
    result.set(stationId, {
      limit: bases.get(stationId) ?? UNKNOWN_LIMIT,
      ...(credit != null ? { credit } : {}),
    });
  }
  return result;
}

/** The delegated panels of a site (safety spec 10.6): their members and configurations. */
export interface DelegatedSiteZones {
  /** Stations inside a delegated panel: the controller manages them, the CSMS sends them nothing. */
  zoneMembers?: Set<string>;
  zoneConfigs?: { zone: DelegatedZone; config: ZoneConfig }[];
  /** The site tree as built, delegated panels whole (the Load Management tab shows it). */
  siteHierarchy?: HierarchyNode[];
  /** The OCPP id of the controller each delegated panel belongs to, by panel id. */
  delegatedPanels?: Map<string, string>;
}

/** What `allocateSite` returns: the allocation of one cycle (`allocateZone`). */
export type SiteAllocation = ZoneAllocation;

/**
 * One allocation of a site: `allocateZone` of @evtivity/load-rules (the one
 * the Local Controller runs, plan I2), with the depot plan as its Departure
 * Aware planner.
 */
export async function allocateSite(input: {
  siteId: string;
  strategy: LoadAllocationStrategy;
  hierarchy: HierarchyNode[];
  stations: StationPowerInfo[];
  previous: readonly AppliedAllocation[] | null;
  storedLimits: Map<string, StoredLimit>;
  energyAssets: EnergyAssetsKnowledge;
  nowMs: number;
  replan?: boolean;
  /** Hold every raise of the site this cycle (a zone budget not yet confirmed). */
  holdRaises?: boolean;
  log?: ServiceLogger;
}): Promise<SiteAllocation> {
  const log = input.log ?? logger;
  const ocppBySession = new Map<string, string | null | undefined>();
  for (const station of input.stations) {
    for (const session of station.sessions ?? []) {
      ocppBySession.set(session.sessionId, station.ocppProtocol);
    }
  }
  return allocateZone({
    strategy: input.strategy,
    hierarchy: input.hierarchy,
    stations: input.stations,
    previous: input.previous,
    storedLimits: input.storedLimits,
    nowMs: input.nowMs,
    replan: input.replan === true,
    holdRaises: input.energyAssets === 'unknown' || input.holdRaises === true,
    planner: async (plan) => {
      const windows = new Map<string, PreconditioningWindow>();
      const allocations = await departureAwareOrEqualShare(
        input.siteId,
        plan.stations,
        plan.tree,
        plan.fixedKw,
        plan.previous,
        {
          replan: plan.replan,
          log,
          nowMs: plan.nowMs,
          sessionPlanKw: plan.sessionPlanKw,
          sessionPreconditioning: windows,
          reservationBoundsKw: plan.reservationBoundsKw,
          ...(plan.capacity != null
            ? { capacityReservedKw: plan.capacity.reservedKw, capacityOut: plan.capacity.out }
            : {}),
        },
      );
      // The preconditioning request rides on load management's own TxProfile: OCPP 2.1
      // only (1.6 and 2.0.1 have no such field).
      for (const [sessionId, window] of windows) {
        if (isOcpp21(ocppBySession.get(sessionId)))
          plan.sessionPreconditioning.set(sessionId, window);
      }
      return allocations;
    },
  });
}

/**
 * Current allocation of a site: its power status, its hierarchy, the power
 * kept for offline stations and for stations with an unconfirmed limit, and
 * the allocations of the others.
 *
 * A `departure_aware` site with fleet charging on follows its depot plan
 * (`departureAwareAllocation`); with it off, or when planning fails, it shares
 * power equally. `replan` (the cycle only) lets the planner bind sessions and
 * write a new plan; without it the stored plan is only read.
 */
export async function computeSiteAllocation(
  siteId: string,
  strategy: LoadAllocationStrategy,
  previous: readonly AppliedAllocation[] | null,
  options: {
    replan?: boolean;
    log?: ServiceLogger;
    nowMs?: number;
    /** ENERGY_ASSETS_ALLOW_SIMULATED of the calling process. */
    allowSimulatedEnergyAssets?: boolean;
  } = {},
): Promise<
  SiteAllocation &
    DelegatedSiteZones & { status: { totalDrawKw: number; stations: StationPowerInfo[] } }
> {
  const nowMs = options.nowMs ?? Date.now();
  const status = await getSitePowerStatus(siteId);
  const { roots: siteRoots, energyAssets } = await buildSiteHierarchyWithAssets(
    siteId,
    status.stations,
    {
      ...(options.nowMs != null ? { nowMs: options.nowMs } : {}),
      ...(options.log != null ? { log: options.log } : {}),
      allowSimulatedEnergyAssets: options.allowSimulatedEnergyAssets === true,
    },
  );
  // A panel delegated to a Local Controller is one load: the controller (safety spec 10.6).
  const zones = await readDelegatedZones(siteId, siteRoots, options.log);
  const delegated = withDelegatedZones(
    siteRoots,
    zones,
    nowMs,
    (panel) => zoneConfigOf(panel, strategy).hash,
  );
  // A lowered budget its controller has not confirmed holds every raise.
  const zoneBudgetPending = zones.some((zone) => zoneBudgetUnconfirmed(zone, previous));
  const hierarchy = delegated.roots;
  const zoneConfigs = zones.flatMap((zone) => {
    const panel = delegated.panels.get(zone.panelId);
    return panel == null ? [] : [{ zone, config: zoneConfigOf(panel, strategy) }];
  });
  const managed: StationPowerInfo[] = [];
  zoneStations(hierarchy, managed);
  // A station without an entry holds what its stored accepted profile holds
  // (one read per cycle); a failed read leaves those stations unknown.
  const withEntry = new Set((previous ?? []).map((a) => a.stationDbId));
  // A station on EVSE defaults never counts a stored station limit: the
  // method clears it, so without an entry it is unknown (reserved at its maximum).
  const withoutEntry = managed.filter((s) => !withEntry.has(s.id) && !onEvseDefaultsMethod(s));
  let storedLimits = new Map<string, StoredLimit>();
  if (withoutEntry.length > 0) {
    try {
      storedLimits = await storedLimitsOf(withoutEntry, stationRates(hierarchy), nowMs);
    } catch (err: unknown) {
      (options.log ?? logger).warn(
        { err, siteId },
        'Stored station limits not read, those stations count as unlimited',
      );
    }
  }
  const allocation = await allocateSite({
    siteId,
    strategy,
    hierarchy,
    stations: status.stations,
    previous,
    storedLimits,
    energyAssets,
    nowMs,
    replan: options.replan === true,
    holdRaises: zoneBudgetPending,
    ...(options.log != null ? { log: options.log } : {}),
  });
  return {
    status,
    ...allocation,
    zoneMembers: delegated.members,
    zoneConfigs,
    siteHierarchy: siteRoots,
    delegatedPanels: new Map(zones.map((z) => [z.panelId, z.controllerOcppId])),
  };
}
