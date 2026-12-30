// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { OPEN_RESERVATION_STATUSES } from '@evtivity/lib/record-status';
import { OCPP_VERSION_MISMATCH } from '@evtivity/lib';
import type { DomainEvent } from '@evtivity/lib';
import {
  eventTimeAtMostNow,
  getReservationSettings,
  toDateOrNull,
  writeReservationAudit,
} from '@evtivity/database';
import type { RawTimestamp } from '@evtivity/database';
import { withPaymentActor } from '@evtivity/payments';
import { refreshFleetReservationStatuses } from '@evtivity/services/fleet-reservation-status';
import { applyReservationCancellation } from '@evtivity/services/reservation-cancel';
import type { ReservationCancelReason } from '@evtivity/services/reservation-cancel';
import {
  cancelHoldsForStationOutage,
  expireStationReportedReservation,
} from '@evtivity/services/reservation-expiry';
import type { ReservationExpiryDeps } from '@evtivity/services/reservation-expiry';
import {
  cancelReasonNoticeFlags,
  notifyReservationDriver,
} from '@evtivity/services/reservation-notify';
import {
  publishCancelReservation,
  reserveNowMatchesStoredHold,
  resendStoredHold,
} from '@evtivity/services/reservation.service';
import type { ProjectionDeps } from './projection-support/context.js';
import type { ProjectionAttempt } from './projection-retry.js';
import { ALL_TEMPLATES_DIRS } from './notification-dispatcher.js';

/**
 * The reservation projections of the OCPP process (v0.1.45 G5, G9, G12, G13,
 * G16, G17): the ReserveNow answer, the station's ReservationStatusUpdate, a
 * station outage during a hold, and the session link at Started and Ended.
 * Every reservation write of the OCPP process lives here or in the shared
 * services it calls (`@evtivity/services/reservation-*`), which audit, publish
 * `reservation.changed` and notify the driver once per winning change.
 */

/** The shared reservation services' dependencies, from the projection deps. */
function expiryDeps(deps: ProjectionDeps): ReservationExpiryDeps {
  return {
    pubsub: deps.pubsub,
    payments: withPaymentActor(deps.payments, {
      actor: 'ocpp',
      actorLabel: 'reservation-projection',
    }),
    logger: deps.logger,
    templatesDirs: ALL_TEMPLATES_DIRS,
  };
}

function noticeOptions(deps: ProjectionDeps) {
  return { pubsub: deps.pubsub, templatesDirs: ALL_TEMPLATES_DIRS, logger: deps.logger };
}

/** The OCPP reservation id of a ReserveNow request (2.1 `id`, 1.6 `reservationId`). */
function reserveNowOcppId(request: Record<string, unknown>): number | null {
  if (typeof request['id'] === 'number') return request['id'];
  if (typeof request['reservationId'] === 'number') return request['reservationId'];
  return null;
}

// Raw rows: timestamps arrive as postgres text (database.md).
type UnackedHoldRow = {
  id: string;
  driver_id: string | null;
  expires_at: RawTimestamp;
};

/**
 * `command.ReserveNow`: the station's answer to a ReserveNow (G5, G17).
 * Accepted records `station_ack_at` on the live hold that has none, so the
 * no-show fee can apply. Any other answer cancels the hold as system, but
 * only a hold the station never accepted: an edit re-sent with the same id
 * that the station refuses keeps its earlier hold. A refusal its caller handles
 * (`callerSettles`: an edit or a move that asks the station first) cancels
 * nothing either: the reservation stays as it was. Its Accepted is not compared
 * with the stored hold, since the change is stored only behind it. The cancel writes the
 * `station_rejected` audit row and the `reservation.changed` SSE, and the
 * driver is told (no fee).
 *
 * A ReserveNow the OCPP server refused for the station's OCPP version (2.0.1)
 * never reached the station: the event carries `code: OCPP_VERSION_MISMATCH`
 * and the error, and the hold is cancelled the same way, with the reason as
 * the note.
 *
 * The worker builds the payload in the 2.1 shape and the command listener
 * translates it to 1.6 on the wire; the event keeps the 2.1 form, so `id` is
 * the OCPP reservation id.
 */
