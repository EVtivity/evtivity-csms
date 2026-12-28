// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { DOWN_STATUSES, PLUGGED_IN_STATUSES } from '@evtivity/lib/charger-status';
import { OPEN_RESERVATION_STATUSES } from '@evtivity/lib/record-status';
import {
  alertStationWatchersIfAvailable,
  client,
  resolveReservationFeeTerms,
  toDate,
  toDateOrNull,
  writeReservationAudit,
} from '@evtivity/database';
import type { RawTimestamp } from '@evtivity/database';
import { notificationMoney, reservationHoldingMinutes } from '@evtivity/lib';
import type { ReservationExpiryReason } from '@evtivity/lib/ai-insights';
import type { PubSubClient, ServiceLogger } from '@evtivity/lib';
import { chargeReservationFee } from '@evtivity/payments';
import type { PaymentContext } from '@evtivity/payments';
import { refreshFleetReservationStatuses } from './fleet-reservation-status.js';
import { applyReservationCancellation } from './reservation-cancel.js';
import { cancelReasonNoticeFlags, notifyReservationDriver } from './reservation-notify.js';
import { publishCancelReservation } from './reservation.service.js';

/**
 * Reservation expiry and the no-show fee (v0.1.45 G5, G9, G10, G16), shared
 * by the worker cron and the OCPP `ReservationStatusUpdate Expired`
 * projection. The OCPP process passes its own pub/sub client, payment context
 * and template folders.
 */
export interface ReservationExpiryDeps {
  pubsub: PubSubClient;
  payments: PaymentContext;
  logger: ServiceLogger;
  templatesDirs?: string[] | undefined;
}

// Raw rows: timestamps arrive as postgres text (database.md).
type ExpiredRow = {
  id: string;
  driver_id: string | null;
  prior_status: 'active' | 'scheduled';
  reservation_ocpp_id: number;
  station_uuid: string;
  station_ocpp_id: string;
  site_id: string | null;
  expires_at: RawTimestamp;
  no_show_fee_state: string;
  acked: boolean;
  fleet_reservation_id: string | null;
};

export interface ExpiredReservation {
  id: string;
  driverId: string | null;
  priorStatus: 'active' | 'scheduled';
  reservationOcppId: number;
  stationUuid: string;
  stationOcppId: string;
  siteId: string | null;
  noShowFeeState: string;
  /** The fleet booking of a fleet slot, else null. */
  fleetReservationId: string | null;
  /** Why it expired (`after.reason` of the `expired` audit row). */
  reason: ReservationExpiryReason;
}

/**
 * Why a reservation expired, for its `expired` audit row: only `no_show` is a
 * hold the driver did not use (the fee is due); the others are not no-shows
 * and raise no `reservation_no_show` insight.
 */
function expiryReason(r: ExpiredRow): ReservationExpiryReason {
  if (r.no_show_fee_state === 'due') return 'no_show';
  if (r.no_show_fee_state === 'waived') return 'waived';
  if (r.driver_id == null) return 'no_driver';
  if (r.prior_status === 'scheduled' || !r.acked) return 'not_on_station';
  return 'no_show';
}

/** An accepted start with the reservation has no transaction yet. */
function waitingStart() {
  return client`
    EXISTS (
      SELECT 1 FROM charging_sessions s
      WHERE s.reservation_id = reservations.id AND s.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM transaction_events te WHERE te.session_id = s.id)
    )`;
}

/**
 * A start with the reservation (`r`) that drops the no-show fee: a car was plugged in at
 * its EVSE, or the station or this system failed. A driver at home can bring about the
 * other ones, so they drop nothing alone: a start the station refused, a credit card that
 * was declined or belongs to a provider that is no longer set up, and a start the station
 * accepted that got no car (`EVConnectTimeout`) or was stopped before one
 * (`GhostRecovered`). Those last two are also written when nobody knows what the station
 * said, so the command log decides. A reason not named here is not the driver's.
 */
