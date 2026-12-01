// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { stationRates } from '@evtivity/services/load-management-send';
import { storedLimitsOf, allocateSite } from '@evtivity/services/load-management-site-allocation';
import { parseAppliedAllocations } from '@evtivity/services/load-limit-records';
import { runSiteLoadManagement } from '@evtivity/services/load-management.service';
import { stopSessionsForFloors } from '@evtivity/services/load-management-session-stops';
import {
  type HierarchyNode,
  type StationPowerInfo,
} from '@evtivity/services/load-management-model';
import { runWithLoadManagementFence } from '@evtivity/database/src/lib/load-management-fence.js';
import { keepFloors, recordCycleReads, type ModelStation } from './station-physics.js';
import { SITE_ID, siteTree, stationStatus, type SiteSpec, type SolarState } from './site-model.js';
import { applyEvent } from './harness-answers.js';
import { type Harness } from './harness.js';

// One load management cycle of the harness and the records it starts from.

/** The station status and tree of a cycle, assembled from the models. */
export function cycleView(
  spec: SiteSpec,
  models: readonly ModelStation[],
  solar: SolarState,
  nowMs: number,
): { stations: StationPowerInfo[]; roots: HierarchyNode[]; energyAssets: 'read' | 'unknown' } {
  const stations = models.map((m) => stationStatus(m, nowMs));
  const { roots, energyAssets } = siteTree(spec, stations, solar, nowMs);
  return { stations, roots, energyAssets };
}

/**
 * The stored accepted load management profiles (base and credit) of each
 * station without a record, read the way the cycle reads them.
 */
export function storedProfiles(
  h: Harness,
  roots: readonly HierarchyNode[],
  stations: readonly StationPowerInfo[],
  nowMs: number,
): ReturnType<typeof storedLimitsOf> {
  const entries = parseAppliedAllocations(h.row.appliedAllocations) ?? [];
  const withEntry = new Set(entries.map((e) => e.stationDbId));
  return storedLimitsOf(
    stations.filter((s) => !withEntry.has(s.id)),
    stationRates(roots),
    nowMs,
  );
}

/**
 * One load management cycle of the model site, the real per-site cycle, run
 * by a worker holding `fence` (its lease ends when `signal` aborts).
 */
export async function runCycle(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
  fence: { fence: number; signal: AbortSignal },
): Promise<void> {
  const nowMs = Date.now();
  const log = {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  };
  const site = {
    siteId: SITE_ID,
    strategy: spec.strategy,
    appliedAllocations: h.row.appliedAllocations,
    appliedAt: h.row.appliedAt,
  };
  await runWithLoadManagementFence({ siteId: SITE_ID, ...fence }, () =>
    runSiteLoadManagement(site, log, {
      allocate: async (previous) => {
        // A station that ignores a 0 A pause keeps every car the cycle sees charging at 6 A.
        for (const m of h.models) keepFloors(m);
        const view = cycleView(spec, h.models, solar, nowMs);
        for (const m of h.models) {
          recordCycleReads(m, nowMs);
          // The CSMS reads a car that ignores its pause now, at its 6 A (R2).
          for (const car of m.cars.values()) {
            if (car.keepsFloor === true) car.floorReadCycle ??= h.cyclesStarted;
          }
        }
        const allocation = await allocateSite({
          siteId: SITE_ID,
          strategy: spec.strategy,
          hierarchy: view.roots,
          stations: view.stations,
          previous,
          storedLimits: await storedProfiles(h, view.roots, view.stations, nowMs),
          energyAssets: view.energyAssets,
          nowMs,
        });
        return { status: { totalDrawKw: 0, stations: view.stations }, ...allocation };
      },
      planOwnedSessions: () => Promise.resolve(new Set()),
      // The unavoidable breach the cycle records (I1): checked against the harness at the read.
      recordBreach: (nodes) => {
        for (const node of nodes) h.recordedBreaches.add(node.nodeId);
        return Promise.resolve();
      },
      stopSessions: async (choices) => {
        const { replies } = await stopSessionsForFloors(choices, log, sessionStopPorts(h));
        await Promise.all(replies);
      },
      clearProfiles: () => Promise.resolve(true),
      planProfiles: () => Promise.resolve(),
      isEnabled: () => Promise.resolve(h.row.enabled),
      now: () => new Date(),
      creditProfileIds: (stationDbIds, since) =>
        Promise.resolve(
          new Map(
            stationDbIds.map((id) => [
              id,
              [
                ...new Set(
                  (h.loggedCreditIds.get(id) ?? [])
                    .filter((e) => e.atMs >= since.getTime())
                    .map((e) => e.id),
                ),
              ],
            ]),
          ),
        ),
    }),
  );
}

/**
 * D6 stops on the model: recorded through the database event writer, then
 * published through the same checks as every other command (no stop to a held
 * or unbounded station), once per session; the station ends the transaction.
 */
function sessionStopPorts(h: Harness): Parameters<typeof stopSessionsForFloors>[2] {
  return {
    record: (stationDbId, event) => {
      const model = h.models.find((m) => m.id === stationDbId);
      return Promise.resolve(model != null && applyEvent(h, model, event));
    },
    audit: () => Promise.resolve(),
    send: (choice) => {
      const model = h.models.find((m) => m.id === choice.stationDbId);
      if (h.stoppedTransactions.has(choice.transactionId)) {
        h.violations.push(`D6 ${choice.stationId}: a second stop of ${choice.transactionId}`);
      }
      h.stoppedTransactions.add(choice.transactionId);
      h.publish({
        stationId: choice.stationId,
        action: 'RequestStopTransaction',
        payload: { transactionId: choice.transactionId },
      });
      if (model == null || !model.online) return Promise.resolve('not_sent' as const);
      for (const [evse, car] of model.cars) {
        if (car.transactionId !== choice.transactionId) continue;
        model.cars.delete(evse);
        model.profiles = model.profiles.filter((p) => p.transactionId !== car.transactionId);
      }
      return Promise.resolve('accepted' as const);
    },
  };
}

/** The solar the transformer gets now: what the last fresh reading reported, else none. */
export function solarKw(solar: SolarState, nowMs: number): number {
  return solar.freshUntilMs != null && solar.freshUntilMs > nowMs ? solar.creditKw : 0;
}