export async function projectReserveNowResult(
  deps: ProjectionDeps,
  event: DomainEvent,
): Promise<void> {
  const { sql, logger, lookups } = deps;
  const request = event.payload.request as Record<string, unknown>;
  const response = event.payload.response as Record<string, unknown> | undefined;
  const status = response != null ? (response['status'] as string | undefined) : undefined;
  const refusal =
    event.payload.code === OCPP_VERSION_MISMATCH && typeof event.payload.error === 'string'
      ? event.payload.error
      : null;
  if (status == null && refusal == null) return;
  const reservationOcppId = reserveNowOcppId(request);
  if (reservationOcppId == null) return;
  const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
  if (stationUuid == null) return;

  if (status === 'Accepted') {
    const acked = await sql<Array<{ id: string }>>`
      UPDATE reservations SET station_ack_at = now(), updated_at = now()
      WHERE station_id = ${stationUuid} AND reservation_id = ${reservationOcppId}
        AND status = 'active' AND station_ack_at IS NULL
      RETURNING id
    `;
    // An edit that asks first stores its values only after this answer, and tells the station
    // itself what is stored when it does not (`callerSettles`).
    if (acked.length > 0 || event.payload.callerSettles === true) return;
    // An accepted hold answering again: an edit re-send. A late Accepted of an
    // edit the database already rolled back leaves the station holding the
    // edit's values, so it gets the stored ones again (the create path's G3).
    const [held] = await sql<Array<{ id: string }>>`
      SELECT id FROM reservations
      WHERE station_id = ${stationUuid} AND reservation_id = ${reservationOcppId}
        AND status = 'active' AND station_ack_at IS NOT NULL
      LIMIT 1
    `;
    if (held != null && !(await reserveNowMatchesStoredHold(held.id, request))) {
      await resendStoredHold(held.id, {
        stationDbId: stationUuid,
        stationOcppId: event.aggregateId,
        cause: 'a late Accepted of an edit the database rolled back',
        pubsub: deps.pubsub,
        logger,
      });
    }
    return;
  }
  if (event.payload.callerSettles === true) return;

  const [row] = await sql<UnackedHoldRow[]>`
    SELECT id, driver_id, expires_at FROM reservations
    WHERE station_id = ${stationUuid} AND reservation_id = ${reservationOcppId}
      AND status IN ${sql([...OPEN_RESERVATION_STATUSES])} AND station_ack_at IS NULL
    LIMIT 1
  `;
  if (row == null) return;
  const reason: ReservationCancelReason =
    status === 'Occupied' ? 'station_rejected_occupied' : 'station_rejected_other';
  const result = await applyReservationCancellation({
    reservationDbId: row.id,
    siteId: await lookups.resolveSiteId(stationUuid),
    driverId: row.driver_id,
    actor: 'system',
    reason,
    auditAction: 'station_rejected',
    ...(refusal != null ? { note: refusal } : {}),
    chargeFee: false,
    pubsub: deps.pubsub,
    logger,
  });
  if (!result.cancelled) return;
  logger.warn(
    { stationId: event.aggregateId, reservationOcppId, status, refusal, cancelReason: reason },
    refusal != null
      ? 'ReserveNow refused for the station OCPP version; reservation cancelled'
      : 'Station rejected ReserveNow; reservation cancelled',
  );
  await notifyReservationDriver(
    'reservation.Cancelled',
    {
      reservationDbId: row.id,
      reservationOcppId,
      stationOcppId: event.aggregateId,
      driverId: row.driver_id,
      expiresAt: toDateOrNull(row.expires_at),
    },
    { cancellationFeeFormatted: '', ...cancelReasonNoticeFlags(reason) },
    noticeOptions(deps),
  );
}