function cameOrFailedForUs() {
  return client`
    EXISTS (
      SELECT 1 FROM charging_sessions s
      WHERE s.reservation_id = r.id
        AND (${carOrFaultAtStart()} OR NOT (
          COALESCE(s.stopped_reason, '') IN ('RemoteStartRejected', 'PreAuthDeclined', 'PaymentProviderUnavailable')
          OR COALESCE(s.stopped_reason, '') IN ('EVConnectTimeout', 'GhostRecovered') AND EXISTS (
            SELECT 1 FROM station_audit_log a
            WHERE a.station_id = s.station_id
              AND a.created_at >= s.created_at
              AND a.action = 'command_dispatched'
              AND a.after->>'action' = 'RequestStartTransaction'
              AND a.after->>'sessionId' = s.id
              AND a.after->>'outcome' = 'Accepted'
          )
        ))
    )`;
}

/**
 * The status history of the EVSE of the start (`s`): a car was plugged in at the start or
 * after it while the reservation (`r`) held, or the connector was out of service while the
 * start ran.
 */
function carOrFaultAtStart() {
  return client`
    EXISTS (
      SELECT 1 FROM evses e
      JOIN port_status_log l ON l.station_id = e.station_id AND l.evse_id = e.evse_id
      WHERE e.id = s.evse_id
        AND (l.new_status IN ${client([...PLUGGED_IN_STATUSES])} AND l.created_at <= r.expires_at
          OR l.new_status IN ${client([...DOWN_STATUSES])} AND l.created_at <= s.ended_at)
        AND (l.created_at >= s.created_at OR NOT EXISTS (
          SELECT 1 FROM port_status_log n
          WHERE n.station_id = l.station_id AND n.evse_id = l.evse_id
            AND n.connector_id IS NOT DISTINCT FROM l.connector_id
            AND n.id > l.id AND n.created_at < s.created_at
        ))
    )`;
}

async function runExpiry(where: 'due' | { stationUuid: string; reservationOcppId: number }) {
  const rows =
    where === 'due'
      ? await client<ExpiredRow[]>`
          WITH pre AS (
            SELECT id, status AS prior_status FROM reservations
            WHERE status IN ${client([...OPEN_RESERVATION_STATUSES])} AND expires_at < now()
              AND NOT ${waitingStart()}
            FOR UPDATE SKIP LOCKED
          )
          ${expiryUpdate()}`
      : await client<ExpiredRow[]>`
          WITH pre AS (
            SELECT id, status AS prior_status FROM reservations
            WHERE reservation_id = ${where.reservationOcppId}
              AND station_id = ${where.stationUuid}
              AND status IN ${client([...OPEN_RESERVATION_STATUSES])}
              AND NOT ${waitingStart()}
            FOR UPDATE SKIP LOCKED
          )
          ${expiryUpdate()}`;
  return rows.map(
    (r): ExpiredReservation => ({
      id: r.id,
      driverId: r.driver_id,
      priorStatus: r.prior_status,
      reservationOcppId: r.reservation_ocpp_id,
      stationUuid: r.station_uuid,
      stationOcppId: r.station_ocpp_id,
      siteId: r.site_id,
      noShowFeeState: r.no_show_fee_state,
      fleetReservationId: r.fleet_reservation_id,
      reason: expiryReason(r),
    }),
  );
}

/**
 * The expiry UPDATE: status `expired` and, in the same statement, the no-show
 * fee `due` when one applies (G10): the hold was active, the station accepted
 * it (G5), it has a driver, the station reported no transaction with it (the end
 * the CSMS makes for a start the station does not know is none), and its fee was
 * not waived (G13). A start that still waits for the car keeps
 * the reservation open until it is a transaction or closed, at most the
 * connection timeout of the station: the next run expires it (`waitingStart`).
 * A driver whose car was plugged in, or whose start failed for the charger or this
 * system, pays nothing (`waived`, `cameOrFailedForUs`). A crash after this
 * statement leaves the fee for the next settle run. `FOR UPDATE SKIP LOCKED` and the status guard give each row one
 * winner, which audits and notifies.
 */
