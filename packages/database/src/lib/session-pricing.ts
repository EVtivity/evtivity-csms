// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one session cost assembly (issue #33). Every running cost, final cost,
// TransactionEventResponse totalCost, CostUpdated, cost ceiling stop, and stale
// session close prices a session here, from its price snapshots, and stores
// the cost with its net amount, tax, and breakdown in one statement.
// Invoices, OCPI, the portal, and reports read the stored breakdown and never
// recompute a session. The math is the pricing engine (priceSessionCost in
// @evtivity/lib/pricing-engine); this module only loads its inputs.

import type { CsmsStopReason } from '@evtivity/lib/session-end-reason';
import type postgres from 'postgres';
import { sessionEnergyWhAt } from './session-measurement.js';
import {
  chargedCostBreakdown,
  isTaxBasis,
  priceSessionCost,
  reservationHoldingMinutes,
  resolveTaxBasis,
} from '@evtivity/lib';
import type {
  LimitPause,
  ChargingKind,
  SessionCostBreakdown,
  SessionSegmentInput,
  TariffInput,
  TaxBasis,
} from '@evtivity/lib';
import { getIdlingGracePeriodMinutes } from './idling-setting.js';
import { toDate, toDateOrNull } from './raw-timestamp.js';
import type { RawTimestamp } from './raw-timestamp.js';
import {
  getPricingHolidays,
  loadGroupPricingAtStation,
  pickTariff,
  resolveStationTariff,
} from './tariff-resolution.js';

/** The tariff columns copied onto a session or a tariff segment. */
export interface TariffPriceSnapshot {
  id: string;
  pricePerKwh: string | null;
  pricePerMinute: string | null;
  pricePerSession: string | null;
  idleFeePricePerMinute: string | null;
  reservationFeePerMinute: string | null;
  taxRate: string | null;
  /** Tariff current limit, A per phase; null: no limit. */
  maxCurrentA: string | null;
  /** Tariff load priority, 1 to 10; null: none (counts as 5). */
  loadPriority: number | null;
}

/** The reservation fee of a booking, in the tax basis it was stored in. */
export interface BookedReservationFee {
  pricePerMinute: string;
  taxRate: string | null;
  basis: TaxBasis;
}

/** The stored terms of a reservation row, null for one without them. No fee stored is a fee of 0. */
function bookedReservationFee(row: Record<string, unknown>): BookedReservationFee | null {
  if (!isTaxBasis(row['fee_tax_basis'])) return null;
  return {
    pricePerMinute: toPrice(row['fee_per_minute']) ?? '0',
    taxRate: toPrice(row['fee_tax_rate']),
    basis: row['fee_tax_basis'],
  };
}

/**
 * The tariff with the reservation fee the session is billed: the booked one of its
 * reservation, else the tariff's own. For deciding whether the session costs anything.
 */
export async function withBookedReservationFee(
  sql: postgres.Sql,
  sessionId: string,
  tariff: TariffPriceSnapshot,
): Promise<TariffPriceSnapshot> {
  const [row] = await sql`
    SELECT r.fee_tax_basis, r.fee_tax_rate, r.fee_per_minute
    FROM charging_sessions s
    JOIN reservations r ON r.id = s.reservation_id
    WHERE s.id = ${sessionId}
  `;
  const fee = row == null ? null : bookedReservationFee(row);
  return fee == null ? tariff : { ...tariff, reservationFeePerMinute: fee.pricePerMinute };
}

/** What a session is priced from, as loadSessionPricing reads it. */
export interface SessionPricingRow {
  id: string;
  startedAt: Date;
  tariffId: string | null;
  basis: TaxBasis;
  tariff: TariffInput;
  /** The tariff current limit snapshot, A per phase; null: no limit. */
  tariffMaxCurrentA: string | null;
  /** The tariff load priority snapshot, 1 to 10; null: none recorded. */
  tariffLoadPriority: number | null;
  idleStartedAt: Date | null;
  idleMinutes: number;
  /** The reservation's start (or creation) when the session fulfilled one. */
  reservationReferenceAt: Date | null;
  /** The fee terms the reservation was booked on; null: none stored, the tariff's fee counts. */
  reservationFee: BookedReservationFee | null;
  /** The most the session can be billed (a guest's card authorization), or null. */
  costCeilingCents: number | null;
  /** Times the station paused the session at a cost limit of the CSMS: not billed as charging. */
  limitPauses: LimitPause[];
}

/** A numeric column as postgres returns it (a string), or a number. */
function toPrice(value: unknown): string | null {
  if (typeof value === 'string') return value;
  return typeof value === 'number' ? String(value) : null;
}

/**
 * The pricing inputs of a session, or null when the session does not exist or
 * has not started. The reservation fee comes from the session snapshot; a
 * snapshot written by a release before 0111 (tax_basis null) has none, so its
 * tariff's fee is read, as that release did, until such sessions have ended.
 */
