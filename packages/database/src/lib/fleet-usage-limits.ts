// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { firstReachedLimit, usageRemaining } from '@evtivity/lib/fleet-usage-limits';
import type { UsageLimitKind, UsageLimitState } from '@evtivity/lib/fleet-usage-limits';
import { getCompanyCurrency, getSystemTimezone } from './system-settings.js';
import { getFleetCreditReservationCents } from './fleet-credit-settings.js';
import type { FleetCreditTransaction } from './fleet-credit-limit.js';

type Sql = postgres.Sql | postgres.TransactionSql;

/**
 * Who a start is decided for: the card it uses (its own limits), the fleet
 * the session is billed to on account (the fleet limits) and the member
 * (the fleet's limit for each member). Any of them may be null.
 */
export interface UsageSubject {
  tokenId: string | null;
  /** The fleet that bills the session on account, null for a card-paid session. */
  fleetId: string | null;
  driverId: string | null;
}

export interface UsageOptions {
  /** The session being decided, left out of every count and sum. */
  excludeSessionId?: string | null | undefined;
  /** The transaction being decided (Authorize of a resent start), left out. */
  excludeTransaction?: FleetCreditTransaction | null | undefined;
}

/** Every limit of the subject with its use, and the first one with nothing left. */
export interface UsageLimitsCheck {
  states: UsageLimitState[];
  reached: UsageLimitState | null;
  /** The fleet's alert percent, null without a fleet. */
  alertPercent: number | null;
  /** The cost ceiling of the reserved session as stored, else null. */
  ceilingCents: number | null;
  /** The energy the reserved session may take (Wh), else null. */
  energyLimitWh: number | null;
}

interface CardLimitRow {
  fleet_id: string | null;
  daily_session_limit: number | null;
  concurrent_session_limit: number | null;
  monthly_energy_limit_kwh: number | null;
}

interface FleetLimitRow {
  daily_session_limit: number | null;
  concurrent_session_limit: number | null;
  monthly_energy_limit_kwh: number | null;
  monthly_spend_limit_cents: number | null;
  member_monthly_spend_limit_cents: number | null;
  usage_alert_percent: number;
}

interface Periods {
  timezone: string;
  currency: string;
}

/**
 * How long a start may wait for its payment gate before it counts again in the
 * daily and concurrent counts without a usage slot (a gate that never ran).
 */
export const USAGE_PENDING_WINDOW_MS = 10 * 60_000;

async function periods(): Promise<Periods> {
  const [currency, timezone] = await Promise.all([getCompanyCurrency(), getSystemTimezone()]);
  return { currency, timezone };
}

function exclusion(options: UsageOptions): {
  sessionId: string | null;
  stationId: string | null;
  transactionId: string | null;
} {
  return {
    sessionId: options.excludeSessionId ?? null,
    stationId: options.excludeTransaction?.stationId ?? null,
    transactionId: options.excludeTransaction?.transactionId ?? null,
  };
}

/**
 * The use of one subject: sessions started today, sessions running now,
 * energy of the month (Wh) and spend of the month (cents of the company
 * currency). `where` selects the sessions.
 */