function expiryUpdate() {
  return client`
    , updated AS (
      UPDATE reservations r
      SET status = 'expired',
          no_show_fee_state = CASE
            WHEN pre.prior_status = 'active'
              AND r.driver_id IS NOT NULL
              AND r.station_ack_at IS NOT NULL
              AND r.no_show_fee_state = 'none'
              AND NOT EXISTS (
                SELECT 1 FROM charging_sessions s
                JOIN transaction_events te ON te.session_id = s.id
                WHERE s.reservation_id = r.id
                  AND (te.event_type <> 'ended' OR s.end_request_reason IS NULL)
              )
            THEN CASE WHEN ${cameOrFailedForUs()} THEN 'waived' ELSE 'due' END
            ELSE r.no_show_fee_state
          END,
          updated_at = now()
      FROM pre
      WHERE r.id = pre.id
      RETURNING r.id, r.driver_id, pre.prior_status, r.reservation_id, r.station_id,
                r.expires_at, r.no_show_fee_state, r.station_ack_at IS NOT NULL AS acked,
                r.fleet_reservation_id
    )
    SELECT updated.id, updated.driver_id, updated.prior_status,
           updated.reservation_id AS reservation_ocpp_id,
           updated.station_id AS station_uuid,
           cs.station_id AS station_ocpp_id, cs.site_id,
           updated.expires_at, updated.no_show_fee_state, updated.acked,
           updated.fleet_reservation_id
    FROM updated
    INNER JOIN charging_stations cs ON cs.id = updated.station_id`;
}

/**
 * The effects of an expiry, once per expired row: the `expired` audit row,
 * the driver notice (with a fee due, `settleNoShowFee` sends it), a CancelReservation for a cron expiry of an active hold
 * (a station-reported expiry already freed the EVSE), the station-watch
 * alert, `reservation.changed` per site, then the no-show fee. Fail-open.
 */
async function afterExpiry(
  deps: ReservationExpiryDeps,
  rows: ExpiredReservation[],
  source: 'cron' | 'station',
): Promise<void> {
  for (const row of rows) {
    await writeReservationAudit(
      {
        reservationId: row.id,
        action: 'expired',
        actor: 'system',
        driverIdBefore: row.driverId,
        driverIdAfter: row.driverId,
        statusBefore: row.priorStatus,
        statusAfter: 'expired',
        reason: row.reason,
        notes: source === 'station' ? 'station-reported expiry' : null,
      },
      undefined,
      deps.logger,
    );
    // With a fee due the notice waits for it and names it (settleNoShowFee).
    if (row.noShowFeeState !== 'due') await notifyExpired(deps, row, null);
    // A scheduled hold never reached the station, so it has nothing to cancel.
    if (source === 'cron' && row.priorStatus === 'active') {
      await publishCancelReservation(
        deps.pubsub,
        row.stationOcppId,
        row.reservationOcppId,
        deps.logger,
      );
    }
    try {
      await alertStationWatchersIfAvailable(client, row.stationUuid);
    } catch (err) {
      deps.logger.warn({ err, reservationId: row.id }, 'Station-watch check after expiry failed');
    }
  }
  // Expired fleet slots move their bookings' status (expired, partial). Fail-open.
  await refreshFleetReservationStatuses(
    rows.map((r) => r.fleetReservationId),
    deps.logger,
  );
  for (const siteId of new Set(rows.map((r) => r.siteId))) {
    try {
      await deps.pubsub.publish(
        'csms_events',
        JSON.stringify({
          eventType: 'reservation.changed',
          stationId: null,
          siteId,
          sessionId: null,
        }),
      );
    } catch (err) {
      // fail-open: the Reservations page refreshes on its next fetch (P9).
      deps.logger.warn({ err, siteId }, 'reservation.changed publish failed');
    }
  }
  for (const row of rows) {
    if (row.noShowFeeState === 'due') await settleNoShowFee(deps, row.id);
  }
}

