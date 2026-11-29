// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { applyStationLimitEvent, type StationLimitEvent } from '@evtivity/database';

type Json = Record<string, unknown>;

function record(value: unknown): Json | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Json)
    : null;
}

/** A phase limit as read: undefined when absent, null when not a finite limit of 0 or more. */
function finiteOrAbsent(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * The highest W limit of a schedule in kW; null for A or no readable limit
 * (counts at the rating). A 2.1 period with `limit_L2` or `limit_L3` limits
 * each phase on its own, so it counts at the sum of its phase limits.
 */
export function scheduleMaxKw(schedule: Json | null): number | null {
  if (schedule == null || schedule['chargingRateUnit'] !== 'W') return null;
  const periods = schedule['chargingSchedulePeriod'];
  if (!Array.isArray(periods) || periods.length === 0) return null;
  let max = 0;
  for (const p of periods as unknown[]) {
    const period = record(p);
    const limit = finiteOrAbsent(period?.['limit']);
    const l2 = finiteOrAbsent(period?.['limit_L2']);
    const l3 = finiteOrAbsent(period?.['limit_L3']);
    if (limit == null || l2 === null || l3 === null) return null;
    max = Math.max(max, limit + (l2 ?? 0) + (l3 ?? 0));
  }
  return max / 1000;
}

/**
 * The record event of a SetChargingProfile payload that sends a TxProfile (the
 * 2.1 form the API and the services build, or a native 1.6 one); null for any
 * other profile. A profile without a transaction id is kept under an empty one:
 * only a confirmed clear ends it.
 */
export function txProfileSendEvent(
  payload: Json,
  commandId: string,
): Extract<StationLimitEvent, { type: 'txProfileSent' }> | null {
  const v2 = record(payload['chargingProfile']);
  const v16 = record(payload['csChargingProfiles']);
  const profile = v2 ?? v16;
  if (profile == null || profile['chargingProfilePurpose'] !== 'TxProfile') return null;
  const profileId = v2 != null ? profile['id'] : profile['chargingProfileId'];
  const evseNumber = v2 != null ? payload['evseId'] : payload['connectorId'];
  if (typeof profileId !== 'number' || typeof evseNumber !== 'number') return null;
  const rawTx = profile['transactionId'];
  const transactionId =
    typeof rawTx === 'string' ? rawTx : typeof rawTx === 'number' ? String(rawTx) : '';
  const schedules = v2 != null ? profile['chargingSchedule'] : [profile['chargingSchedule']];
  let kw: number | null = 0;
  if (!Array.isArray(schedules) || schedules.length === 0) kw = null;
  else {
    for (const schedule of schedules as unknown[]) {
      const max = scheduleMaxKw(record(schedule));
      if (max == null) {
        kw = null;
        break;
      }
      kw = Math.max(kw, max);
    }
  }
  return { type: 'txProfileSent', evseNumber, profileId, transactionId, commandId, kw };
}

/**
 * Records a TxProfile send on the station's load management entry before it is
 * published (safety spec I8d). Throws when the record write fails: the caller
 * then does not send it. False for a payload that is no TxProfile.
 */
export async function recordTxProfileSend(
  sql: postgres.Sql,
  stationUuid: string,
  payload: Json,
  commandId: string,
): Promise<boolean> {
  const event = txProfileSendEvent(payload, commandId);
  if (event == null) return false;
  await applyStationLimitEvent(sql, stationUuid, event);
  return true;
}

/** `recordTxProfileSend` for a station named by its OCPP identity; false when unknown or no TxProfile. */
export async function recordTxProfileSendByIdentity(
  sql: postgres.Sql,
  stationOcppId: string,
  payload: Json,
  commandId: string,
): Promise<boolean> {
  const event = txProfileSendEvent(payload, commandId);
  if (event == null) return false;
  const rows = await sql<{ id: string }[]>`
    SELECT id FROM charging_stations WHERE station_id = ${stationOcppId}
  `;
  const stationUuid = rows[0]?.id;
  if (stationUuid == null) return false;
  await applyStationLimitEvent(sql, stationUuid, event);
  return true;
}