/**
 * `ocpp.ReservationStatusUpdate` (G9). `Expired`: the shared expiry of the
 * reporting station's live hold, never an `in_use` one, with the no-show fee
 * and the driver notice once. `Removed`: a system cancel of the reporting
 * station's hold (`system_cleanup`, no fee) and the driver notice.
 */
export async function projectReservationStatusUpdate(
  deps: ProjectionDeps,
  event: DomainEvent,
): Promise<void> {
  const { sql, logger, lookups } = deps;
  const reservationOcppId = event.payload.reservationId as number;
  const updateStatus = event.payload.reservationUpdateStatus as string;
  if (updateStatus !== 'Expired' && updateStatus !== 'Removed') return;
  const stationUuid = await lookups.resolveStationUuid(event.aggregateId);
  if (stationUuid == null) return;

  if (updateStatus === 'Expired') {
    await expireStationReportedReservation(expiryDeps(deps), { stationUuid, reservationOcppId });
    return;
  }

  const [row] = await sql<UnackedHoldRow[]>`
    SELECT id, driver_id, expires_at FROM reservations
    WHERE station_id = ${stationUuid} AND reservation_id = ${reservationOcppId}
      AND status IN ${sql([...OPEN_RESERVATION_STATUSES])}
    LIMIT 1
  `;
  if (row == null) return;
  const result = await applyReservationCancellation({
    reservationDbId: row.id,
    siteId: await lookups.resolveSiteId(stationUuid),
    driverId: row.driver_id,
    actor: 'system',
    reason: 'system_cleanup',
    note: 'station-reported removal',
    chargeFee: false,
    pubsub: deps.pubsub,
    logger,
  });
  if (!result.cancelled) return;
  await notifyReservationDriver(
    'reservation.Cancelled',
    {
      reservationDbId: row.id,
      reservationOcppId,
      stationOcppId: event.aggregateId,
      driverId: row.driver_id,
      expiresAt: toDateOrNull(row.expires_at),
    },
    { cancellationFeeFormatted: '', ...cancelReasonNoticeFlags('system_cleanup') },
    noticeOptions(deps),
  );
}

export interface StationOutageHolds {
  stationUuid: string;
  stationOcppId: string;
  cause: 'offline' | 'faulted';
  /** The faulted EVSE; null or absent for the whole station. */
  evseUuid?: string | null | undefined;
}

type InUseHoldRow = {
  id: string;
  reservation_id: number;
  driver_id: string | null;
  expires_at: RawTimestamp;
};

/**
 * A station went offline, or an EVSE faulted, during a hold (G16, decision
 * E12). A driver charging on an `in_use` hold of an offline station gets
 * `reservation.StationFaulted`. Every `active` hold of the station (or of the
 * faulted EVSE) is cancelled as system with `station_unavailable_during_hold`,
 * no fee, and its driver is told why (`cancelHoldsForStationOutage`).
 */
export async function projectStationOutageHolds(
  deps: ProjectionDeps,
  input: StationOutageHolds,
): Promise<void> {
  const { sql, logger, lookups } = deps;
  if (input.cause === 'offline') {
    try {
      const inUse = await sql<InUseHoldRow[]>`
        SELECT id, reservation_id, driver_id, expires_at FROM reservations
        WHERE station_id = ${input.stationUuid} AND status = 'in_use'
      `;
      for (const row of inUse) {
        await notifyReservationDriver(
          'reservation.StationFaulted',
          {
            reservationDbId: row.id,
            reservationOcppId: row.reservation_id,
            stationOcppId: input.stationOcppId,
            driverId: row.driver_id,
            expiresAt: toDateOrNull(row.expires_at),
          },
          {},
          noticeOptions(deps),
        );
      }
    } catch (err) {
      logger.warn(
        { err, stationId: input.stationOcppId },
        'In-use reservation notice of an offline station failed',
      );
    }
  }
  await cancelHoldsForStationOutage(expiryDeps(deps), {
    stationUuid: input.stationUuid,
    stationOcppId: input.stationOcppId,
    siteId: await lookups.resolveSiteId(input.stationUuid),
    cause: input.cause,
    evseUuid: input.evseUuid ?? null,
  });
}