/** Expires every live reservation past its end (the worker cron). */
export async function expireDueReservations(
  deps: ReservationExpiryDeps,
): Promise<ExpiredReservation[]> {
  const rows = await runExpiry('due');
  await afterExpiry(deps, rows, 'cron');
  return rows;
}

/**
 * Expires the reservation a station reported `Expired` for (G9): only the
 * reporting station's row, and never an `in_use` or `used` one (a charging
 * holder keeps it). The fee and the notice follow the cron path, once.
 */
export async function expireStationReportedReservation(
  deps: ReservationExpiryDeps,
  q: { stationUuid: string; reservationOcppId: number },
): Promise<boolean> {
  const rows = await runExpiry(q);
  await afterExpiry(deps, rows, 'station');
  return rows.length > 0;
}

type FeeRow = {
  id: string;
  driver_id: string | null;
  station_id: string;
  station_ocpp_id: string;
  reservation_ocpp_id: number;
  site_id: string | null;
  starts_at: RawTimestamp;
  created_at: RawTimestamp;
  expires_at: RawTimestamp;
  updated_at: RawTimestamp;
  fee_tax_basis: string | null;
  fee_tax_rate: string | null;
  fee_per_minute: string | null;
  fee_cancellation_cents: number | null;
};

/** A `due` fee still unsettled after this long is given up as failed. */
export const NO_SHOW_FEE_SETTLE_MAX_HOURS = 24;

async function setFeeState(id: string, state: 'none' | 'charged' | 'failed'): Promise<boolean> {
  const won = await client`
    UPDATE reservations SET no_show_fee_state = ${state}, updated_at = now()
    WHERE id = ${id} AND no_show_fee_state = 'due'
    RETURNING id
  `;
  return won.length > 0;
}

/** Tells the driver that the reservation expired, with the fee when one was charged. */
async function notifyExpired(
  deps: ReservationExpiryDeps,
  row: Pick<ExpiredReservation, 'id' | 'driverId' | 'reservationOcppId' | 'stationOcppId'>,
  fee: { grossCents: number; currency: string } | null,
): Promise<void> {
  await notifyReservationDriver(
    'reservation.Expired',
    {
      reservationDbId: row.id,
      reservationOcppId: row.reservationOcppId,
      stationOcppId: row.stationOcppId,
      driverId: row.driverId,
    },
    fee != null
      ? {
          noShowFeeFormatted: notificationMoney(fee.grossCents, fee.currency),
          noShowFeeCents: fee.grossCents,
          currency: fee.currency,
        }
      : {},
    deps,
  );
}

/**
 * Charges the no-show fee of one expired reservation whose fee is `due`: the
 * holding fee per minute times the minutes held, on the terms snapshotted at
 * creation. Then `charged`, `failed` (declined, no card, provider error) or
 * `none` (the terms have no holding fee, a free vend site included). The
 * charge is idempotent by key and the unique `(reservation_id, charge_type)`
 * index, so a rerun or a second pod charges nothing: a recorded charge sets
 * the state from its payment record, and one still `pending` (a crash, G11)
 * stays `due` until reconciliation resolves it. Fail-open: an error leaves
 * it `due` for the next run.
 */