export async function loadSessionPricing(
  sql: postgres.Sql,
  sessionId: string,
): Promise<SessionPricingRow | null> {
  const rows = await sql`
    SELECT s.id, s.started_at, s.tariff_id, s.tax_basis,
           s.tariff_price_per_kwh, s.tariff_price_per_minute, s.tariff_price_per_session,
           s.tariff_idle_fee_price_per_minute, s.tariff_tax_rate, s.tariff_max_current_a,
           s.tariff_load_priority,
           CASE WHEN s.tax_basis IS NULL THEN t.reservation_fee_per_minute
                ELSE s.tariff_reservation_fee_per_minute END AS reservation_fee_per_minute,
           s.idle_started_at, s.idle_minutes, 
           -- Only a guest's hold and a prepaid balance cap the price here; a money limit does in
           -- chargeUnderLimits.
           CASE WHEN s.billing_mode IS NULL THEN s.cost_ceiling_cents END AS cost_ceiling_cents,
           s.limit_pauses,
           COALESCE(r.starts_at, r.created_at) AS reservation_reference_at,
           r.fee_tax_basis, r.fee_tax_rate, r.fee_per_minute
    FROM charging_sessions s
    LEFT JOIN tariffs t ON t.id = s.tariff_id
    LEFT JOIN reservations r ON r.id = s.reservation_id
    WHERE s.id = ${sessionId}
  `;
  const row = rows[0];
  const startedAt = toDateOrNull(row?.started_at as RawTimestamp);
  if (row == null || startedAt == null) return null;
  return {
    id: row.id as string,
    startedAt,
    tariffId: (row.tariff_id as string | null) ?? null,
    basis: resolveTaxBasis(row.tax_basis),
    tariff: {
      pricePerKwh: toPrice(row.tariff_price_per_kwh),
      pricePerMinute: toPrice(row.tariff_price_per_minute),
      pricePerSession: toPrice(row.tariff_price_per_session),
      idleFeePricePerMinute: toPrice(row.tariff_idle_fee_price_per_minute),
      reservationFeePerMinute: toPrice(row.reservation_fee_per_minute),
      taxRate: toPrice(row.tariff_tax_rate),
    },
    tariffMaxCurrentA: toPrice(row.tariff_max_current_a),
    tariffLoadPriority: (row.tariff_load_priority as number | null) ?? null,
    idleStartedAt: toDateOrNull(row.idle_started_at as RawTimestamp),
    idleMinutes: Number(row.idle_minutes ?? 0),
    reservationReferenceAt: toDateOrNull(row.reservation_reference_at as RawTimestamp),
    reservationFee: bookedReservationFee(row),
    costCeilingCents: row.cost_ceiling_cents != null ? Number(row.cost_ceiling_cents) : null,
    limitPauses: ((row.limit_pauses ?? []) as Array<{ from: string; to: string | null }>).map(
      (pause) => ({ from: new Date(pause.from), to: pause.to == null ? null : new Date(pause.to) }),
    ),
  };
}

/**
 * Idle minutes of a session at `at`: the accumulated minutes plus an open idle
 * period. An idle period that opened after `at` adds nothing (never a negative
 * amount, finding B11).
 */
export function sessionIdleMinutesAt(
  session: { idleStartedAt: Date | null; idleMinutes: number },
  at: Date,
): number {
  if (session.idleStartedAt == null) return session.idleMinutes;
  return (
    session.idleMinutes + Math.max(0, (at.getTime() - session.idleStartedAt.getTime()) / 60000)
  );
}

/**
 * The time a station event applies at for tariff resolution and segment
 * switches (finding B5): its own timestamp, at most `now` (a station clock
 * ahead of the CSMS never selects a future tariff); `now` for a missing or
 * invalid timestamp.
 */
export function eventTimeAtMostNow(
  timestamp: string | Date | null | undefined,
  now: Date = new Date(),
): Date {
  const ms = timestamp == null ? Number.NaN : new Date(timestamp).getTime();
  return Number.isNaN(ms) || ms > now.getTime() ? now : new Date(ms);
}

/** Minutes a reservation held the EVSE before the session started, counted as its no-show fee. */
export function sessionHoldingMinutes(session: SessionPricingRow): number {
  const from = session.reservationReferenceAt;
  if (from == null) return 0;
  return reservationHoldingMinutes({
    startsAt: from,
    createdAt: from,
    expiresAt: session.startedAt,
  });
}

/**
 * The tariff segments of a session with their price snapshots, in start
 * order. A segment opened by a release before 0111 has no snapshot
 * (price_snapshot false); it is priced from its tariff, as that release did.
 */
