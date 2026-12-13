// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { PreconditioningWindow } from './charging-plan-stored.js';
import { type AppliedAllocation } from '@evtivity/load-rules/load-limit-records';
import type { ServiceLogger } from '@evtivity/lib';
import type {
  StationPowerInfo,
  HierarchyNode,
  AllocationResult,
} from '@evtivity/load-rules/load-management-model';
import { computeHierarchicalAllocation } from '@evtivity/load-rules/load-management-rules';

/**
 * The sessions whose station may still hold a plan TxProfile (`planOwnedSessionIds`),
 * so the cycle sends them no EVSE limit until its clear (the plan profile has the same id).
 * Empty when nothing per EVSE is due; null when the plan could not be read:
 * no EVSE limit goes out this cycle and the station limit holds.
 */
export async function planOwnedSessions(
  siteId: string,
  due: boolean,
  log: ServiceLogger,
): Promise<Set<string> | null> {
  if (!due) return new Set();
  try {
    // Loaded on use: the planner module imports this one.
    const { planOwnedSessionIds } = await import('./charging-plan-dispatch.js');
    return await planOwnedSessionIds(siteId);
  } catch (err: unknown) {
    log.warn({ err, siteId }, 'Depot plan not read, no EVSE limit sent this cycle');
    return null;
  }
}

export async function departureAwareOrEqualShare(
  siteId: string,
  stations: StationPowerInfo[],
  hierarchy: HierarchyNode[],
  reservedKw: Map<string, number>,
  previous: readonly AppliedAllocation[] | null,
  options: {
    replan: boolean;
    log: ServiceLogger;
    nowMs?: number;
    sessionPlanKw?: Map<string, number>;
    sessionPreconditioning?: Map<string, PreconditioningWindow>;
    /** D10a: the capacity view's fixed loads; its allocation is pushed into `capacityOut`. */
    capacityReservedKw?: Map<string, number>;
    capacityOut?: AllocationResult[];
    /** LM-L2: the reservations without live draws, for the plan's capacity return check. */
    reservationBoundsKw?: ReadonlyMap<string, number>;
  },
): Promise<AllocationResult[]> {
  try {
    // Loaded on use: the planner module imports this one.
    const { departureAwareAllocation } = await import('./charging-plan.service.js');
    const planned = await departureAwareAllocation({
      siteId,
      hierarchy,
      stations,
      reservedKw,
      previous,
      replan: options.replan,
      log: options.log,
      ...(options.nowMs != null ? { nowMs: options.nowMs } : {}),
      ...(options.sessionPlanKw != null ? { sessionPlanKw: options.sessionPlanKw } : {}),
      ...(options.sessionPreconditioning != null
        ? { sessionPreconditioning: options.sessionPreconditioning }
        : {}),
      ...(options.capacityReservedKw != null && options.capacityOut != null
        ? { capacityReservedKw: options.capacityReservedKw, capacityOut: options.capacityOut }
        : {}),
      ...(options.reservationBoundsKw != null
        ? { reservationBoundsKw: options.reservationBoundsKw }
        : {}),
    });
    if (planned != null) return planned;
  } catch (err: unknown) {
    options.log.error({ err, siteId }, 'Depot charging plan failed, sharing power equally');
  }
  if (options.capacityReservedKw != null && options.capacityOut != null) {
    options.capacityOut.length = 0;
    options.capacityOut.push(
      ...computeHierarchicalAllocation(hierarchy, 'equal_share', options.capacityReservedKw),
    );
  }
  return computeHierarchicalAllocation(hierarchy, 'equal_share', reservedKw);
}

/**
 * Clears the depot plan TxProfiles a site's stations may still hold from
 * before: the plan sends none (one TxProfile per session, load management's
 * own). Fail-open: the next cycle tries again, and a TxProfile ends with its
 * transaction anyway.
 */
export async function clearHeldPlanProfiles(
  siteId: string,
  stations: StationPowerInfo[],
  log: ServiceLogger,
): Promise<void> {
  try {
    const { clearDepotPlanProfiles } = await import('./charging-plan-dispatch.js');
    await clearDepotPlanProfiles({ siteId, stations, log });
  } catch (err: unknown) {
    log.warn({ err, siteId }, 'Depot plan profiles not cleared, the next cycle tries again');
  }
}

/**
 * Load management turned off at a site: clears the plan TxProfiles its
 * stations may still hold. Fail-open: a TxProfile ends with its transaction.
 */
export async function clearPlanProfilesOnDisable(
  siteId: string,
  log: ServiceLogger,
): Promise<void> {
  try {
    const { clearSitePlanProfiles } = await import('./charging-plan-dispatch.js');
    await clearSitePlanProfiles(siteId, log);
  } catch (err: unknown) {
    log.warn(
      { err, siteId },
      'Depot plan profiles not cleared after load management was turned off',
    );
  }
}