export async function settleNoShowFee(deps: ReservationExpiryDeps, id: string): Promise<void> {
  try {
    const [row] = await client<FeeRow[]>`
      SELECT r.id, r.driver_id, r.station_id, cs.station_id AS station_ocpp_id,
             r.reservation_id AS reservation_ocpp_id, cs.site_id, r.starts_at, r.created_at,
             r.expires_at, r.updated_at, r.fee_tax_basis, r.fee_tax_rate, r.fee_per_minute,
             r.fee_cancellation_cents
      FROM reservations r
      INNER JOIN charging_stations cs ON cs.id = r.station_id
      WHERE r.id = ${id} AND r.no_show_fee_state = 'due'
    `;
    if (row == null) return;
    // Whoever settles the fee sends the notice, once, with the amount when it was charged.
    const settle = async (
      state: 'none' | 'charged' | 'failed',
      fee: { grossCents: number; currency: string } | null = null,
    ): Promise<void> => {
      if (!(await setFeeState(id, state))) return;
      await notifyExpired(
        deps,
        {
          id,
          driverId: row.driver_id,
          reservationOcppId: row.reservation_ocpp_id,
          stationOcppId: row.station_ocpp_id,
        },
        fee,
      );
    };
    if (row.driver_id == null) {
      await settle('none');
      return;
    }
    const terms = await resolveReservationFeeTerms({
      stationId: row.station_id,
      driverId: row.driver_id,
      feeTaxBasis: row.fee_tax_basis,
      feeTaxRate: row.fee_tax_rate,
      feePerMinute: row.fee_per_minute,
      feeCancellationCents: row.fee_cancellation_cents,
    });
    // Instant reservations have no starts_at: the hold began at created_at.
    const minutes = reservationHoldingMinutes({
      startsAt: toDateOrNull(row.starts_at),
      createdAt: toDate(row.created_at as Date | string),
      expiresAt: toDate(row.expires_at as Date | string),
    });
    if (terms.feePerMinute == null || Number(terms.feePerMinute) <= 0 || minutes <= 0) {
      await settle('none');
      return;
    }
    const result = await chargeReservationFee(
      {
        type: 'reservation_no_show',
        reservationId: id,
        driverId: row.driver_id,
        siteId: row.site_id,
        fee: { pricePerMinute: terms.feePerMinute, minutes },
        basis: terms.basis,
        taxRate: terms.taxRate,
      },
      deps.payments,
    );
    if (result.status === 'charged') {
      await settle('charged', { grossCents: result.grossCents, currency: result.currency });
      deps.logger.info(
        { reservationId: id, grossCents: result.grossCents, minutes },
        'Charged no-show reservation fee',
      );
    } else if (result.status === 'failed') {
      await settle('failed');
      deps.logger.warn(
        { reservationId: id, paymentRecordId: result.paymentRecordId },
        `No-show reservation fee declined: ${result.reason}`,
      );
    } else if (result.status === 'unconfirmed') {
      // The fee stays due; the settlement job asks again and the next run reads its record.
      deps.logger.warn(
        { reservationId: id, paymentRecordId: result.paymentRecordId },
        `No-show reservation fee not confirmed yet: ${result.reason}`,
      );
    } else if (result.status === 'skipped') {
      await settle(result.reason === 'no_amount' ? 'none' : 'failed');
    } else {
      const [record] = await client<
        Array<{ status: string; captured_amount_cents: number | null; currency: string }>
      >`
        SELECT status, captured_amount_cents, upper(currency) AS currency
        FROM payment_records WHERE id = ${result.paymentRecordId}
      `;
      const status = record?.status;
      if (status === 'failed' || status === 'cancelled') {
        await settle('failed');
      } else if (record != null && status !== 'pending') {
        await settle('charged', {
          grossCents: record.captured_amount_cents ?? 0,
          currency: record.currency,
        });
      }
    }
  } catch (err) {
    deps.logger.warn({ err, reservationId: id }, 'No-show fee settle failed; retried next run');
  }
}

/**
 * Settles every `due` no-show fee (the expiry cron, each minute): the fee a
 * crash left between the expiry and the charge (G10). A fee still `due` after
 * NO_SHOW_FEE_SETTLE_MAX_HOURS is marked `failed` and logged.
 */