async function loadSegments(sql: postgres.Sql, sessionId: string): Promise<SessionSegmentInput[]> {
  const rows = await sql`
    SELECT sts.started_at, sts.ended_at, sts.energy_wh_start, sts.energy_wh_end,
           sts.idle_minutes,
           CASE WHEN sts.price_snapshot THEN sts.price_per_kwh ELSE t.price_per_kwh END AS price_per_kwh,
           CASE WHEN sts.price_snapshot THEN sts.price_per_minute ELSE t.price_per_minute END AS price_per_minute,
           CASE WHEN sts.price_snapshot THEN sts.price_per_session ELSE t.price_per_session END AS price_per_session,
           CASE WHEN sts.price_snapshot THEN sts.idle_fee_price_per_minute ELSE t.idle_fee_price_per_minute END AS idle_fee_price_per_minute,
           CASE WHEN sts.price_snapshot THEN sts.reservation_fee_per_minute ELSE t.reservation_fee_per_minute END AS reservation_fee_per_minute,
           CASE WHEN sts.price_snapshot THEN sts.tax_rate ELSE t.tax_rate END AS tax_rate
    FROM session_tariff_segments sts
    JOIN tariffs t ON t.id = sts.tariff_id
    WHERE sts.session_id = ${sessionId}
    ORDER BY sts.started_at, sts.id
  `;
  return rows.map((seg) => ({
    tariff: {
      pricePerKwh: toPrice(seg.price_per_kwh),
      pricePerMinute: toPrice(seg.price_per_minute),
      pricePerSession: toPrice(seg.price_per_session),
      idleFeePricePerMinute: toPrice(seg.idle_fee_price_per_minute),
      reservationFeePerMinute: toPrice(seg.reservation_fee_per_minute),
      taxRate: toPrice(seg.tax_rate),
    },
    startedAt: toDate(seg.started_at as Date | string),
    endedAt: toDateOrNull(seg.ended_at as RawTimestamp),
    energyWhStart: Number(seg.energy_wh_start ?? 0),
    energyWhEnd: seg.energy_wh_end != null ? Number(seg.energy_wh_end) : null,
    idleMinutes: Number(seg.idle_minutes ?? 0),
  }));
}

/**
 * A session's segments as they stand at `at` (findings B6 and B8): a segment
 * other than the first that starts at or after `at` does not exist yet (a
 * switch at wall clock after an end the station reports later), and the
 * latest remaining segment is open at `at` when it ended after `at` or has
 * not ended. The Ended projection stores the same view (closeSegmentsAt).
 */
export function segmentsAt(segments: SessionSegmentInput[], at: Date): SessionSegmentInput[] {
  const atMs = at.getTime();
  const kept = segments.filter((seg, index) => index === 0 || seg.startedAt.getTime() < atMs);
  const last = kept[kept.length - 1];
  if (last != null && last.endedAt != null && last.endedAt.getTime() > atMs) {
    kept[kept.length - 1] = { ...last, endedAt: null, energyWhEnd: null, idleMinutes: 0 };
  }
  return kept;
}

/**
 * The cost of a session at `at` with `energyWh` delivered: its tariff
 * segments when the session has more than one (whatever the split billing
 * setting is now, finding B8), else its tariff snapshot, with the idle grace period and the
 * reservation holding fee, at most the session's cost ceiling (a guest's card
 * authorization or a prepaid token's credit: the tariff price above it is
 * kept in pricedGrossCents and not billed). Null for a session without a tariff snapshot (not billed, such
 * as free vend or no pricing).
 */
export async function priceSession(
  sql: postgres.Sql,
  session: SessionPricingRow,
  at: Date,
  energyWh: number,
): Promise<SessionCostBreakdown | null> {
  if (session.tariffId == null) return null;
  const [gracePeriodMinutes, allSegments] = await Promise.all([
    getIdlingGracePeriodMinutes(),
    loadSegments(sql, session.id),
  ]);
  const segments = segmentsAt(allSegments, at);
  return priceSessionCost({
    basis: session.basis,
    tariff: session.tariff,
    startedAt: session.startedAt,
    at,
    energyWh,
    idleMinutes: sessionIdleMinutesAt(session, at),
    gracePeriodMinutes,
    pauses: session.limitPauses,
    reservationHoldingMinutes: sessionHoldingMinutes(session),
    reservationFee: session.reservationFee,
    segments,
    ceilingCents: session.costCeilingCents,
  }).breakdown;
}

/** loadSessionPricing then priceSession. Null for an unknown, unstarted, or unpriced session. */
export async function priceSessionAt(
  sql: postgres.Sql,
  sessionId: string,
  at: Date,
  energyWh: number,
): Promise<SessionCostBreakdown | null> {
  const session = await loadSessionPricing(sql, sessionId);
  return session == null ? null : priceSession(sql, session, at, energyWh);
}

/** A cost of zero, for sessions ended without charging (faulted by the payment gate). */
export function zeroCostBreakdown(basis: TaxBasis): SessionCostBreakdown {
  return chargedCostBreakdown(0, 0, basis);
}

/**
 * Fault an active session that ended without the station closing it (a stale
 * session, a transaction the station no longer knows) and bill it nothing:
 * final and running cost, net, and tax 0 with a zero breakdown in the
 * session's basis, like the payment gate's stop. Only an `active` session
 * changes (P5), so one that ended meanwhile keeps its own end and cost.
 * Returns whether this call faulted the session. The caller cancels the open
 * hold. With `notUpdatedSince`, the session changes only while its last
 * update is at or before that time, so a session a meter value or event
 * refreshed after the caller read it (the stale cleanup) is left running.
 */
