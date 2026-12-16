// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { Sql } from 'postgres';
import type { PubSubClient } from '@evtivity/lib';
import { publishOcppCommand } from '@evtivity/lib';
import { chargingNeedsProfileId } from '@evtivity/load-rules/charging-profile-ids';
import { evMaxPowerW, requestedEnergyWh } from '@evtivity/lib/ev-charging-needs-limit';
import {
  getDefaultMaxPowerW,
  isFleetChargingEnabled,
  isIso15118Enabled,
  markSitePlanStale,
} from '@evtivity/database';
import {
  iso15118SendDecision,
  loadManagedStation,
  type Iso15118ScheduleInput,
  type Iso15118SendDecision,
} from '@evtivity/services/iso15118-send-decision';
import { sessionProfileCap } from '@evtivity/services/session-profile-cap';
import { requestLoadManagementRecompute } from '@evtivity/database';
import { createLogger } from '@evtivity/lib';

const logger = createLogger('charging-profile-computer');
import type { ChargingNeedsProfilePayload, StoredChargingNeedsProfile } from './charging-needs.js';

interface ChargingNeedsInput {
  stationUuid: string;
  stationOcppId: string;
  evseId: number;
  /** The transaction the TxProfile applies to (K15.FR.07, K01.FR.03). */
  transactionId: string;
  chargingNeeds: Record<string, unknown>;
  maxScheduleTuples?: number | null;
}

interface ChargingSchedulePeriod {
  startPeriod: number;
  limit: number;
}

/** The default number of periods when the EV sends no maxScheduleTuples. */
const DEFAULT_MAX_SCHEDULE_TUPLES = 24;

/**
 * The site of the session when the depot plan charges it: fleet charging is
 * on, the site runs enabled load management with the Departure Aware
 * strategy, and the session holds a plan entry or a scheduled departure is
 * bound to it. Null otherwise: an unplanned session keeps its ISO 15118
 * profile.
 */
export async function departurePlanSiteId(
  sql: Sql,
  stationUuid: string,
  transactionId: string,
): Promise<string | null> {
  if (!(await isFleetChargingEnabled())) return null;
  const rows = await sql`
    SELECT st.site_id FROM charging_sessions s
    JOIN charging_stations st ON st.id = s.station_id
    JOIN site_load_management slm ON slm.site_id = st.site_id
    WHERE s.station_id = ${stationUuid}
      AND s.transaction_id = ${transactionId}
      AND s.status = 'active'
      AND slm.is_enabled = true
      AND slm.strategy = 'departure_aware'
      AND (
        EXISTS (
          SELECT 1 FROM vehicle_departures d
          WHERE d.session_id = s.id AND d.status = 'scheduled'
        )
        OR EXISTS (
          SELECT 1 FROM site_charging_plans p, jsonb_array_elements(p.plan) e
          WHERE p.site_id = st.site_id
            AND jsonb_typeof(p.plan) = 'array'
            AND e->>'sessionId' = s.id
            AND NOT COALESCE((e->>'left')::boolean, false)
        )
      )
  `;
  return (rows[0]?.site_id as string | undefined) ?? null;
}