async function queryUse(
  sql: Sql,
  p: Periods,
  options: UsageOptions,
  where: postgres.PendingQuery<postgres.Row[]>,
): Promise<{ daily: number; concurrent: number; energyWh: number; spendCents: number }> {
  const ex = exclusion(options);
  const tz = p.timezone;
  const pendingSeconds = USAGE_PENDING_WINDOW_MS / 1000;
  const [row] = await sql<
    Array<{
      daily: string | null;
      concurrent: string | null;
      energy: string | null;
      spend: string | null;
    }>
  >`
    SELECT
      -- A start the gate refused is not a session of the day: faulted with no
      -- energy and no cost, or faulted by a gate refusal before it got its
      -- usage slot (a 2.x station may deliver energy until the stop lands).
      -- Repeated refusals never use up the daily limit. Another start still
      -- waiting for its gate holds no slot yet: of two starts racing for the
      -- last slot, the first under the fleet lock wins.
      COUNT(*) FILTER (
        WHERE cs.started_at >= (date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz})
          AND NOT (cs.status = 'faulted'
                   AND ((COALESCE(cs.energy_delivered_wh, 0) <= 0
                         AND COALESCE(cs.final_cost_cents, 0) <= 0)
                        OR (cs.usage_slot_at IS NULL
                            AND COALESCE(cs.stopped_reason, '') = ANY(${GATE_REFUSAL_REASONS}::text[]))))
          AND NOT ${pendingGate(sql, pendingSeconds)}
      ) AS daily,
      COUNT(*) FILTER (
        WHERE cs.status = 'active' AND NOT ${pendingGate(sql, pendingSeconds)}
      ) AS concurrent,
      SUM(GREATEST(COALESCE(cs.energy_delivered_wh, 0), 0)) FILTER (
        WHERE cs.started_at >= (date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz})
      ) AS energy,
      SUM(CASE WHEN cs.status = 'active'
               THEN COALESCE(cs.cost_ceiling_cents, GREATEST(COALESCE(cs.current_cost_cents, 0), 0))
               ELSE GREATEST(COALESCE(cs.final_cost_cents, 0), 0) END) FILTER (
        WHERE cs.started_at >= (date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz})
          AND upper(cs.currency) = ${p.currency}
      ) AS spend
    FROM charging_sessions cs
    WHERE ${where}
      AND (cs.status = 'active'
           OR cs.started_at >= (date_trunc('month', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}))
      AND (${ex.sessionId}::text IS NULL OR cs.id <> ${ex.sessionId}::text)
      AND (${ex.stationId}::text IS NULL OR NOT EXISTS (
        SELECT 1 FROM charging_stations st
        WHERE st.id = cs.station_id
          AND st.station_id = ${ex.stationId}::text
          AND cs.transaction_id = ${ex.transactionId}::text
      ))
  `;
  return {
    daily: Number(row?.daily ?? 0),
    concurrent: Number(row?.concurrent ?? 0),
    energyWh: Number(row?.energy ?? 0),
    spendCents: Number(row?.spend ?? 0),
  };
}

/** Stop reasons of a start the payment gate refused (the session is faulted unbilled). */
export const GATE_REFUSAL_REASONS = [
  'UsageLimit',
  'CardChargeScope',
  'AccountCreditLimit',
  'CardMonthlyLimit',
  'MissingPaymentMethod',
];

/** A start still waiting for its gate: active, no usage slot, created within the window. */
function pendingGate(sql: Sql, seconds: number): postgres.PendingQuery<postgres.Row[]> {
  return sql`(cs.status = 'active' AND cs.usage_slot_at IS NULL
    AND cs.created_at > now() - (${seconds} * interval '1 second'))`;
}

/** Gives the session its usage slot once: the guarded update a racing start loses to. */
async function stampUsageSlot(sql: Sql, sessionId: string): Promise<void> {
  await sql`
    UPDATE charging_sessions SET usage_slot_at = now()
    WHERE id = ${sessionId} AND usage_slot_at IS NULL`;
}

function cardHasLimits(card: CardLimitRow): boolean {
  return (
    card.daily_session_limit != null ||
    card.concurrent_session_limit != null ||
    card.monthly_energy_limit_kwh != null
  );
}

function fleetHasLimits(fleet: FleetLimitRow, withMember: boolean): boolean {
  return (
    fleet.daily_session_limit != null ||
    fleet.concurrent_session_limit != null ||
    fleet.monthly_energy_limit_kwh != null ||
    fleet.monthly_spend_limit_cents != null ||
    (withMember && fleet.member_monthly_spend_limit_cents != null)
  );
}

async function loadCard(sql: Sql, tokenId: string | null): Promise<CardLimitRow | null> {
  if (tokenId == null) return null;
  const [card] = await sql<CardLimitRow[]>`
    SELECT fleet_id, daily_session_limit, concurrent_session_limit,
           monthly_energy_limit_kwh
    FROM driver_tokens WHERE id = ${tokenId}
  `;
  return card != null && card.fleet_id != null && cardHasLimits(card) ? card : null;
}