export async function faultUnbilledSession(
  sql: postgres.Sql,
  input: {
    sessionId: string;
    reason: CsmsStopReason;
    endedAt: Date | string;
    notUpdatedSince?: Date;
  },
): Promise<boolean> {
  const endedAt = input.endedAt instanceof Date ? input.endedAt.toISOString() : input.endedAt;
  const notUpdatedSince = input.notUpdatedSince?.toISOString() ?? null;
  const rows = await sql`
    UPDATE charging_sessions
    SET status = 'faulted',
        stopped_reason = ${input.reason},
        ended_at = ${endedAt},
        final_cost_cents = 0,
        current_cost_cents = 0,
        net_cents = 0,
        tax_cents = 0,
        cost_breakdown = jsonb_set(
          ${sql.json(zeroCostBreakdown('net'))}::jsonb,
          '{basis}',
          to_jsonb(COALESCE(tax_basis, 'net'))
        ),
        updated_at = now()
    WHERE id = ${input.sessionId} AND status = 'active'
      AND (${notUpdatedSince}::timestamptz IS NULL OR updated_at <= ${notUpdatedSince}::timestamptz)
    RETURNING id
  `;
  return rows.length > 0;
}

/**
 * Store the running cost of an active session with its split. Returns false
 * when the session is no longer active (a late meter value), which changes
 * nothing.
 */
export async function storeRunningCost(
  sql: postgres.Sql | postgres.TransactionSql,
  sessionId: string,
  breakdown: SessionCostBreakdown,
): Promise<boolean> {
  const rows = await sql`
    UPDATE charging_sessions
    SET current_cost_cents = ${breakdown.grossCents},
        net_cents = ${breakdown.netCents},
        tax_cents = ${breakdown.taxCents},
        cost_breakdown = ${sql.json(breakdown)},
        updated_at = now()
    WHERE id = ${sessionId} AND status = 'active'
    RETURNING id
  `;
  return rows.length > 0;
}

/** Store the final cost of a session (and the same running cost) with its split. */
export async function storeFinalCost(
  sql: postgres.Sql | postgres.TransactionSql,
  sessionId: string,
  breakdown: SessionCostBreakdown,
): Promise<void> {
  await sql`
    UPDATE charging_sessions
    SET final_cost_cents = ${breakdown.grossCents},
        current_cost_cents = ${breakdown.grossCents},
        net_cents = ${breakdown.netCents},
        tax_cents = ${breakdown.taxCents},
        cost_breakdown = ${sql.json(breakdown)},
        updated_at = now()
    WHERE id = ${sessionId}
  `;
}

/**
 * Copy a tariff's prices, its pricing group and the company tax basis onto a
 * session (the snapshot it is priced from; split billing switches resolve
 * within that group). One UPDATE, safe to run again. The session's
 * first tariff segment is opened by openFirstTariffSegment.
 */
export async function snapshotSessionTariff(
  sql: postgres.Sql,
  sessionId: string,
  tariff: TariffPriceSnapshot,
  basis: TaxBasis,
): Promise<void> {
  await sql`
    UPDATE charging_sessions
    SET tariff_id = ${tariff.id},
        tariff_price_per_kwh = ${tariff.pricePerKwh},
        tariff_price_per_minute = ${tariff.pricePerMinute},
        tariff_price_per_session = ${tariff.pricePerSession},
        tariff_idle_fee_price_per_minute = ${tariff.idleFeePricePerMinute},
        tariff_reservation_fee_per_minute = ${tariff.reservationFeePerMinute},
        tariff_tax_rate = ${tariff.taxRate},
        tariff_max_current_a = ${tariff.maxCurrentA},
        tariff_load_priority = ${tariff.loadPriority},
        pricing_group_id = (SELECT pricing_group_id FROM tariffs WHERE id = ${tariff.id}),
        tax_basis = ${basis},
        updated_at = now()
    WHERE id = ${sessionId}
  `;
}

/**
 * Open a session's first tariff segment with the prices of its tariff. One
 * INSERT; a session that already has an open segment keeps it (the partial
 * unique index of migration 0330 allows one open segment per session).
 */
export async function openFirstTariffSegment(
  sql: postgres.Sql,
  sessionId: string,
  tariff: TariffPriceSnapshot,
  startedAt: string | Date,
): Promise<void> {
  await insertSegment(sql, sessionId, tariff, startedAt, 0);
}

