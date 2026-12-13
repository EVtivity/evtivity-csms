// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Plan TxProfiles of a depot site. A load-managed station takes one TxProfile per
// session, load management's own, so the depot plan sends none: these functions
// only clear the plan TxProfiles a station may still hold from before.

import {
  getSitePlan,
  isOperatorStation,
  listPlanSessions,
  patchSitePlanEntries,
  db,
  chargingStations,
  type PlanSessionRow,
} from '@evtivity/database';
import { and, inArray } from 'drizzle-orm';
import { publishOcppCommand } from '@evtivity/lib';
import type { PubSubClient, ServiceLogger } from '@evtivity/lib';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { type StationPowerInfo } from '@evtivity/load-rules/load-management-model';
import { heldForLimitCheck } from '@evtivity/load-rules/load-limit-reservations';
import {
  type PlanProfileState,
  type StoredPlanEntry,
  parseStoredEntries,
} from './charging-plan-stored.js';

/** A profile the station may still hold (not cleared, and once sent). */
function liveProfile(profile: PlanProfileState | undefined): profile is PlanProfileState {
  return profile != null && profile.state !== 'cleared' && profile.state !== 'not_sent';
}

/**
 * Clears the TxProfiles of the given plan entries once: each entry is marked
 * `cleared` first (P4), then a ClearChargingProfile by the profile id goes out
 * (queued for an offline station, like every clear). A session that already
 * ended needs no clear: its TxProfile ended with the transaction. A failed
 * publish puts the state back, so the next cycle clears again.
 */
async function clearPlanProfiles(
  siteId: string,
  entries: readonly StoredPlanEntry[],
  sessions: readonly PlanSessionRow[],
  stations: ReadonlyMap<string, string>,
  log: ServiceLogger,
  pubsub: PubSubClient,
  nowMs: number,
): Promise<number> {
  const due = entries.filter((e) => liveProfile(e.profile));
  if (due.length === 0) return 0;
  const active = new Set(sessions.map((se) => se.id));
  const clearedAt = new Date(nowMs).toISOString();
  await patchSitePlanEntries(
    siteId,
    due.map((e) => ({
      sessionId: e.sessionId,
      patch: { profile: { ...e.profile, state: 'cleared', clearedAt } },
    })),
  );
  let cleared = 0;
  const failed: StoredPlanEntry[] = [];
  for (const entry of due) {
    const stationOcppId = stations.get(entry.stationDbId);
    if (!active.has(entry.sessionId) || stationOcppId == null || entry.profile == null) continue;
    try {
      await publishOcppCommand(pubsub, {
        stationId: stationOcppId,
        action: 'ClearChargingProfile',
        payload: { chargingProfileId: entry.profile.id },
      });
      cleared += 1;
    } catch (err: unknown) {
      log.warn(
        { err, siteId, stationId: stationOcppId, sessionId: entry.sessionId },
        'Plan profile not cleared, the next cycle clears it again',
      );
      failed.push(entry);
    }
  }
  if (failed.length > 0) {
    try {
      await patchSitePlanEntries(
        siteId,
        failed.map((e) => ({
          sessionId: e.sessionId,
          patch: { profile: e.profile as unknown as Record<string, unknown> },
        })),
      );
    } catch (err: unknown) {
      log.warn({ err, siteId }, 'Plan profile state not restored after a failed clear');
    }
  }
  return cleared;
}

export interface PlanClearContext {
  siteId: string;
  stations: StationPowerInfo[];
  log: ServiceLogger;
  nowMs?: number;
  pubsub?: PubSubClient;
}

/** Stations a Charging Limit Check holds: sent no plan profile clear. */
function limitCheckHeldIds(stations: readonly StationPowerInfo[]): Set<string> {
  return new Set(stations.filter((st) => heldForLimitCheck(st)).map((st) => st.id));
}

/**
 * Clears every plan TxProfile a site's stations may still hold, never to a
 * station a Charging Limit Check holds. A load-managed station takes one
 * TxProfile per session, load management's own (K01.FR.06): the depot plan
 * sends none, its slot power goes into the session's EVSE limit or connector
 * default. Returns the number of clears sent.
 */
export async function clearDepotPlanProfiles(ctx: PlanClearContext): Promise<number> {
  const stored = await getSitePlan(ctx.siteId);
  const entries = parseStoredEntries(stored?.plan);
  if (!entries.some((e) => liveProfile(e.profile))) return 0;
  const sessions = await listPlanSessions(ctx.stations.map((st) => st.id));
  const held = limitCheckHeldIds(ctx.stations);
  return clearPlanProfiles(
    ctx.siteId,
    entries.filter((e) => !held.has(e.stationDbId)),
    sessions,
    new Map(ctx.stations.map((st) => [st.id, st.stationId])),
    ctx.log,
    ctx.pubsub ?? getPubSub(),
    ctx.nowMs ?? Date.now(),
  );
}

/**
 * Clears every live plan TxProfile of a site whose load management was turned
 * off: no cycle runs for it any more, so nothing else would. Returns the number
 * of clears sent.
 */
export async function clearSitePlanProfiles(
  siteId: string,
  log: ServiceLogger,
  options: { pubsub?: PubSubClient; nowMs?: number } = {},
): Promise<number> {
  const stored = await getSitePlan(siteId);
  const entries = parseStoredEntries(stored?.plan);
  const due = entries.filter((e) => liveProfile(e.profile));
  if (due.length === 0) return 0;
  const stationDbIds = [...new Set(due.map((e) => e.stationDbId))];
  const [stations, sessions] = await Promise.all([
    db
      .select({ id: chargingStations.id, stationId: chargingStations.stationId })
      .from(chargingStations)
      .where(and(inArray(chargingStations.id, stationDbIds), isOperatorStation())),
    listPlanSessions(stationDbIds),
  ]);
  return clearPlanProfiles(
    siteId,
    entries,
    sessions,
    new Map(stations.map((st) => [st.id, st.stationId])),
    log,
    options.pubsub ?? getPubSub(),
    options.nowMs ?? Date.now(),
  );
}

/**
 * The sessions whose station may still hold a plan TxProfile from before: its
 * clear is still due, and an EVSE limit sent with the same id would be
 * cleared with it. Load management sends every other session its own.
 */
export async function planOwnedSessionIds(siteId: string): Promise<Set<string>> {
  const stored = await getSitePlan(siteId);
  return new Set(
    parseStoredEntries(stored?.plan)
      .filter((e) => liveProfile(e.profile))
      .map((e) => e.sessionId),
  );
}