async function loadFleet(sql: Sql, fleetId: string | null): Promise<FleetLimitRow | null> {
  if (fleetId == null) return null;
  const [fleet] = await sql<FleetLimitRow[]>`
    SELECT daily_session_limit, concurrent_session_limit, monthly_energy_limit_kwh,
           monthly_spend_limit_cents, member_monthly_spend_limit_cents, usage_alert_percent
    FROM fleets WHERE id = ${fleetId}
  `;
  return fleet ?? null;
}

/**
 * The account sessions billed to a fleet: stamped `account` for it and
 * without a payment record (card-paid sessions are not the fleet's).
 */
function fleetSessions(sql: Sql, fleetId: string): postgres.PendingQuery<postgres.Row[]> {
  return sql`cs.billing_mode = 'account' AND cs.billing_fleet_id = ${fleetId}
    AND NOT EXISTS (SELECT 1 FROM payment_records pr WHERE pr.session_id = cs.id)`;
}

/**
 * The limits and use of a subject, without a lock (Authorize, OCPI real-time
 * authorization, the portal start, the alerts). Null when no limit applies.
 */
export async function readUsageLimits(
  sql: Sql,
  subject: UsageSubject,
  options: UsageOptions = {},
): Promise<UsageLimitsCheck | null> {
  const [card, fleet] = await Promise.all([
    loadCard(sql, subject.tokenId),
    loadFleet(sql, subject.fleetId),
  ]);
  const withMember = subject.driverId != null;
  const fleetLimited = fleet != null && fleetHasLimits(fleet, withMember);
  if (card == null && !fleetLimited) return null;
  const p = await periods();
  const states: UsageLimitState[] = [];

  if (card != null && subject.tokenId != null) {
    const tokenId = subject.tokenId;
    const use = await queryUse(sql, p, options, sql`cs.token_id = ${tokenId}`);
    if (card.daily_session_limit != null) {
      states.push({
        kind: 'daily_sessions',
        scope: 'card',
        limit: card.daily_session_limit,
        used: use.daily,
      });
    }
    if (card.concurrent_session_limit != null) {
      states.push({
        kind: 'concurrent_sessions',
        scope: 'card',
        limit: card.concurrent_session_limit,
        used: use.concurrent,
      });
    }
    if (card.monthly_energy_limit_kwh != null) {
      states.push({
        kind: 'energy',
        scope: 'card',
        limit: card.monthly_energy_limit_kwh * 1000,
        used: use.energyWh,
      });
    }
  }

  if (fleet != null && fleetLimited && subject.fleetId != null) {
    const fleetId = subject.fleetId;
    const use = await queryUse(sql, p, options, fleetSessions(sql, fleetId));
    if (fleet.daily_session_limit != null) {
      states.push({
        kind: 'daily_sessions',
        scope: 'fleet',
        limit: fleet.daily_session_limit,
        used: use.daily,
      });
    }
    if (fleet.concurrent_session_limit != null) {
      states.push({
        kind: 'concurrent_sessions',
        scope: 'fleet',
        limit: fleet.concurrent_session_limit,
        used: use.concurrent,
      });
    }
    if (fleet.monthly_energy_limit_kwh != null) {
      states.push({
        kind: 'energy',
        scope: 'fleet',
        limit: fleet.monthly_energy_limit_kwh * 1000,
        used: use.energyWh,
      });
    }
    if (fleet.monthly_spend_limit_cents != null) {
      states.push({
        kind: 'pool_spend',
        scope: 'fleet',
        limit: fleet.monthly_spend_limit_cents,
        used: use.spendCents,
      });
    }
    if (withMember && fleet.member_monthly_spend_limit_cents != null && subject.driverId != null) {
      const driverId = subject.driverId;
      const member = await queryUse(
        sql,
        p,
        options,
        sql`${fleetSessions(sql, fleetId)} AND cs.driver_id = ${driverId}`,
      );
      states.push({
        kind: 'member_spend',
        scope: 'member',
        limit: fleet.member_monthly_spend_limit_cents,
        used: member.spendCents,
      });
    }
  }

  return {
    states,
    reached: firstReachedLimit(states),
    alertPercent: fleet?.usage_alert_percent ?? null,
    ceilingCents: null,
    energyLimitWh: null,
  };
}

