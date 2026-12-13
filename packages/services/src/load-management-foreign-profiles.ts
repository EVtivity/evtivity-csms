// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, desc, inArray, sql } from 'drizzle-orm';
import { db, chargingProfiles, stationLimitChecks } from '@evtivity/database';
import {
  knownProfileOf,
  type KnownProfile,
  type LimitCheckStep,
} from '@evtivity/lib/charging-limit-check';
import type { LoadLimitMethod } from '@evtivity/load-rules/load-allocation';
import { loadManagementDefaultProfileId } from '@evtivity/load-rules/charging-profile-ids';

/**
 * The ids of the TxDefaultProfiles load management sends a station: one per
 * EVSE (`loadManagementDefaultProfileId` of the station's profile id).
 */
export function ownDefaultProfileIds(
  stationProfileId: number,
  evseNumbers: readonly number[],
): Set<number> {
  const ids = new Set<number>();
  for (const n of evseNumbers) {
    const id = loadManagementDefaultProfileId(stationProfileId, n);
    if (id != null) ids.add(id);
  }
  return ids;
}

/**
 * True when a profile EVtivity knows the station holds, not one of load
 * management's own (`ownIds`, the exact ids it sends the station), can hold
 * an EVSE above the limit the method sets: on EVSE Default Limits a
 * TxDefaultProfile at the method's stack level or above wins over load
 * management's default. On the Whole-Station Limit the station limit caps
 * every TxDefaultProfile.
 */
export function foreignProfileUnbinds(
  profiles: readonly Pick<KnownProfile, 'id' | 'purpose' | 'stackLevel'>[],
  method: LoadLimitMethod | null,
  ownIds: ReadonlySet<number>,
): boolean {
  if (method !== 'evse_defaults_l1' && method !== 'evse_defaults_l0') return false;
  const level = method === 'evse_defaults_l1' ? 1 : 0;
  return profiles.some(
    (p) =>
      p.purpose === 'TxDefaultProfile' &&
      p.stackLevel >= level &&
      (p.id == null || !ownIds.has(p.id)),
  );
}

/** True when the latest Charging Limit Check run found a limit EVtivity did not set (1.6 composite gate). */
export function checkFoundForeignLimit(steps: unknown): boolean {
  if (!Array.isArray(steps)) return false;
  const profiles = (steps as LimitCheckStep[]).find((s) => s.id === 'profiles');
  return (profiles?.conflicts ?? []).some((c) => c.source === 'composite');
}

/**
 * The stations EVtivity knows hold a charging profile load management does not
 * bound: a stored copy (`charging_profiles`: the station's own report, or a
 * copy of an earlier send) that `foreignProfileUnbinds`, or a profile set
 * outside EVtivity that the latest Charging Limit Check run found (an OCPP 1.6
 * composite that differs from the known profiles). Nothing watches for such a
 * profile between reports and check runs; the counting rule (a limit at least
 * at the EVSE's reading) bounds what goes unseen.
 */
export async function foreignProfileStationIds(
  stations: readonly {
    id: string;
    limitMethod: LoadLimitMethod | null;
    ownProfileIds: ReadonlySet<number>;
  }[],
): Promise<Set<string>> {
  const found = new Set<string>();
  if (stations.length === 0) return found;
  const ids = stations.map((s) => s.id);
  const byId = new Map(stations.map((s) => [s.id, s]));
  const [profileRows, checkRows] = await Promise.all([
    db
      .select({
        stationId: chargingProfiles.stationId,
        evseId: chargingProfiles.evseId,
        source: chargingProfiles.source,
        profileData: chargingProfiles.profileData,
      })
      .from(chargingProfiles)
      .where(
        and(
          inArray(chargingProfiles.stationId, ids),
          // A station report holds a list of profiles, a copy of a send one profile.
          sql`(${chargingProfiles.profileData} @> '[{"chargingProfilePurpose": "TxDefaultProfile"}]'::jsonb
            OR ${chargingProfiles.profileData} ->> 'chargingProfilePurpose' = 'TxDefaultProfile')`,
        ),
      ),
    db
      .select({ stationId: stationLimitChecks.stationId, steps: stationLimitChecks.steps })
      .from(stationLimitChecks)
      .where(inArray(stationLimitChecks.stationId, ids))
      .orderBy(desc(stationLimitChecks.startedAt), desc(stationLimitChecks.id)),
  ]);
  const known = new Map<string, KnownProfile[]>();
  for (const row of profileRows) {
    const raw = row.profileData;
    const list = Array.isArray(raw) ? (raw as unknown[]) : [raw];
    for (const p of list) {
      if (p == null || typeof p !== 'object') continue;
      const profile = knownProfileOf(p as Record<string, unknown>, row.evseId, row.source);
      known.set(row.stationId, [...(known.get(row.stationId) ?? []), profile]);
    }
  }
  for (const [stationId, profiles] of known) {
    const station = byId.get(stationId);
    if (
      station != null &&
      foreignProfileUnbinds(profiles, station.limitMethod, station.ownProfileIds)
    ) {
      found.add(stationId);
    }
  }
  // Only the latest run of each station counts: a later run that found nothing ends it.
  const latest = new Set<string>();
  for (const row of checkRows) {
    if (latest.has(row.stationId)) continue;
    latest.add(row.stationId);
    if (checkFoundForeignLimit(row.steps)) found.add(row.stationId);
  }
  return found;
}