async function insertSegment(
  sql: postgres.Sql,
  sessionId: string,
  tariff: TariffPriceSnapshot,
  startedAt: string | Date,
  energyWhStart: number,
): Promise<void> {
  await sql`
    INSERT INTO session_tariff_segments (
      session_id, tariff_id, started_at, energy_wh_start, price_snapshot,
      price_per_kwh, price_per_minute, price_per_session, idle_fee_price_per_minute,
      reservation_fee_per_minute, tax_rate, max_current_a, load_priority
    )
    VALUES (
      ${sessionId}, ${tariff.id}, ${startedAt}, ${energyWhStart}, true,
      ${tariff.pricePerKwh}, ${tariff.pricePerMinute}, ${tariff.pricePerSession},
      ${tariff.idleFeePricePerMinute}, ${tariff.reservationFeePerMinute}, ${tariff.taxRate},
      ${tariff.maxCurrentA}, ${tariff.loadPriority}
    )
    ON CONFLICT (session_id) WHERE ended_at IS NULL DO NOTHING
  `;
}

/**
 * Prices a session from the tariff of its driver when the driver is linked
 * after the start: a 2.1 transaction started at plug-in without an idToken
 * (E02, TxStartPoint EVConnected) is snapshotted at Started without a driver,
 * so a driver-specific tariff (driver or fleet pricing group) was not applied.
 * The session belongs to that driver from its start, so the tariff the driver
 * resolves at the session start replaces the session snapshot, and every
 * tariff segment is re-priced from the tariff the driver resolves at that
 * segment's start and energy (one segment unless split billing switched
 * already). A session without segments gets its first one. Nothing changes
 * when the driver resolves the tariff the session already has. One
 * transaction under the session row lock; safe to run again (the second run
 * finds the driver's tariff). Returns whether the snapshot was replaced. A
 * fleet RFID card no member holds is priced the same way by its fleet
 * (`fleetUuid`, no driver).
 */
export async function repriceSessionForDriver(
  sql: postgres.Sql,
  params: {
    sessionId: string;
    stationUuid: string;
    driverUuid: string | null;
    /** A fleet RFID card no member holds (no driver): the fleet that prices it. */
    fleetUuid?: string | null;
    basis: TaxBasis;
  },
): Promise<boolean> {
  return sql.begin(async (tx) => {
    const txSql = tx as unknown as postgres.Sql;
    const [session] = await txSql`
      SELECT started_at, tariff_id, tax_basis, charging_kind FROM charging_sessions
      WHERE id = ${params.sessionId}
      FOR UPDATE
    `;
    if (session == null) return false;
    return repriceLocked(txSql, params, {
      startedAt: new Date(session.started_at as string | Date),
      tariffId: session.tariff_id as string | null,
      taxBasis: session.tax_basis as TaxBasis | null,
      chargingKind: kindOf(session.charging_kind),
    });
  });
}

function kindOf(value: unknown): ChargingKind | null {
  return value === 'ac' || value === 'dc' ? value : null;
}

/**
 * Prices a session at its charging kind once a mixed EVSE names the
 * connector after the start: until then the
 * session was priced from the Both tariffs only. Stores the kind (only while
 * it is null) and re-prices the snapshot and every segment from the start
 * within the pricing group the session started in (an assignment change
 * applies to the next session only). With split billing on, a tariff window
 * of the kind that began during the open segment (the Both tariff did not
 * change there, so no switch was made) gets its segment from where it began
 * (openMissedKindBoundaries). One transaction under the session row lock,
 * then the boundary switches. Returns whether anything was re-priced.
 */
export async function repriceSessionForChargingKind(
  sql: postgres.Sql,
  params: {
    sessionId: string;
    stationUuid: string;
    chargingKind: ChargingKind;
    basis: TaxBasis;
    /** pricing.splitBillingEnabled, read by the caller. */
    splitBilling?: boolean;
    /** The end of the boundary search. Default now. */
    at?: Date;
  },
): Promise<boolean> {
  const locked = await sql.begin(async (tx) => {
    const txSql = tx as unknown as postgres.Sql;
    const [session] = await txSql`
      SELECT started_at, tariff_id, tax_basis, charging_kind, driver_id, status, pricing_group_id,
             (SELECT dt.fleet_id FROM driver_tokens dt WHERE dt.id = token_id) AS card_fleet_id
      FROM charging_sessions
      WHERE id = ${params.sessionId}
      FOR UPDATE
    `;
    if (session == null || session.status !== 'active') return null;
    if (kindOf(session.charging_kind) != null) return null;
    await txSql`
      UPDATE charging_sessions SET charging_kind = ${params.chargingKind}
      WHERE id = ${params.sessionId}
    `;
    const pricingGroupId = (session.pricing_group_id as string | null) ?? null;
    const repriced = await repriceLocked(
      txSql,
      {
        sessionId: params.sessionId,
        stationUuid: params.stationUuid,
        driverUuid: (session.driver_id as string | null) ?? null,
        ...(session.card_fleet_id != null ? { fleetUuid: session.card_fleet_id as string } : {}),
        basis: params.basis,
      },
      {
        startedAt: new Date(session.started_at as string | Date),
        tariffId: session.tariff_id as string | null,
        taxBasis: session.tax_basis as TaxBasis | null,
        chargingKind: params.chargingKind,
        pricingGroupId,
        walkSegments: true,
      },
    );
    return { repriced, pricingGroupId };
  });
  if (locked == null) return false;
  let switched = false;
  if (params.splitBilling === true && locked.pricingGroupId != null) {
    switched = await openMissedKindBoundaries(sql, {
      sessionId: params.sessionId,
      stationUuid: params.stationUuid,
      chargingKind: params.chargingKind,
      pricingGroupId: locked.pricingGroupId,
      until: params.at ?? new Date(),
    });
  }
  return locked.repriced || switched;
}