export async function settleDueNoShowFees(
  deps: ReservationExpiryDeps,
  limit = 100,
): Promise<number> {
  const stale = await client<
    Array<{
      id: string;
      driver_id: string | null;
      reservation_ocpp_id: number;
      station_ocpp_id: string;
    }>
  >`
    UPDATE reservations r SET no_show_fee_state = 'failed', updated_at = now()
    FROM charging_stations cs
    WHERE cs.id = r.station_id
      AND r.no_show_fee_state = 'due'
      AND r.updated_at < now() - make_interval(hours => ${NO_SHOW_FEE_SETTLE_MAX_HOURS})
      -- A charge that was asked decides the fee, however long its answer takes:
      -- settleNoShowFee below reads it from the payment record.
      AND NOT EXISTS (
        SELECT 1 FROM payment_records pr
        WHERE pr.reservation_id = r.id AND pr.charge_type = 'reservation_no_show')
    RETURNING r.id, r.driver_id, r.reservation_id AS reservation_ocpp_id,
              cs.station_id AS station_ocpp_id
  `;
  for (const row of stale) {
    await notifyExpired(
      deps,
      {
        id: row.id,
        driverId: row.driver_id,
        reservationOcppId: row.reservation_ocpp_id,
        stationOcppId: row.station_ocpp_id,
      },
      null,
    );
    deps.logger.warn(
      { reservationId: row.id },
      'No-show fee unsettled for 24 hours; marked failed, check its payment record',
    );
    // The reservation insights read fee_failed rows (G17).
    await writeReservationAudit(
      {
        reservationId: row.id,
        action: 'fee_failed',
        actor: 'system',
        reason: 'provider_error',
        notes: `no-show fee unsettled for ${String(NO_SHOW_FEE_SETTLE_MAX_HOURS)} hours`,
      },
      undefined,
      deps.logger,
    );
  }
  const due = await client<Array<{ id: string }>>`
    SELECT id FROM reservations WHERE no_show_fee_state = 'due'
    ORDER BY updated_at LIMIT ${limit}
  `;
  for (const row of due) await settleNoShowFee(deps, row.id);
  return due.length;
}

export interface StationOutageInput {
  stationUuid: string;
  stationOcppId: string;
  siteId: string | null;
  /** The station went offline, or reported a fault. */
  cause: 'offline' | 'faulted';
  /** Only the holds of this EVSE (a connector fault); null for the whole station. */
  evseUuid?: string | null | undefined;
}

/**
 * The station went offline or faulted during a hold (G16, decision E12): its
 * active holds are cancelled as system (`station_unavailable_during_hold`, a
 * `station_faulted` audit row, no fee), the driver is told why, and the
 * station gets CancelReservation (queued until it reconnects when offline).
 * A hold already in use stays: its driver is charging.
 */
export async function cancelHoldsForStationOutage(
  deps: ReservationExpiryDeps,
  input: StationOutageInput,
): Promise<number> {
  const rows =
    input.evseUuid != null
      ? await client<Array<HoldRow>>`
          SELECT id, reservation_id, driver_id FROM reservations
          WHERE station_id = ${input.stationUuid} AND status = 'active'
            AND evse_id = ${input.evseUuid}
        `
      : await client<Array<HoldRow>>`
          SELECT id, reservation_id, driver_id FROM reservations
          WHERE station_id = ${input.stationUuid} AND status = 'active'
        `;
  let cancelled = 0;
  for (const row of rows) {
    try {
      const result = await applyReservationCancellation({
        reservationDbId: row.id,
        siteId: input.siteId,
        driverId: row.driver_id,
        actor: 'system',
        reason: 'station_unavailable_during_hold',
        auditAction: 'station_faulted',
        note: input.cause === 'offline' ? 'station offline' : 'station faulted',
        chargeFee: false,
        pubsub: deps.pubsub,
        logger: deps.logger,
      });
      if (!result.cancelled) continue;
      cancelled++;
      await publishCancelReservation(
        deps.pubsub,
        input.stationOcppId,
        row.reservation_id,
        deps.logger,
      );
      await notifyReservationDriver(
        'reservation.Cancelled',
        {
          reservationDbId: row.id,
          reservationOcppId: row.reservation_id,
          stationOcppId: input.stationOcppId,
          driverId: row.driver_id,
        },
        {
          cancellationFeeFormatted: '',
          ...cancelReasonNoticeFlags('station_unavailable_during_hold'),
        },
        deps,
      );
    } catch (err) {
      deps.logger.warn(
        { err, reservationId: row.id, stationId: input.stationOcppId },
        'Cancelling a hold of an unavailable station failed',
      );
    }
  }
  return cancelled;
}

type HoldRow = {
  id: string;
  reservation_id: number;
  driver_id: string | null;
};
