// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  client,
  db,
  chargingSessions,
  evChargingNeeds,
  evses,
  isIso15118Enabled,
} from '@evtivity/database';
import { and, desc, eq } from 'drizzle-orm';
import {
  iso15118SendDecision,
  type TxProfileStation,
} from '@evtivity/services/iso15118-send-decision';

interface SchedulePeriod {
  startPeriod: number;
  limit: number;
}

interface Schedule {
  chargingRateUnit?: string;
  startSchedule?: string;
  chargingSchedulePeriod?: SchedulePeriod[];
}

/** The SetChargingProfile payload the CSMS sent for an EVSE's charging needs. */
export interface ChargingNeedsProfilePayload {
  evseId: number;
  chargingProfile: {
    id: number;
    stackLevel: number;
    chargingProfilePurpose: string;
    chargingProfileKind: string;
    transactionId: string;
    chargingSchedule: Schedule[];
  };
}

/** What `ev_charging_needs.csms_charging_profile` holds. */
export interface StoredChargingNeedsProfile {
  payload: ChargingNeedsProfilePayload;
  /** Renegotiations the CSMS started for this profile after a rejected EV schedule. */
  renegotiations: number;
}

// Rounding slack when comparing limits (W or A).
const LIMIT_EPSILON = 0.001;

function periodsOf(schedule: Schedule | undefined): SchedulePeriod[] {
  const periods = Array.isArray(schedule?.chargingSchedulePeriod)
    ? schedule.chargingSchedulePeriod
    : [];
  return periods
    .filter((p) => typeof p.startPeriod === 'number' && typeof p.limit === 'number')
    .sort((a, b) => a.startPeriod - b.startPeriod);
}

/** The limit of the period active at `t` (ms), or null before the first period. */
function limitAt(periods: SchedulePeriod[], startMs: number, t: number): number | null {
  let limit: number | null = null;
  for (const p of periods) {
    if (startMs + p.startPeriod * 1000 <= t) limit = p.limit;
    else break;
  }
  return limit;
}

/**
 * Whether the EV's charging schedule (NotifyEVChargingSchedule, periods
 * relative to `timeBase`) stays within the CSMS schedule it was given, at
 * every point where either schedule changes (K15.FR.11/12, K16.FR.06/07).
 * Null when nothing was compared: no CSMS schedule, unreadable times, or different rate
 * units, which need the EV's voltage and phases (the station checked them, K15.FR.09).
 */
export function evScheduleWithinLimits(
  timeBase: string,
  evSchedule: unknown,
  csms: ChargingNeedsProfilePayload,
): boolean | null {
  const ev = evSchedule as Schedule | undefined;
  const csmsSchedule = csms.chargingProfile.chargingSchedule[0];
  if (csmsSchedule == null) return null;
  if (ev?.chargingRateUnit != null && ev.chargingRateUnit !== csmsSchedule.chargingRateUnit) {
    return null;
  }
  const evStart = new Date(timeBase).getTime();
  const csmsStart = new Date(csmsSchedule.startSchedule ?? timeBase).getTime();
  if (!Number.isFinite(evStart) || !Number.isFinite(csmsStart)) return null;
  const evPeriods = periodsOf(ev);
  const csmsPeriods = periodsOf(csmsSchedule);
  const points = [
    ...evPeriods.map((p) => evStart + p.startPeriod * 1000),
    ...csmsPeriods.map((p) => csmsStart + p.startPeriod * 1000),
  ];
  for (const t of points) {
    const evLimit = limitAt(evPeriods, evStart, t);
    const csmsLimit = limitAt(csmsPeriods, csmsStart, t);
    if (evLimit == null || csmsLimit == null) continue;
    if (evLimit > csmsLimit + LIMIT_EPSILON) return false;
  }
  return true;
}

/** The profile the CSMS sent for an EVSE's current charging needs, or null. */
export async function loadChargingNeedsProfile(
  stationDbId: string,
  evseId: number,
): Promise<StoredChargingNeedsProfile | null> {
  const [row] = await db
    .select({ profile: evChargingNeeds.csmsChargingProfile })
    .from(evChargingNeeds)
    .where(and(eq(evChargingNeeds.stationId, stationDbId), eq(evChargingNeeds.evseId, evseId)))
    .limit(1);
  const profile = row?.profile as StoredChargingNeedsProfile | null | undefined;
  return profile?.payload != null ? profile : null;
}

/**
 * The transactionId of the active session on an EVSE, or null. The TxProfile
 * the CSMS answers charging needs with names it (K15.FR.07, K01.FR.03).
 */
export async function findActiveTransactionId(
  stationDbId: string,
  evseId: number,
): Promise<string | null> {
  const [row] = await db
    .select({ transactionId: chargingSessions.transactionId })
    .from(chargingSessions)
    .innerJoin(evses, eq(evses.id, chargingSessions.evseId))
    .where(
      and(
        eq(chargingSessions.stationId, stationDbId),
        eq(evses.evseId, evseId),
        eq(chargingSessions.status, 'active'),
      ),
    )
    .orderBy(desc(chargingSessions.startedAt))
    .limit(1);
  return row?.transactionId ?? null;
}

/**
 * The transaction the CSMS computes an ISO 15118 schedule for, or null when it
 * will not send one (`iso15118SendDecision`). Scheduled and dynamic control get
 * the same TxProfile (K17.FR.19, K19.FR.07).
 */
export async function scheduledChargingTransaction(
  stationDbId: string | null,
  evseId: number,
): Promise<string | null> {
  if (stationDbId == null) return null;
  const [iso15118Enabled, station, transactionId] = await Promise.all([
    isIso15118Enabled(),
    readTxProfileStation(stationDbId),
    findActiveTransactionId(stationDbId, evseId),
  ]);
  const decision = iso15118SendDecision({ iso15118Enabled, transactionId, station });
  return decision.send ? decision.transactionId : null;
}

/** The station as load management knows it, for the TxProfile send decision. */
export async function readTxProfileStation(stationDbId: string): Promise<TxProfileStation | null> {
  const rows = await client`
    SELECT st.circuit_id IS NOT NULL AS managed,
      COALESCE(slm.is_enabled, false) AS enabled,
      st.load_limit_method,
      EXISTS (SELECT 1 FROM panels p WHERE p.local_controller_id = st.local_controller_id)
        AS zone_member
    FROM charging_stations st
    LEFT JOIN site_load_management slm ON slm.site_id = st.site_id
    WHERE st.id = ${stationDbId}
    LIMIT 1
  `;
  const row = rows[0];
  if (row == null) return null;
  return {
    managed: row.managed === true,
    loadManagementEnabled: row.enabled === true,
    loadLimitMethod: (row.load_limit_method as string | null) ?? null,
    ...(row.zone_member === true ? { zoneMember: true } : {}),
  };
}