/** What the session may still spend under the pool and member limits, null for no limit. */
export function spendLeftCents(check: UsageLimitsCheck): number | null {
  const spend = check.states.filter((s) => s.kind === 'pool_spend' || s.kind === 'member_spend');
  if (spend.length === 0) return null;
  return Math.min(...spend.map(usageRemaining));
}

/** What the session may still take under the card and fleet energy limits (Wh), null for none. */
export function energyLeftWh(check: UsageLimitsCheck): number | null {
  const energy = check.states.filter((s) => s.kind === 'energy');
  if (energy.length === 0) return null;
  return Math.min(...energy.map(usageRemaining));
}

/**
 * The usage limit check of a session at its start (the payment gate), under
 * the row lock of the billing fleet and of the card's fleet (in id order, the
 * locks the credit and card checks take), so starts of one fleet are decided
 * one after the other and each counts the ones before it. With
 * `reserveForSessionId`, when nothing is reached, the session's cost ceiling
 * becomes the smaller of its ceiling (else one reservation slice) and the
 * pool and member spend left, and its energy_limit_wh the energy left. Null
 * when no limit applies. Errors propagate: the gate runs again.
 */
export async function checkUsageLimits(
  sql: postgres.Sql,
  subject: UsageSubject,
  options: { reserveForSessionId?: string | undefined } = {},
): Promise<UsageLimitsCheck | null> {
  // Most sessions have no usage limit: decided before any transaction or lock.
  const probe = await readUsageLimitsConfigured(sql, subject);
  if (!probe.limited) {
    // Counted once a limit is set later in the period.
    if (options.reserveForSessionId != null) await stampUsageSlot(sql, options.reserveForSessionId);
    return null;
  }
  const sliceCents = await getFleetCreditReservationCents();
  return sql.begin(async (tx) => {
    const lockIds = [
      ...new Set([subject.fleetId, probe.cardFleetId].filter((id): id is string => id != null)),
    ].sort();
    if (lockIds.length > 0) {
      await tx`SELECT id FROM fleets WHERE id = ANY(${lockIds}) ORDER BY id FOR UPDATE`;
    }
    const reserveFor = options.reserveForSessionId ?? null;
    const check = await readUsageLimits(tx, subject, { excludeSessionId: reserveFor });
    if (check == null || reserveFor == null || check.reached != null) {
      if (check == null && reserveFor != null) await stampUsageSlot(tx, reserveFor);
      return check;
    }
    const spendLeft = spendLeftCents(check);
    const energyLeft = energyLeftWh(check);
    const [row] = await tx<
      Array<{ cost_ceiling_cents: number | string | null; energy_limit_wh: number | string | null }>
    >`
      UPDATE charging_sessions
      SET cost_ceiling_cents = CASE
            WHEN ${spendLeft}::int IS NULL THEN cost_ceiling_cents
            ELSE LEAST(COALESCE(cost_ceiling_cents, ${Math.min(spendLeft ?? 0, sliceCents)}::int),
                       ${spendLeft}::int)
          END,
          energy_limit_wh = CASE
            WHEN ${energyLeft}::bigint IS NULL THEN energy_limit_wh
            ELSE LEAST(COALESCE(energy_limit_wh, ${energyLeft}::bigint), ${energyLeft}::bigint)
          END,
          usage_slot_at = COALESCE(usage_slot_at, now()),
          updated_at = now()
      WHERE id = ${reserveFor}
      RETURNING cost_ceiling_cents, energy_limit_wh
    `;
    const result: UsageLimitsCheck = {
      ...check,
      ceilingCents: row?.cost_ceiling_cents != null ? Number(row.cost_ceiling_cents) : null,
      energyLimitWh: row?.energy_limit_wh != null ? Number(row.energy_limit_wh) : null,
    };
    return result;
  });
}