/** The longest open segment searched for missed boundaries, in minute steps. */
const KIND_BOUNDARY_SEARCH_MAX_MINUTES = 7 * 24 * 60;

/**
 * Split billing opens a segment only when the session's resolved tariff
 * changes, and before the connector was named that was the Both tariff. A
 * window of the kind that began during the open segment (a DC peak tariff at
 * 18:00 while the Both default stayed) therefore has no segment. This walks
 * the open segment minute by minute within the session's group and switches
 * at each minute the kind's tariff changes, with the session energy of the
 * last register reading at or before it. Energy thresholds are not searched:
 * the next meter reading switches them. Returns whether it switched.
 */
async function openMissedKindBoundaries(
  sql: postgres.Sql,
  params: {
    sessionId: string;
    stationUuid: string;
    chargingKind: ChargingKind;
    pricingGroupId: string;
    until: Date;
  },
): Promise<boolean> {
  const [open] = await sql`
    SELECT tariff_id, started_at, energy_wh_start FROM session_tariff_segments
    WHERE session_id = ${params.sessionId} AND ended_at IS NULL
  `;
  if (open == null) return false;
  const pricing = await loadGroupPricingAtStation(params.pricingGroupId, params.stationUuid, sql);
  if (pricing == null || pricing.tariffs.length === 0) return false;
  const holidays = await getPricingHolidays(sql);
  const minuteMs = 60_000;
  const startMs = new Date(open.started_at as string | Date).getTime();
  const energyStartKwh = Number(open.energy_wh_start ?? 0) / 1000;
  const lastMs = Math.min(
    params.until.getTime(),
    startMs + KIND_BOUNDARY_SEARCH_MAX_MINUTES * minuteMs,
  );
  let currentId = open.tariff_id as string;
  let switched = false;
  for (let t = Math.floor(startMs / minuteMs) * minuteMs + minuteMs; t <= lastMs; t += minuteMs) {
    const at = new Date(t);
    const tariff = pickTariff(
      pricing.tariffs,
      {
        at,
        timezone: pricing.timezone,
        sessionEnergyKwh: energyStartKwh,
        chargingKind: params.chargingKind,
        siteId: pricing.siteId,
      },
      holidays,
    );
    if (tariff == null || tariff.id === currentId) continue;
    const energyWh = await sessionEnergyWhAt(sql, params.sessionId, at);
    const result = await switchTariffSegment(sql, {
      sessionId: params.sessionId,
      tariff,
      at,
      energyWh,
    });
    if (result == null) break;
    currentId = tariff.id;
    switched = true;
  }
  return switched;
}