export interface StartedReservationInput {
  sessionId: string;
  stationUuid: string;
  stationOcppId: string;
  /** The reservation id the station echoed in the Started event, if any. */
  ocppReservationId: number | null;
  /** The idToken that started the session, if any. */
  idToken: string | null;
  /** The time of the event that started the session or presented the token. */
  at: string;
  /**
   * Nobody presented a token yet (cable plugged in first): the starter may be
   * the holder, so a hold of the EVSE is neither linked nor taken by another.
   */
  awaitingToken: boolean;
  /**
   * The Started projection's run, when it is retried on a lost connection: the
   * hold's status write keeps its first result (`memo`) and its audit row,
   * SSE and driver notice run once, so a rerun after the write committed
   * still writes them.
   */
  attempt?: ProjectionAttempt;
}

function memoStep<T>(attempt: ProjectionAttempt | undefined, key: string, step: () => Promise<T>) {
  return attempt != null ? attempt.memo(key, step) : step();
}

function onceStep<T>(attempt: ProjectionAttempt | undefined, key: string, step: () => Promise<T>) {
  return attempt != null ? attempt.once(key, step) : step();
}

type StartedCandidateRow = {
  id: string;
  station_id: string;
  reservation_id: number;
  driver_id: string | null;
  token_id: string | null;
  evse_id: string | null;
  status: string;
  expires_at: RawTimestamp;
  session_driver_id: string | null;
  session_token_id: string | null;
  session_evse_id: string | null;
  session_reservation_id: string | null;
  /** At this EVSE or for the whole station, and it holds now or from the Buffer Time on. */
  in_window: boolean;
  id_token_id: string | null;
  id_token_driver_id: string | null;
};

/**
 * Whether the session's starter holds the reservation: the session's driver
 * (or the idToken's driver) is the reservation's driver, or the session's
 * token (or the idToken's token) is the reservation's token. The idToken
 * lookup covers a free vend session, whose driver is not resolved.
 */
function isHolder(row: StartedCandidateRow): boolean {
  const drivers = [row.session_driver_id, row.id_token_driver_id].filter((d) => d != null);
  const tokens = [row.session_token_id, row.id_token_id].filter((t) => t != null);
  return (
    (row.driver_id != null && drivers.includes(row.driver_id)) ||
    (row.token_id != null && tokens.includes(row.token_id))
  );
}

/** A reservation with a driver that the starter is not: a start by someone else. */
function isNonHolder(row: StartedCandidateRow): boolean {
  return row.driver_id != null && !isHolder(row);
}

/**
 * Links a started session to its reservation (G12, G13). The candidates are
 * the reservation the session is already linked to (a rerun, or a remote
 * start the activation linked), then:
 *
 * - the reservation id the station echoed, while `active`: its holder (same
 *   driver or token), or a starter the CSMS cannot resolve to a driver, links
 *   it; a starter resolved to another driver takes it and does not link;
 * - without an echoed id, an `active` hold on the station whose EVSE is the
 *   session's EVSE (or none) and whose window contains now, or a `scheduled`
 *   one that begins within the Buffer Time of the start: its holder links
 *   it; a start by someone else takes only a hold of the session's EVSE (a
 *   station-wide hold is not taken by a start on another EVSE).
 *
 * Linking moves `active` or `scheduled` to `in_use` (audit `used`). A taken hold stays
 * `active`, its no-show fee is waived (decision E13), audit `taken_by_other`,
 * and its holder is told. Returns the linked reservation's row id.
 */