/** Whether any usage limit applies to the subject, and the card's fleet. */
async function readUsageLimitsConfigured(
  sql: Sql,
  subject: UsageSubject,
): Promise<{ limited: boolean; cardFleetId: string | null }> {
  const [card, fleet] = await Promise.all([
    loadCard(sql, subject.tokenId),
    loadFleet(sql, subject.fleetId),
  ]);
  return {
    limited: card != null || (fleet != null && fleetHasLimits(fleet, subject.driverId != null)),
    cardFleetId: card?.fleet_id ?? null,
  };
}

/**
 * What a running session may still spend under the pool and member limits,
 * this session left out (read in the caller's transaction, under the fleet
 * lock of the ceiling growth). Null when no spend limit applies.
 */
export async function sessionSpendLeftCents(sql: Sql, sessionId: string): Promise<number | null> {
  const subject = await sessionSubject(sql, sessionId);
  if (subject == null || subject.fleetId == null) return null;
  const check = await readUsageLimits(
    sql,
    { tokenId: null, fleetId: subject.fleetId, driverId: subject.driverId },
    { excludeSessionId: sessionId },
  );
  return check == null ? null : spendLeftCents(check);
}

async function sessionSubject(sql: Sql, sessionId: string): Promise<UsageSubject | null> {
  const [row] = await sql<
    Array<{ token_id: string | null; billing_fleet_id: string | null; driver_id: string | null }>
  >`
    SELECT token_id, billing_fleet_id, driver_id FROM charging_sessions WHERE id = ${sessionId}
  `;
  if (row == null) return null;
  return { tokenId: row.token_id, fleetId: row.billing_fleet_id, driverId: row.driver_id };
}

/**
 * Whether a running session's cost ceiling is a pool or member spend limit:
 * what is left there (this session left out) is not above the ceiling. A stop
 * at the ceiling then names the usage limit.
 */
export async function usageSpendBindsSession(
  sql: Sql,
  sessionId: string,
  ceilingCents: number,
): Promise<boolean> {
  const left = await sessionSpendLeftCents(sql, sessionId);
  return left != null && left <= ceilingCents;
}

/**
 * Whether a running session with an energy limit reached it: the energy of
 * the month of its card or its fleet, this session included at its energy so
 * far, is at or above a limit. Read without a lock at each meter reading of
 * such a session only.
 */
export async function energyLimitReached(sql: Sql, sessionId: string): Promise<boolean> {
  const subject = await sessionSubject(sql, sessionId);
  if (subject == null) return false;
  const check = await readUsageLimits(sql, { ...subject, driverId: null });
  if (check == null) return false;
  return check.states.some((s) => s.kind === 'energy' && s.used >= s.limit);
}

/** What a usage limit alert claim names: the fleet, the subject, the limit and the level. */
export interface UsageLimitNoticeClaim {
  fleetId: string;
  /** `fleet`, `member:<driverId>` or `card:<tokenId>`. */
  subject: string;
  kind: UsageLimitKind;
  level: 'warning' | 'reached';
  /** The limit as the check read it (sessions, Wh or cents). */
  limitValue: number;
}

/**
 * Claims a usage limit alert for its period in the system timezone: the
 * calendar day for the daily session limit, else the calendar month. True
 * for the one call that inserted the claim row (P7: once per fleet, subject,
 * limit, level, period and limit value; a changed limit alerts again).
 */
export async function claimFleetUsageLimitNotice(
  sql: Sql,
  claim: UsageLimitNoticeClaim,
): Promise<boolean> {
  const timezone = await getSystemTimezone();
  const unit = claim.kind === 'daily_sessions' ? 'day' : 'month';
  const rows = await sql`
    INSERT INTO fleet_usage_limit_notices
      (fleet_id, subject, kind, level, period_start, limit_value)
    VALUES (
      ${claim.fleetId},
      ${claim.subject},
      ${claim.kind},
      ${claim.level},
      date_trunc(${unit}, now() AT TIME ZONE ${timezone})::date,
      ${claim.limitValue}
    )
    ON CONFLICT DO NOTHING
    RETURNING fleet_id
  `;
  return rows.length > 0;
}