/** The re-price of a locked session from its start (driver link or charging kind). */
async function repriceLocked(
  txSql: postgres.Sql,
  params: {
    sessionId: string;
    stationUuid: string;
    driverUuid: string | null;
    fleetUuid?: string | null;
    basis: TaxBasis;
  },
  session: {
    startedAt: Date;
    tariffId: string | null;
    taxBasis: TaxBasis | null;
    chargingKind: ChargingKind | null;
    /** Resolve only in this group (the one the session started in). Absent: the chain. */
    pricingGroupId?: string | null;
    /** Re-price the later segments also when the start tariff does not change. */
    walkSegments?: boolean;
  },
): Promise<boolean> {
  // A free vend session starts without a tariff and gets none later: a
  // connector or a driver named after the start gave it a price to show.
  const [row] = await txSql`SELECT free_vend FROM charging_sessions WHERE id = ${params.sessionId}`;
  if (row?.free_vend === true) return false;
  const startedAt = session.startedAt;
  const tariff = await resolveStationTariff(
    {
      stationUuid: params.stationUuid,
      driverUuid: params.driverUuid,
      ...(params.fleetUuid != null ? { fleetUuid: params.fleetUuid } : {}),
      at: startedAt,
      chargingKind: session.chargingKind,
      ...(session.pricingGroupId != null ? { pricingGroupId: session.pricingGroupId } : {}),
    },
    txSql,
  );
  if (tariff == null) return false;
  const startChanged = tariff.id !== session.tariffId;
  if (!startChanged && session.walkSegments !== true) return false;
  if (startChanged) {
    // The tax basis stays the one stamped at Started.
    const basis = session.taxBasis ?? params.basis;
    await snapshotSessionTariff(txSql, params.sessionId, tariff, basis);
  }
  const segments = await txSql`
    SELECT id, tariff_id, started_at, energy_wh_start FROM session_tariff_segments
    WHERE session_id = ${params.sessionId}
    ORDER BY started_at, id
  `;
  if (segments.length === 0) {
    if (!startChanged) return false;
    await insertSegment(txSql, params.sessionId, tariff, startedAt.toISOString(), 0);
    return true;
  }
  let changed = startChanged;
  for (const [index, segment] of segments.entries()) {
    const segmentTariff =
      index === 0
        ? tariff
        : await resolveStationTariff(
            {
              stationUuid: params.stationUuid,
              driverUuid: params.driverUuid,
              ...(params.fleetUuid != null ? { fleetUuid: params.fleetUuid } : {}),
              at: new Date(segment.started_at as string | Date),
              sessionEnergyKwh: Number(segment.energy_wh_start ?? 0) / 1000,
              chargingKind: session.chargingKind,
              // The later segments resolve within the new group, as the
              // split billing switches do from now on.
              pricingGroupId: tariff.pricingGroup.id,
            },
            txSql,
          );
    if (segmentTariff == null) continue;
    if (!startChanged && segment.tariff_id === segmentTariff.id) continue;
    changed = true;
    await txSql`
      UPDATE session_tariff_segments
      SET tariff_id = ${segmentTariff.id},
          price_snapshot = true,
          price_per_kwh = ${segmentTariff.pricePerKwh},
          price_per_minute = ${segmentTariff.pricePerMinute},
          price_per_session = ${segmentTariff.pricePerSession},
          idle_fee_price_per_minute = ${segmentTariff.idleFeePricePerMinute},
          reservation_fee_per_minute = ${segmentTariff.reservationFeePerMinute},
          tax_rate = ${segmentTariff.taxRate},
          max_current_a = ${segmentTariff.maxCurrentA},
          load_priority = ${segmentTariff.loadPriority}
      WHERE id = ${segment.id as number}
    `;
  }
  return changed;
}

/**
 * Ends a session's tariff segments at `at` (the Ended projection, the stale
 * session cleanup, and the re-bill; findings B6 and B11): every segment other
 * than the first that starts at or after `at` is removed (a switch the
 * tariff boundary job made at wall clock after the end the station reports
 * later), and the latest remaining segment is closed at `at` with `energyWh`
 * and the session idle not attributed to the other segments. One transaction
 * under the session row lock, so it never interleaves with a segment switch.
 * Safe to run again with the same values.
 */
export async function closeSegmentsAt(
  sql: postgres.Sql,
  sessionId: string,
  at: Date,
  energyWh: number,
  sessionIdleMinutes: number,
): Promise<void> {
  const atIso = at.toISOString();
  await sql.begin(async (tx) => {
    const txSql = tx as unknown as postgres.Sql;
    await txSql`SELECT id FROM charging_sessions WHERE id = ${sessionId} FOR UPDATE`;
    const segments = await txSql`
      SELECT id, started_at FROM session_tariff_segments
      WHERE session_id = ${sessionId}
      ORDER BY started_at, id
    `;
    const first = segments[0];
    if (first == null) return;
    const atMs = at.getTime();
    const later = segments
      .slice(1)
      .filter((seg) => new Date(seg.started_at as string | Date).getTime() >= atMs)
      .map((seg) => seg.id as number);
    if (later.length > 0) {
      await txSql`DELETE FROM session_tariff_segments WHERE id = ANY(${later}::int[])`;
    }
    const remaining = segments.filter((seg) => !later.includes(seg.id as number));
    const last = remaining[remaining.length - 1] ?? first;
    const [otherIdle] = await txSql`
      SELECT COALESCE(SUM(idle_minutes), 0)::text AS total
      FROM session_tariff_segments
      WHERE session_id = ${sessionId} AND id <> ${last.id as number}
    `;
    const segmentIdle = Math.max(0, sessionIdleMinutes - Number(otherIdle?.total ?? 0));
    await txSql`
      UPDATE session_tariff_segments
      SET ended_at = ${atIso},
          energy_wh_end = GREATEST(energy_wh_start, ${energyWh}::numeric),
          duration_minutes = GREATEST(0, EXTRACT(EPOCH FROM (${atIso}::timestamptz - started_at)) / 60),
          idle_minutes = ${segmentIdle}
      WHERE id = ${last.id as number}
    `;
  });
}