export async function linkStartedReservation(
  deps: ProjectionDeps,
  input: StartedReservationInput,
): Promise<string | null> {
  const { sql } = deps;
  const { sessionId, stationUuid, ocppReservationId, idToken } = input;
  const { bufferMinutes } = await getReservationSettings();
  const buffer = `${String(Math.max(0, bufferMinutes))} minutes`;
  // A start delivered late counts at its own time: a transaction of yesterday
  // does not use the reservation of today.
  const startedAt = eventTimeAtMostNow(input.at).toISOString();
  const candidates: StartedCandidateRow[] =
    ocppReservationId != null
      ? await sql<StartedCandidateRow[]>`
          SELECT r.id, r.station_id, r.reservation_id, r.driver_id, r.token_id, r.evse_id, r.status,
                 r.expires_at,
                 cs.driver_id AS session_driver_id, cs.token_id AS session_token_id,
                 cs.evse_id AS session_evse_id, cs.reservation_id AS session_reservation_id,
                 false AS in_window,
                 dt.id AS id_token_id, dt.driver_id AS id_token_driver_id
          FROM charging_sessions cs
          JOIN reservations r ON r.station_id = cs.station_id OR r.id = cs.reservation_id
          LEFT JOIN LATERAL (
            -- Card ids match regardless of letter case: the exact spelling,
            -- else one case variant of another type than a vehicle id; two
            -- case variants and no exact spelling match none.
            SELECT t.id, t.driver_id FROM driver_tokens t
            WHERE t.is_active = true
              AND (t.id_token = ${idToken}
                OR (lower(t.id_token) = lower(${idToken})
                  AND t.token_type NOT IN ('VIN', 'EVCCID', 'MacAddress')
                  AND NOT EXISTS (SELECT 1 FROM driver_tokens e WHERE e.id_token = ${idToken})
                  AND (SELECT count(DISTINCT c.id_token) FROM driver_tokens c
                       WHERE lower(c.id_token) = lower(${idToken})
                         AND c.token_type NOT IN ('VIN', 'EVCCID', 'MacAddress')) = 1))
            ORDER BY (t.id_token = ${idToken}) DESC, t.id
            LIMIT 1
          ) dt ON true
          WHERE cs.id = ${sessionId} AND cs.station_id = ${stationUuid}
            AND (r.id = cs.reservation_id
              OR (r.status = 'active' AND r.reservation_id = ${ocppReservationId}))
          ORDER BY (r.id = cs.reservation_id) DESC NULLS LAST
        `
      : await sql<StartedCandidateRow[]>`
          SELECT r.id, r.station_id, r.reservation_id, r.driver_id, r.token_id, r.evse_id, r.status,
                 r.expires_at,
                 cs.driver_id AS session_driver_id, cs.token_id AS session_token_id,
                 cs.evse_id AS session_evse_id, cs.reservation_id AS session_reservation_id,
                 w.in_window,
                 dt.id AS id_token_id, dt.driver_id AS id_token_driver_id
          FROM charging_sessions cs
          JOIN reservations r ON r.station_id = cs.station_id OR r.id = cs.reservation_id
          LEFT JOIN LATERAL (
            -- Card ids match regardless of letter case: the exact spelling,
            -- else one case variant of another type than a vehicle id; two
            -- case variants and no exact spelling match none.
            SELECT t.id, t.driver_id FROM driver_tokens t
            WHERE t.is_active = true
              AND (t.id_token = ${idToken}
                OR (lower(t.id_token) = lower(${idToken})
                  AND t.token_type NOT IN ('VIN', 'EVCCID', 'MacAddress')
                  AND NOT EXISTS (SELECT 1 FROM driver_tokens e WHERE e.id_token = ${idToken})
                  AND (SELECT count(DISTINCT c.id_token) FROM driver_tokens c
                       WHERE lower(c.id_token) = lower(${idToken})
                         AND c.token_type NOT IN ('VIN', 'EVCCID', 'MacAddress')) = 1))
            ORDER BY (t.id_token = ${idToken}) DESC, t.id
            LIMIT 1
          ) dt ON true
          CROSS JOIN LATERAL (
            SELECT (
              r.station_id = cs.station_id
              AND (r.evse_id = cs.evse_id OR r.evse_id IS NULL)
              AND r.expires_at > now()
              AND (
                (r.status = 'active' AND (r.starts_at IS NULL OR r.starts_at <= now()))
                -- Not on the station yet: the holder came within the Buffer Time.
                OR (r.status = 'scheduled'
                  AND COALESCE(r.starts_at, r.created_at) <= ${startedAt}::timestamptz + ${buffer}::interval)
              )
            ) IS TRUE AS in_window
          ) w
          WHERE cs.id = ${sessionId} AND cs.station_id = ${stationUuid}
            AND (r.id = cs.reservation_id OR w.in_window)
          ORDER BY (r.id = cs.reservation_id) DESC NULLS LAST, (r.status = 'active') DESC,
                   (r.evse_id IS NULL) ASC,
                   r.expires_at ASC
        `;

  const linked = candidates.find((r) => r.id === r.session_reservation_id);
  const echoed =
    ocppReservationId != null
      ? candidates.find(
          (r) => r.reservation_id === ocppReservationId && r.station_id === stationUuid,
        )
      : undefined;
  if (echoed != null) {
    // The station enforced the hold before echoing its id (OCPP H01), so
    // only a starter resolved to another driver takes it; an unresolved one
    // (roaming, guest, a token the CSMS does not know) links it.
    const starterResolved = echoed.session_driver_id != null || echoed.id_token_driver_id != null;
    if (starterResolved && isNonHolder(echoed)) await markTakenByOther(deps, input, echoed);
    else if (await linkReservation(deps, input, echoed, buffer)) return echoed.id;
  }
  if (linked != null) {
    // The start was let in with this reservation. Used by this session already (a
    // rerun, the activation), or still the starter's own, at this place.
    const alreadyUsed = linked.status === 'in_use' || linked.status === 'used';
    const ownHere =
      isHolder(linked) &&
      linked.station_id === stationUuid &&
      (linked.evse_id == null || linked.evse_id === linked.session_evse_id);
    if (
      linked !== echoed &&
      (alreadyUsed || ownHere) &&
      (await linkReservation(deps, input, linked, buffer))
    ) {
      return linked.id;
    }
    // Cancelled, moved, or given to another driver, EVSE or station since: the
    // session goes on without it and pays no holding fee for it.
    await sql`
      UPDATE charging_sessions SET reservation_id = NULL, updated_at = now()
      WHERE id = ${sessionId} AND reservation_id = ${linked.id}
    `;
  }
  if (ocppReservationId != null) return null;
  const open = candidates.filter((r) => r.in_window);
  for (const row of open.filter(isHolder)) {
    if (await linkReservation(deps, input, row, buffer)) return row.id;
  }
  if (input.awaitingToken) return null;
  for (const row of open) {
    if (row.evse_id != null && row.evse_id === row.session_evse_id && isNonHolder(row)) {
      await markTakenByOther(deps, input, row);
    }
  }
  return null;
}