export async function computeAndSendChargingProfile(
  sql: Sql,
  pubsub: PubSubClient,
  input: ChargingNeedsInput,
  now: Date = new Date(),
): Promise<void> {
  const { stationUuid, stationOcppId, evseId, transactionId, chargingNeeds, maxScheduleTuples } =
    input;

  const [iso15118Enabled, plannedSiteId, cap] = await Promise.all([
    isIso15118Enabled(),
    departurePlanSiteId(sql, stationUuid, transactionId),
    sessionProfileCap(stationUuid, transactionId),
  ]);
  const decide = (
    current: Awaited<ReturnType<typeof sessionProfileCap>>,
    schedule?: Iso15118ScheduleInput,
  ): Iso15118SendDecision =>
    iso15118SendDecision({
      iso15118Enabled,
      transactionId,
      station: current.station,
      depotPlanned: plannedSiteId != null,
      cap: current,
      ...(schedule != null ? { schedule } : {}),
    });
  const whether = decide(cap);
  if (!whether.send) {
    if (whether.reason === 'depot_plan' && plannedSiteId != null) {
      // The depot plan sends this session's TxProfile; the needs make the next cycle plan again.
      await markSitePlanStale(plannedSiteId, 'charging_needs', undefined, {
        departureAwareOnly: true,
      });
    } else if (whether.reason === 'load_managed') {
      // The next cycle folds the EV's limit into load management's own value for the session.
      try {
        await requestLoadManagementRecompute(sql, { stationOcppId }, 'iso15118_needs');
      } catch (err: unknown) {
        logger.warn(
          { err, stationId: stationOcppId },
          'Asking load management to fold the ISO 15118 limit into its own session limit failed',
        );
      }
    }
    return;
  }

  let connectorMaxW: number | null = null;
  const connectorRows = await sql`
    SELECT max(c.max_power_kw) AS max_power_kw FROM connectors c
    JOIN evses e ON c.evse_id = e.id
    WHERE e.station_id = ${stationUuid} AND e.evse_id = ${evseId}
  `;
  if (connectorRows[0]?.max_power_kw != null) {
    connectorMaxW = Number(connectorRows[0].max_power_kw) * 1000;
  }
  const schedule: Iso15118ScheduleInput = {
    evMaxW: evMaxPowerW(chargingNeeds, await getDefaultMaxPowerW()),
    connectorMaxW,
    energyWh: requestedEnergyWh(chargingNeeds),
    departureTime:
      typeof chargingNeeds.departureTime === 'string' ? chargingNeeds.departureTime : null,
    nowMs: now.getTime(),
  };
  const decision = decide(cap, schedule);
  if (!decision.send) return;

  const profileId = chargingNeedsProfileId(stationOcppId, transactionId);
  const send = async (limit: number): Promise<void> => {
    // One period now; maxScheduleTuples (at least 1) bounds the periods.
    const periods: ChargingSchedulePeriod[] = [{ startPeriod: 0, limit }].slice(
      0,
      Math.max(1, maxScheduleTuples ?? DEFAULT_MAX_SCHEDULE_TUPLES),
    );
    const chargingSchedule = {
      id: profileId,
      // K01.FR.40: an Absolute profile carries startSchedule.
      startSchedule: now.toISOString(),
      chargingRateUnit: 'W',
      chargingSchedulePeriod: periods,
    };

    // K15.FR.07 / K17.FR.07 / K18.FR.07: a TxProfile for the transaction, with
    // one chargingSchedule (K15.FR.18).
    const payload: ChargingNeedsProfilePayload = {
      evseId,
      chargingProfile: {
        id: profileId,
        stackLevel: 1,
        chargingProfilePurpose: 'TxProfile',
        chargingProfileKind: 'Absolute',
        transactionId,
        chargingSchedule: [chargingSchedule],
      },
    };

    // Stored before the send, so the EV schedule the station reports back is
    // checked against it (K15.FR.11/12) even when the send is slow.
    const stored: StoredChargingNeedsProfile = { payload, renegotiations: 0 };
    await sql`
      UPDATE ev_charging_needs SET csms_charging_profile = ${sql.json(stored)}
      WHERE station_id = ${stationUuid} AND evse_id = ${evseId}
    `;

    // The send decision sends no TxProfile to a station load management manages (R7).
    const commandId = crypto.randomUUID();
    await publishOcppCommand(pubsub, {
      stationId: stationOcppId,
      action: 'SetChargingProfile',
      payload: payload as unknown as Record<string, unknown>,
      commandId,
      noQueue: true,
    });
  };

  await send(decision.limitW ?? 0);
}

/** Renegotiations the CSMS starts for one profile before it gives up. */
export const MAX_SCHEDULE_RENEGOTIATIONS = 1;

/**
 * Starts a renegotiation after the EV reported a schedule outside the CSMS
 * limits (K15.FR.13, K16.FR.08): sends the stored TxProfile again, which makes
 * the station renegotiate with the EV (K16.FR.01, K16.FR.02). At most
 * MAX_SCHEDULE_RENEGOTIATIONS times per profile, so an EV that keeps exceeding
 * the limit does not loop. Returns whether it sent the profile.
 */
export async function renegotiateChargingNeedsProfile(
  sql: Sql,
  pubsub: PubSubClient,
  input: { stationUuid: string; stationOcppId: string; evseId: number },
): Promise<boolean> {
  // The send decision of the first send applies again (security review
  // OO-L2): a station that load management manages now, or whose panel a
  // Local Controller took over mid-session, takes no CSMS TxProfile.
  const stationRows = await sql`
    SELECT st.circuit_id IS NOT NULL AS managed,
      COALESCE(slm.is_enabled, false) AS enabled,
      st.load_limit_method,
      EXISTS (SELECT 1 FROM panels p WHERE p.local_controller_id = st.local_controller_id)
        AS zone_member
    FROM charging_stations st
    LEFT JOIN site_load_management slm ON slm.site_id = st.site_id
    WHERE st.id = ${input.stationUuid}
    LIMIT 1
  `;
  const stationRow = stationRows[0];
  if (
    stationRow != null &&
    loadManagedStation({
      managed: stationRow.managed === true,
      loadManagementEnabled: stationRow.enabled === true,
      loadLimitMethod: (stationRow.load_limit_method as string | null) ?? null,
      ...(stationRow.zone_member === true ? { zoneMember: true } : {}),
    })
  ) {
    logger.info(
      { stationId: input.stationOcppId, evseId: input.evseId },
      'No renegotiated TxProfile for a load managed station or a Local Controller zone member',
    );
    return false;
  }
  const rows = await sql`
    UPDATE ev_charging_needs
    SET csms_charging_profile = jsonb_set(
      csms_charging_profile, '{renegotiations}',
      to_jsonb(COALESCE((csms_charging_profile->>'renegotiations')::int, 0) + 1)
    )
    WHERE station_id = ${input.stationUuid} AND evse_id = ${input.evseId}
      AND csms_charging_profile IS NOT NULL
      AND COALESCE((csms_charging_profile->>'renegotiations')::int, 0) < ${MAX_SCHEDULE_RENEGOTIATIONS}
    RETURNING csms_charging_profile
  `;
  const stored = rows[0]?.csms_charging_profile as StoredChargingNeedsProfile | undefined;
  if (stored?.payload == null) return false;
  await publishOcppCommand(pubsub, {
    stationId: input.stationOcppId,
    action: 'SetChargingProfile',
    payload: stored.payload as unknown as Record<string, unknown>,
  });
  return true;
}