/**
 * Split billing: closes the open segment of an active session at `at` and
 * opens one priced from `tariff` at `at` with `energyWh` (finding B1). One
 * transaction under the session row lock (SELECT ... FOR UPDATE), so the
 * tariff boundary job and a MeterValues projection never switch the same
 * session at once: the second waits, then finds the new segment open with the
 * tariff it resolved and does nothing. The close is a compare-and-set on the
 * open segment's id, and the new segment is inserted only when that close
 * changed a row. Nothing changes when the open segment already has `tariff`,
 * when `at` is not after the open segment's start (an older reading after a
 * newer switch, findings B5 and B6), or when the session is not active. The
 * closing segment gets the session idle at `at` not yet attributed to closed
 * segments. The session's own tariff snapshot stays the one it started with.
 * Returns the tariff of the segment it closed, or null when it switched
 * nothing.
 *
 * `readingEnergyWh` (MeterValues only): the session energy at the reading
 * `at` is the time of, when that reading is the newest projected register
 * reading (not stale). When it switches nothing because `at` is at or before
 * the open segment's start, and the open segment is not the first, a reading
 * above the open segment's starting energy moves the boundary energy up to it
 * (the closed segment's end and the open segment's start): that energy was
 * delivered before the boundary. This happens when the boundary job switched
 * at wall clock with the energy of an older reading and the reading taken at
 * the boundary arrives just after (TC-T2-06). A reading after the boundary
 * cannot be known yet: the reading is the newest one and not after the
 * boundary.
 */
export async function switchTariffSegment(
  sql: postgres.Sql,
  params: {
    sessionId: string;
    tariff: TariffPriceSnapshot;
    at: Date;
    energyWh: number;
    readingEnergyWh?: number | null;
  },
): Promise<{ fromTariffId: string } | null> {
  // Most calls find the open segment on the tariff already (every MeterValues
  // with split billing on, every boundary job tick): a read without the lock
  // skips the transaction then. The lock below decides the switch.
  const [current] = await sql`
    SELECT tariff_id, started_at, energy_wh_start FROM session_tariff_segments
    WHERE session_id = ${params.sessionId} AND ended_at IS NULL
  `;
  if (current == null) return null;
  const readingEnergyWh = params.readingEnergyWh ?? null;
  const raisesBoundary = (open: Record<string, unknown>): boolean =>
    readingEnergyWh != null &&
    params.at.getTime() <= new Date(open.started_at as string | Date).getTime() &&
    readingEnergyWh > Number(open.energy_wh_start ?? 0);
  if (current.tariff_id === params.tariff.id && !raisesBoundary(current)) return null;
  return sql.begin(async (tx) => {
    const txSql = tx as unknown as postgres.Sql;
    const [session] = await txSql`
      SELECT idle_started_at, idle_minutes FROM charging_sessions
      WHERE id = ${params.sessionId} AND status = 'active'
      FOR UPDATE
    `;
    if (session == null) return null;
    const [open] = await txSql`
      SELECT id, tariff_id, started_at, energy_wh_start FROM session_tariff_segments
      WHERE session_id = ${params.sessionId} AND ended_at IS NULL
    `;
    if (open == null) return null;
    const openStartedAt = new Date(open.started_at as string | Date);
    if (open.tariff_id === params.tariff.id || params.at.getTime() <= openStartedAt.getTime()) {
      if (readingEnergyWh != null && raisesBoundary(open)) {
        // Not the first segment: the previous one ends where the open one
        // starts, at the same energy (the switch wrote both).
        const raised = await txSql`
          UPDATE session_tariff_segments
          SET energy_wh_end = ${readingEnergyWh}
          WHERE session_id = ${params.sessionId} AND id <> ${open.id as number}
            AND ended_at = (SELECT started_at FROM session_tariff_segments WHERE id = ${open.id as number})
            AND energy_wh_end < ${readingEnergyWh}
          RETURNING id
        `;
        if (raised.length > 0) {
          await txSql`
            UPDATE session_tariff_segments
            SET energy_wh_start = ${readingEnergyWh}
            WHERE id = ${open.id as number} AND ended_at IS NULL
          `;
        }
      }
      return null;
    }
    const [closedIdle] = await txSql`
      SELECT COALESCE(SUM(idle_minutes), 0)::text AS total
      FROM session_tariff_segments
      WHERE session_id = ${params.sessionId} AND ended_at IS NOT NULL
    `;
    const sessionIdle = sessionIdleMinutesAt(
      {
        idleStartedAt:
          session.idle_started_at != null
            ? new Date(session.idle_started_at as string | Date)
            : null,
        idleMinutes: Number(session.idle_minutes ?? 0),
      },
      params.at,
    );
    const segmentIdle = Math.max(0, sessionIdle - Number(closedIdle?.total ?? 0));
    // The energy at the switch is never below the open segment's start.
    const energyWh = Math.max(params.energyWh, Number(open.energy_wh_start ?? 0));
    const atIso = params.at.toISOString();
    const closed = await txSql`
      UPDATE session_tariff_segments
      SET ended_at = ${atIso},
          energy_wh_end = ${energyWh},
          duration_minutes = EXTRACT(EPOCH FROM (${atIso}::timestamptz - started_at)) / 60,
          idle_minutes = ${segmentIdle}
      WHERE id = ${open.id as number} AND ended_at IS NULL
      RETURNING id
    `;
    if (closed.length === 0) return null;
    await insertSegment(txSql, params.sessionId, params.tariff, atIso, energyWh);
    return { fromTariffId: open.tariff_id as string };
  });
}