/**
 * Links the session to the reservation and moves the hold `active -> in_use`,
 * or `scheduled -> in_use` when the holder came within the Buffer Time, so the
 * activation finds nothing to send (one guarded writer audits). Both are one
 * statement that decides on the row as it is then: cancelled, moved, or given to
 * another driver or EVSE since it was read, nothing is written and the answer is
 * false. A holder who started with another of their cards keeps the
 * `reservationTokenMismatch` marker on the session.
 */
async function linkReservation(
  deps: ProjectionDeps,
  input: StartedReservationInput,
  row: StartedCandidateRow,
  buffer: string,
): Promise<boolean> {
  const { sql, logger, lookups, notify } = deps;
  const { sessionId, stationUuid, attempt } = input;
  // A rerun whose first run lost the answer of this write (it may have
  // committed) also takes an `in_use` hold this session is linked to as moved:
  // the first run wrote no audit row for it. Only the write that moves a hold to
  // `in_use` links a session to it.
  const isLinked = row.id === row.session_reservation_id;
  const rerun = isLinked && attempt != null && attempt.number > 1;
  const moved = await memoStep(attempt, `started:reservation-in-use:${row.id}`, () =>
    sql<Array<{ id: string; fleet_reservation_id: string | null; status_before: string }>>`
      WITH pre AS (
        SELECT id, status, station_id, evse_id, driver_id,
               COALESCE(starts_at, created_at) AS begins_at
        FROM reservations WHERE id = ${row.id} FOR UPDATE
      ), moved AS (
        UPDATE reservations SET status = 'in_use', updated_at = now()
        FROM pre
        WHERE reservations.id = pre.id
          AND ((${rerun}::boolean AND pre.status = 'in_use')
            OR ((pre.status = 'active'
                OR (pre.status = 'scheduled' AND pre.begins_at <= now() + ${buffer}::interval))
              AND pre.station_id = ${stationUuid}
              AND pre.evse_id IS NOT DISTINCT FROM ${row.evse_id}
              AND pre.driver_id IS NOT DISTINCT FROM ${row.driver_id}))
        RETURNING reservations.id, fleet_reservation_id, pre.status AS status_before
      ), linked AS (
        UPDATE charging_sessions s SET reservation_id = moved.id, updated_at = now()
        FROM moved WHERE s.id = ${sessionId}
      )
      SELECT id, fleet_reservation_id, status_before FROM moved
    `.then((rows) =>
      rows.map((r) => ({
        id: r.id,
        fleet_reservation_id: r.fleet_reservation_id,
        // A rerun finds its own first write. Taken as `active`, the station is told to
        // release it, which changes nothing when it never had it.
        status_before: r.status_before === 'in_use' ? 'active' : r.status_before,
      })),
    ),
  );
  if (moved.length === 0 && !(isLinked && (row.status === 'in_use' || row.status === 'used'))) {
    return false;
  }
  if (moved.length > 0) {
    await refreshFleetReservationStatuses(
      moved.map((m) => m.fleet_reservation_id),
      logger,
    );
    await onceStep(attempt, 'started:reservation-used-audit', () =>
      writeReservationAudit(
        {
          reservationId: row.id,
          action: 'used',
          actor: 'system',
          driverIdBefore: row.driver_id,
          driverIdAfter: row.driver_id,
          statusBefore: moved[0]?.status_before ?? 'active',
          statusAfter: 'in_use',
          notes: `session ${sessionId}`,
        },
        undefined,
        logger,
      ),
    );
    // A station that ended the reservation says so with its id (OCPP 2.1
    // H01.FR.15, 1.6 section 5.13). Without it, a hold that is not bound to this
    // EVSE may still keep another connector Reserved until it expires, so the
    // station is told to release it. One that no longer has it answers Rejected.
    // A scheduled one never reached the station.
    if (
      moved[0]?.status_before !== 'scheduled' &&
      input.ocppReservationId == null &&
      (row.evse_id == null || row.evse_id !== row.session_evse_id)
    ) {
      await onceStep(attempt, 'started:reservation-release', () =>
        publishCancelReservation(deps.pubsub, input.stationOcppId, row.reservation_id, logger),
      );
    }
    const siteId = await lookups.resolveSiteId(stationUuid);
    await onceStep(attempt, 'started:reservation-used-changed', () =>
      notify.notifyChange('reservation.changed', stationUuid, siteId, sessionId),
    );
  }

  // A reservation bound to a token, started with another token of its
  // driver: logged and marked on the session, never blocked (the
  // transaction is already underway). An early start in the portal carries the
  // driver id, no token: nothing differs.
  const earlyPortalStart = row.status === 'scheduled' && row.session_token_id == null;
  if (row.token_id != null && row.session_token_id !== row.token_id && !earlyPortalStart) {
    logger.warn(
      {
        sessionId,
        reservationUuid: row.id,
        expectedTokenId: row.token_id,
        actualTokenId: row.session_token_id,
      },
      'Reservation fulfilled by different token than reserved',
    );
    await sql`
      UPDATE charging_sessions
      SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
        'reservationTokenMismatch', jsonb_build_object(
          'expected', ${row.token_id}::text,
          'actual', ${row.session_token_id}::text
        )
      ),
      updated_at = now()
      WHERE id = ${sessionId}
    `;
  }
  return true;
}

/**
 * Another driver started on the reserved EVSE (G13, decision E13): the hold
 * stays `active` and unlinked, its no-show fee is waived, audit
 * `taken_by_other`, and the holder is told. The waiver is the one-winner
 * guard, so a rerun or a resent Started audits and notifies once.
 */
async function markTakenByOther(
  deps: ProjectionDeps,
  input: StartedReservationInput,
  row: StartedCandidateRow,
): Promise<void> {
  const { sql, logger, lookups, notify } = deps;
  const { sessionId, stationUuid, attempt } = input;
  // Memoized: a rerun after a later step lost its connection keeps the waiver
  // and still writes the audit row and tells the holder, once each.
  const waived = await memoStep(attempt, `started:reservation-taken:${row.id}`, () =>
    sql<Array<{ id: string }>>`
      UPDATE reservations SET no_show_fee_state = 'waived', updated_at = now()
      WHERE id = ${row.id} AND status = 'active' AND no_show_fee_state = 'none'
      RETURNING id
    `.then((rows) => rows.map((r) => r.id)),
  );
  if (waived.length === 0) return;
  logger.info(
    { sessionId, reservationUuid: row.id, stationId: input.stationOcppId },
    'Reserved EVSE taken by another driver; no-show fee waived',
  );
  await onceStep(attempt, `started:reservation-taken-audit:${row.id}`, () =>
    writeReservationAudit(
      {
        reservationId: row.id,
        action: 'taken_by_other',
        actor: 'system',
        driverIdBefore: row.driver_id,
        driverIdAfter: row.driver_id,
        statusBefore: 'active',
        statusAfter: 'active',
        notes: `session ${sessionId}`,
      },
      undefined,
      logger,
    ),
  );
  const siteId = await lookups.resolveSiteId(stationUuid);
  await onceStep(attempt, `started:reservation-taken-changed:${row.id}`, () =>
    notify.notifyChange('reservation.changed', stationUuid, siteId, sessionId),
  );
  await onceStep(attempt, `started:reservation-taken-notice:${row.id}`, () =>
    notifyReservationDriver(
      'reservation.TakenByOther',
      {
        reservationDbId: row.id,
        reservationOcppId: row.reservation_id,
        stationOcppId: input.stationOcppId,
        driverId: row.driver_id,
        expiresAt: toDateOrNull(row.expires_at),
      },
      {},
      noticeOptions(deps),
    ),
  );
}

/**
 * The session of an `in_use` hold ended (G17): `in_use -> used`, audited by
 * the one guarded writer, then `reservation.changed`.
 */
export async function markReservationUsed(
  deps: ProjectionDeps,
  input: { reservationDbId: string; sessionId: string; stationUuid: string; siteId: string | null },
): Promise<void> {
  const { sql, logger, notify } = deps;
  const used = await sql<Array<{ driver_id: string | null; fleet_reservation_id: string | null }>>`
    UPDATE reservations SET status = 'used', updated_at = now()
    WHERE id = ${input.reservationDbId} AND status = 'in_use'
    RETURNING driver_id, fleet_reservation_id
  `;
  const row = used[0];
  if (row == null) return;
  await refreshFleetReservationStatuses([row.fleet_reservation_id], logger);
  await writeReservationAudit(
    {
      reservationId: input.reservationDbId,
      action: 'used',
      actor: 'system',
      driverIdBefore: row.driver_id,
      driverIdAfter: row.driver_id,
      statusBefore: 'in_use',
      statusAfter: 'used',
      notes: `session ${input.sessionId}`,
    },
    undefined,
    logger,
  );
  await notify.notifyChange(
    'reservation.changed',
    input.stationUuid,
    input.siteId,
    input.sessionId,
  );
}
