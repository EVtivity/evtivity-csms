// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { capCostBreakdown, resolveTaxBasis, taxRateFraction } from '@evtivity/lib';
import type { SessionCostBreakdown } from '@evtivity/lib';
import { isOcpp21 } from '@evtivity/lib/ocpp-version';
import type { db } from '../config.js';
import { getCompanyCurrency, getSystemTimezone } from './system-settings.js';
import { standingPaymentSql } from './standing-payment.js';
import { getFleetCreditReservationCents } from './fleet-credit-settings.js';
import { queryFleetExposure, type FleetCreditTransaction } from './fleet-credit-limit.js';
import { fleetSessions, queryUse } from './fleet-usage-limits.js';
import { countsForMonth, isPastMonth } from './limit-month.js';
import { storeFinalCost, storeRunningCost } from './session-pricing.js';
import {
  CEILING_TOLERANCE_CENTS,
  billableCents,
  ceilingFor,
  firstKwhCents,
  limitedSession,
  limitsOf,
  nextKwhCents,
  renewedCeiling,
  startFeeCents,
  startRefusedBy,
  stopsFor,
  withCost,
  type LimitState,
  type MoneyLimit,
  type MoneyLimitKind,
} from './limit-room.js';

// Reads the state of the money limits under the row locks and writes what limit-room.ts
// decides from it (`features/fleet-billing.md`, "Money limits of running sessions").

type DrizzleTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Sql = postgres.TransactionSql;
type AnySql = postgres.Sql | postgres.TransactionSql;

/** The stop reasons of a session a limit of its fleet or RFID card stopped. */
const LIMIT_STOP_REASONS = ['AccountCreditLimit', 'CardMonthlyLimit', 'UsageLimit'];

/** The limit that was saved, null for none, with the one it replaces. */
export type ChangedLimit =
  | {
      kind: 'fleet_credit' | 'fleet_spend' | 'member_spend';
      fleetId: string;
      cents: number | null;
      before: number | null;
    }
  | { kind: 'card_spend'; tokenId: string; cents: number | null; before: number | null }
  | { kind: 'fleet_energy'; fleetId: string; kwh: number | null; before: number | null }
  | { kind: 'card_energy'; tokenId: string; kwh: number | null; before: number | null };

/** A running session at an OCPP 2.1 station that has to hear its new cost limit. */
export interface SessionLimitPush {
  sessionId: string;
  /** The OCPP ids of the station and its EVSE (null: not known). */
  stationId: string;
  evseId: number | null;
}

/**
 * The postgres.js tag of a drizzle transaction, so the limit queries of the
 * start and the ceiling growth run inside it. Throws when drizzle no longer
 * hands it over: a limit saved without its sessions is never committed.
 */
function postgresTag(tx: DrizzleTx): Sql {
  const session = (tx as unknown as { session?: { client?: unknown } }).session;
  if (typeof session?.client !== 'function') {
    throw new Error('The drizzle transaction has no postgres.js client');
  }
  return session.client as Sql;
}

/**
 * Locks the fleet an RFID card belongs to and the one it moves to, in id
 * order, before the RFID card itself: the lock every start and every ceiling
 * growth of the card's sessions takes.
 */
export async function lockCardFleets(
  tx: DrizzleTx,
  tokenId: string,
  nextFleetId: string | null,
): Promise<void> {
  await postgresTag(tx)`
    SELECT id FROM fleets
    WHERE id = ${nextFleetId}::text
       OR id = (SELECT fleet_id FROM driver_tokens WHERE id = ${tokenId})
    ORDER BY id
    FOR UPDATE
  `;
}

// ---------------------------------------------------------------------------
// The state
// ---------------------------------------------------------------------------

interface Context {
  currency: string;
  timezone: string;
  sliceCents: number;
}

async function loadContext(): Promise<Context> {
  const [currency, timezone, sliceCents] = await Promise.all([
    getCompanyCurrency(),
    getSystemTimezone(),
    getFleetCreditReservationCents(),
  ]);
  return { currency, timezone, sliceCents };
}

/** Whose sessions a decision is about: fleets, RFID cards, and a member who may have none yet. */
interface LimitScope {
  fleetIds: string[];
  tokenIds: string[];
  driverId?: string | null;
  /** The session being charged: in the state also when it just ended. */
  sessionId?: string;
}

interface SessionRow {
  id: string;
  billing_mode: 'account' | 'card';
  /** The fleet it is billed to on account, without a payment of its own. */
  account_fleet_id: string | null;
  token_id: string | null;
  driver_id: string | null;
  cost: number | string;
  energy_wh: number | string | null;
  ceiling: number | string | null;
  /** The ceiling sent last. */
  sent: number | string | null;
  active: boolean;
  stopped_reason: string | null;
  /** The monthly limits of the month asked for count it (`countsForMonth`). */
  in_month: boolean;
  billable: boolean;
  limits_saved_at: Date | string | null;
  tariff_price_per_session: string | null;
  tariff_price_per_kwh: string | null;
  tariff_price_per_minute: string | null;
  tariff_tax_rate: string | null;
  tax_basis: string | null;
  station_ocpp_id: string;
  evse_ocpp_id: number | null;
  ocpp_protocol: string | null;
  is_online: boolean;
  ended: boolean;
}

interface LoadedState extends LimitState {
  rows: Map<string, SessionRow>;
  /** Sessions the energy limit of their fleet or RFID card would stop at once. */
  energyReached: Set<string>;
}

const num = (value: number | string | null): number | null =>
  value == null ? null : Number(value);

/** The fleets whose locks decide about a session: its billing fleet and its RFID card's. */
async function scopeOfSession(sql: AnySql, sessionId: string): Promise<LimitScope | null> {
  const [row] = await sql<
    Array<{
      billing_fleet_id: string | null;
      token_id: string | null;
      card_fleet_id: string | null;
    }>
  >`
    SELECT cs.billing_fleet_id, cs.token_id, dt.fleet_id AS card_fleet_id
    FROM charging_sessions cs LEFT JOIN driver_tokens dt ON dt.id = cs.token_id
    WHERE cs.id = ${sessionId} AND cs.billing_mode IS NOT NULL
  `;
  if (row == null) return null;
  return {
    sessionId,
    fleetIds: [row.billing_fleet_id, row.card_fleet_id].filter((id): id is string => id != null),
    tokenIds: row.token_id != null ? [row.token_id] : [],
  };
}

/** A limit that applied before a later save, null for none. `member_spend` names its fleet. */
interface PastLimit {
  kind: MoneyLimitKind;
  subject: string;
  limit_cents: number | string | null;
}

/** The limits of the scope that applied at `at` and were replaced since. */
async function limitsAt(sql: AnySql, scope: LimitScope, at: Date): Promise<PastLimit[]> {
  return sql<PastLimit[]>`
    SELECT DISTINCT ON (kind, fleet_id, token_id)
           kind, COALESCE(fleet_id, token_id) AS subject, limit_cents
    FROM money_limit_changes
    WHERE (fleet_id = ANY(${scope.fleetIds}) OR token_id = ANY(${scope.tokenIds}))
      AND replaced_at >= ${at.toISOString()}
    ORDER BY kind, fleet_id, token_id, replaced_at, id
  `;
}

/**
 * The most a session is billed for what was measured at `at` (R3): up to what the limits leave
 * beside the cost of the others now, each limit the higher of the one that applied then and the
 * one that applies now. So a raised or removed limit counts for a last reading from before it.
 * `now` is the state with today's limits. The monthly limits are those of the month of `at`. A
 * session that still runs may end in either month, so a reading of an earlier month is held to
 * both; its end (`final`) decides.
 */
async function billableAt(
  sql: AnySql,
  c: Context,
  scope: LimitScope,
  now: LoadedState,
  id: string,
  at: Date,
  final: boolean,
): Promise<number | null> {
  const past = await limitsAt(sql, scope, at);
  const month = isPastMonth(at, c.timezone) ? at : null;
  if (past.length === 0 && month == null) return billableCents(now, id);
  const then = billableCents(
    await loadState(sql, c, scope, { lock: false, past, month, ended: final }),
    id,
  );
  if (month == null || final) return then;
  const caps = [then, billableCents(now, id)].filter((cap) => cap != null);
  return caps.length === 0 ? null : Math.min(...caps);
}

/**
 * The running sessions of the scope and every limit on them. With `lock` under the row locks of
 * the fleets, in id order, then of the sessions; without it (Authorize, the portal start, a
 * running total) as they are.
 */
async function loadState(
  sql: AnySql,
  c: Context,
  scope: LimitScope,
  options: {
    lock: boolean;
    excludeTransaction?: FleetCreditTransaction | null | undefined;
    /** The limits that applied before (`limitsAt`): each is used where it is the higher one. */
    past?: PastLimit[];
    /** A time in an earlier month: its use, for the monthly limits (null: the current month). */
    month?: Date | null;
    /** The session of the scope ended in that month, whatever its stored end says. */
    ended?: boolean;
  },
): Promise<LoadedState> {
  const fleetIds = [...new Set(scope.fleetIds)].sort();
  const fleets = await sql<
    Array<{
      id: string;
      credit_limit_cents: number | null;
      monthly_spend_limit_cents: number | null;
      member_monthly_spend_limit_cents: number | null;
      monthly_energy_limit_kwh: number | null;
    }>
  >`
    SELECT id, credit_limit_cents, monthly_spend_limit_cents, member_monthly_spend_limit_cents,
           monthly_energy_limit_kwh
    FROM fleets WHERE id = ANY(${fleetIds})
    ORDER BY id
    ${options.lock ? sql`FOR UPDATE` : sql``}
  `;
  const limitOf = (kind: MoneyLimitKind, subject: string, now: number | null): number | null => {
    const past = options.past?.find((l) => l.kind === kind && l.subject === subject);
    if (past == null || now == null) return now;
    return past.limit_cents == null ? null : Math.max(Number(past.limit_cents), now);
  };
  const inMonth = countsForMonth(sql, c.timezone, options.month ?? null);
  const skip = options.excludeTransaction ?? null;
  const own = scope.sessionId ?? null;
  const found = await sql<SessionRow[]>`
    SELECT cs.id, cs.billing_mode, cs.token_id, cs.driver_id,
           CASE WHEN cs.billing_mode = 'account' AND NOT EXISTS (
             SELECT 1 FROM payment_records pr WHERE pr.session_id = cs.id AND ${sql.unsafe(standingPaymentSql('pr'))})
           THEN cs.billing_fleet_id END AS account_fleet_id,
           GREATEST(COALESCE(cs.current_cost_cents, 0), 0) AS cost,
           cs.energy_delivered_wh AS energy_wh, cs.cost_ceiling_cents AS ceiling,
           cs.cost_ceiling_sent_cents AS sent,
           (cs.status = 'active') AS active, cs.stopped_reason, ${inMonth} AS in_month,
           (upper(cs.currency) = ${c.currency}) AS billable,
           cs.limits_saved_at,
           cs.tariff_price_per_session, cs.tariff_price_per_kwh, cs.tariff_price_per_minute,
           cs.tariff_tax_rate, cs.tax_basis,
           st.station_id AS station_ocpp_id, e.evse_id AS evse_ocpp_id, st.ocpp_protocol,
           st.is_online,
           EXISTS (SELECT 1 FROM transaction_events te
                   WHERE te.session_id = cs.id AND te.event_type = 'ended') AS ended
    FROM charging_sessions cs
    JOIN charging_stations st ON st.id = cs.station_id
    LEFT JOIN evses e ON e.id = cs.evse_id
    LEFT JOIN driver_tokens dt ON dt.id = cs.token_id
    WHERE (cs.status = 'active' OR cs.id = ${own}::text)
      AND cs.billing_mode IN ('account', 'card')
      AND ((cs.billing_mode = 'account' AND cs.billing_fleet_id = ANY(${fleetIds}))
        OR dt.fleet_id = ANY(${fleetIds})
        OR cs.token_id = ANY(${scope.tokenIds}))
      AND (${skip?.transactionId ?? null}::text IS NULL
        OR st.station_id <> ${skip?.stationId ?? null}::text
        OR cs.transaction_id <> ${skip?.transactionId ?? null}::text)
    ORDER BY cs.started_at, cs.id
    ${options.lock ? sql`FOR UPDATE OF cs` : sql``}
  `;
  if (options.ended === true) for (const row of found) row.in_month ||= row.id === own;
  const state: LoadedState = {
    rows: new Map(found.map((row) => [row.id, row])),
    sessions: new Map(found.map((row) => [row.id, sessionOf(row)])),
    limits: [],
    energyReached: new Set(),
  };
  const add = (
    kind: MoneyLimitKind,
    subject: string,
    limitCents: number | null,
    endedCents: number,
    covers: (row: SessionRow) => boolean,
  ): void => {
    if (limitCents == null) return;
    const sessionIds = found.filter((row) => row.billable && covers(row)).map((row) => row.id);
    state.limits.push({ kind, subject, limitCents, endedCents, sessionIds });
  };

  for (const fleet of fleets) {
    const ofFleet = (row: SessionRow): boolean => row.account_fleet_id === fleet.id;
    const creditLimit = limitOf('fleet_credit', fleet.id, fleet.credit_limit_cents);
    const spendLimit = limitOf('fleet_spend', fleet.id, fleet.monthly_spend_limit_cents);
    const memberLimit = limitOf('member_spend', fleet.id, fleet.member_monthly_spend_limit_cents);
    if (creditLimit != null) {
      const { unbilledCents, invoicedCents } = await queryFleetExposure(sql, fleet.id, own);
      add('fleet_credit', fleet.id, creditLimit, unbilledCents + invoicedCents, ofFleet);
    }
    if (spendLimit != null || memberLimit != null) {
      const ended = await sql<Array<{ driver_id: string | null; spend: string | null }>>`
        SELECT cs.driver_id, SUM(GREATEST(COALESCE(cs.final_cost_cents, cs.current_cost_cents, 0), 0)) AS spend
        FROM charging_sessions cs
        WHERE ${fleetSessions(sql, fleet.id)} AND cs.status <> 'active'
          AND cs.id IS DISTINCT FROM ${own}::text AND ${inMonth} AND upper(cs.currency) = ${c.currency}
        GROUP BY cs.driver_id
      `;
      const spend = new Map(ended.map((r) => [r.driver_id, Number(r.spend ?? 0)]));
      const total = [...spend.values()].reduce((a, b) => a + b, 0);
      const ofMonth = (row: SessionRow): boolean => ofFleet(row) && row.in_month;
      add('fleet_spend', fleet.id, spendLimit, total, ofMonth);
      const members = new Set([
        scope.driverId ?? null,
        ...found.filter(ofMonth).map((r) => r.driver_id),
      ]);
      for (const driverId of members) {
        if (driverId == null) continue;
        add(
          'member_spend',
          driverId,
          memberLimit,
          spend.get(driverId) ?? 0,
          (row) => ofMonth(row) && row.driver_id === driverId,
        );
      }
    }
    if (fleet.monthly_energy_limit_kwh != null) {
      const use = await queryUse(sql, c, {}, fleetSessions(sql, fleet.id));
      if (use.energyWh >= fleet.monthly_energy_limit_kwh * 1000) {
        for (const row of found) if (ofFleet(row)) state.energyReached.add(row.id);
      }
    }
  }

  // The RFID cards with a limit: what is not running under it above (ended, roaming, prepaid) at
  // what it cost.
  const pastCards = (options.past ?? []).flatMap((l) => (l.kind === 'card_spend' ? l.subject : []));
  const cardIds = [...new Set([...scope.tokenIds, ...found.flatMap((r) => r.token_id ?? [])])];
  const cards = await sql<
    Array<{
      id: string;
      monthly_limit_cents: number | null;
      monthly_energy_limit_kwh: number | null;
      spend: string | null;
      energy: string | null;
    }>
  >`
    SELECT dt.id, dt.monthly_limit_cents, dt.monthly_energy_limit_kwh,
           SUM(GREATEST(COALESCE(cs.final_cost_cents, cs.current_cost_cents, 0), 0))
             FILTER (WHERE upper(cs.currency) = ${c.currency}
                       AND cs.id IS DISTINCT FROM ${own}::text
                       AND (cs.status <> 'active' OR cs.billing_mode IS NULL)) AS spend,
           SUM(GREATEST(COALESCE(cs.energy_delivered_wh, 0), 0)) AS energy
    FROM driver_tokens dt
    LEFT JOIN charging_sessions cs ON cs.token_id = dt.id AND ${inMonth}
    WHERE dt.id = ANY(${cardIds})
      AND (dt.monthly_limit_cents IS NOT NULL OR dt.monthly_energy_limit_kwh IS NOT NULL
        OR dt.id = ANY(${pastCards}))
    GROUP BY dt.id
  `;
  for (const card of cards) {
    const ofCard = (row: SessionRow): boolean => row.token_id === card.id && row.in_month;
    const cardLimit = limitOf('card_spend', card.id, card.monthly_limit_cents);
    add('card_spend', card.id, cardLimit, Number(card.spend ?? 0), ofCard);
    const energyLimitWh = (card.monthly_energy_limit_kwh ?? Infinity) * 1000;
    if (Number(card.energy ?? 0) >= energyLimitWh) {
      for (const row of found) if (ofCard(row)) state.energyReached.add(row.id);
    }
  }
  return state;
}

function sessionOf(row: SessionRow): ReturnType<typeof limitedSession> {
  const prices = {
    pricePerSession: row.tariff_price_per_session,
    pricePerKwh: row.tariff_price_per_kwh,
    pricePerMinute: row.tariff_price_per_minute,
    taxRate: row.tariff_tax_rate,
  };
  const basis = resolveTaxBasis(row.tax_basis);
  return limitedSession({
    feeCents: startFeeCents(prices, basis),
    firstKwhCents: firstKwhCents(prices, basis),
    smallCents: nextKwhCents(prices, basis),
    storedCents: Number(row.cost),
    energyWh: Number(row.energy_wh ?? 0),
    ceilingCents: num(row.ceiling),
    online: row.is_online,
    stopping: row.stopped_reason != null,
    limitLowered: row.limits_saved_at != null,
  });
}

async function writeCeilings(sql: AnySql, ceilings: Map<string, number | null>): Promise<void> {
  if (ceilings.size === 0) return;
  await sql`
    UPDATE charging_sessions cs
    SET cost_ceiling_cents = v.ceiling, updated_at = now()
    FROM unnest(${[...ceilings.keys()]}::text[], ${[...ceilings.values()]}::int[]) AS v(id, ceiling)
    WHERE cs.id = v.id
  `;
}

// ---------------------------------------------------------------------------
// A start (R5)
// ---------------------------------------------------------------------------

/** The limit that refuses a start, and what is used of it. */
export interface StartRefusal {
  kind: MoneyLimitKind;
  limitCents: number;
  usedCents: number;
}

export interface LimitedStart {
  /** The first ceiling, null when no money limit covers the session, 0 when refused. */
  ceilingCents: number | null;
  refusal: StartRefusal | null;
}

/**
 * Decides a start under every money limit that covers the session and gives it its first
 * ceiling. A rerun of the gate keeps the first answer. A refused start takes no usage slot. Null
 * when the session is not a running one with a payment stamp: nothing is decided about one that
 * ended or faulted meanwhile. Errors propagate: the gate runs again (P9).
 */
export async function startUnderLimits(
  sql: postgres.Sql,
  sessionId: string,
): Promise<LimitedStart | null> {
  const c = await loadContext();
  return sql.begin(async (tx): Promise<LimitedStart | null> => {
    const scope = await scopeOfSession(tx, sessionId);
    if (scope == null) return null;
    const state = await loadState(tx, c, scope, { lock: true });
    const own = state.sessions.get(sessionId);
    if (own == null || state.rows.get(sessionId)?.active !== true) return null;
    if (own.ceilingCents != null && own.ceilingCents > 0) {
      return { ceilingCents: own.ceilingCents, refusal: null };
    }
    const limits = limitsOf(state, sessionId);
    if (limits.length === 0) return { ceilingCents: null, refusal: null };
    // The others only: what it needs is asked for.
    state.sessions.delete(sessionId);
    const refused = startRefusedBy(state, limits, own.feeCents + own.firstKwhCents);
    const refusal = refusalOf(state, refused);
    // From here it counts, so its ceiling is worked out with it.
    state.sessions.set(sessionId, limitedSession({ ...own, ceilingCents: 1 }));
    const ceilingCents = refused != null ? 0 : ceilingFor(state, sessionId, c.sliceCents);
    await writeCeilings(tx, new Map([[sessionId, ceilingCents]]));
    if (refused != null) {
      await tx`UPDATE charging_sessions SET usage_slot_at = NULL WHERE id = ${sessionId}`;
    }
    return { ceilingCents, refusal };
  });
}

/**
 * Whether a start would be refused (R5), read without a lock: Authorize and the portal start.
 * `fleetId` bills it on account (null: the driver pays), `tokenId` is a fleet's RFID card. The
 * session of `excludeTransaction` is left out: a start asked for again is no second one.
 */
export async function readStartRefusal(
  sql: AnySql,
  start: {
    fleetId: string | null;
    driverId: string | null;
    tokenId: string | null;
    worthCents: number;
    excludeTransaction?: FleetCreditTransaction | undefined;
  },
): Promise<StartRefusal | null> {
  const { fleetId, driverId, tokenId } = start;
  const c = await loadContext();
  const state = await loadState(
    sql,
    c,
    {
      fleetIds: fleetId != null ? [fleetId] : [],
      tokenIds: tokenId != null ? [tokenId] : [],
      driverId: fleetId != null ? driverId : null,
    },
    { lock: false, excludeTransaction: start.excludeTransaction },
  );
  const covering = state.limits.filter((limit) =>
    limit.kind === 'card_spend'
      ? limit.subject === tokenId
      : fleetId != null && limit.subject === (limit.kind === 'member_spend' ? driverId : fleetId),
  );
  return refusalOf(state, startRefusedBy(state, covering, start.worthCents));
}

function refusalOf(state: LimitState, limit: MoneyLimit | null): StartRefusal | null {
  if (limit == null) return null;
  const running = limit.sessionIds.reduce(
    (total, id) => total + (state.sessions.get(id)?.costCents ?? 0),
    0,
  );
  const { kind, limitCents, endedCents } = limit;
  return { kind, limitCents, usedCents: endedCents + running };
}

// ---------------------------------------------------------------------------
// A reading and the end (R1 to R4)
// ---------------------------------------------------------------------------

export interface LimitedCharge {
  /** The cost as stored, at most what the limits leave. */
  breakdown: SessionCostBreakdown;
  /** The limit the session stops for now, null while it goes on. */
  stopFor: MoneyLimitKind | null;
}

/**
 * Stores the cost of a session at a reading or, with `final`, at its end, billed up to what its
 * limits leave (R3), and decides whether it goes on (R2) and with which ceiling (R4): in one
 * transaction under the locks, so the bills together never pass a limit. A late reading is billed up
 * to the higher of the limits at `measuredAt` and now. `stopAt` (default `measuredAt`) is the time the
 * stop goes by: the arrival of a live reading. Before a lowered limit it never stops there. Without
 * a money limit it stores the cost as it is. Null when a reading finds the session ended.
 * Errors propagate.
 */
export async function chargeUnderLimits(
  sql: postgres.Sql,
  sessionId: string,
  priced: SessionCostBreakdown,
  options: { measuredAt: Date; stopAt?: Date | undefined; final?: boolean | undefined },
): Promise<LimitedCharge | null> {
  const store = async (tx: AnySql, breakdown: SessionCostBreakdown): Promise<boolean> => {
    if (options.final !== true) return storeRunningCost(tx, sessionId, breakdown);
    await storeFinalCost(tx, sessionId, breakdown);
    return true;
  };
  const plain = async (): Promise<LimitedCharge | null> =>
    (await store(sql, priced)) ? { breakdown: priced, stopFor: null } : null;
  const c = await loadContext();
  if (!(await isUnderLimit(sql, sessionId, options.measuredAt))) return plain();
  return sql.begin(async (tx): Promise<LimitedCharge | null> => {
    const scope = await scopeOfSession(tx, sessionId);
    const before = scope == null ? null : await loadState(tx, c, scope, { lock: true });
    const own = before?.sessions.get(sessionId);
    const row = before?.rows.get(sessionId);
    if (scope == null || before == null || own == null || row == null) return null;
    const stopAt = options.stopAt ?? options.measuredAt;
    const beforeLowered = row.limits_saved_at != null && stopAt <= new Date(row.limits_saved_at);
    const cap = await billableAt(
      tx,
      c,
      scope,
      before,
      sessionId,
      options.measuredAt,
      options.final === true,
    );
    const breakdown = capCostBreakdown(priced, cap, taxRateFraction(row.tariff_tax_rate));
    if (!(await store(tx, breakdown))) return null;
    if (options.final === true || !own.open) return { breakdown, stopFor: null };

    const state = withCost(before, sessionId, breakdown.grossCents);
    const stopFor = beforeLowered ? null : stopsFor(state, sessionId);
    if (stopFor == null) {
      const session = state.sessions.get(sessionId) ?? own;
      const target = ceilingFor(state, sessionId, c.sliceCents);
      const added = Math.max(breakdown.grossCents - own.storedCents, 0);
      const ceiling = target == null ? null : renewedCeiling(session, target, added);
      if (ceiling !== own.ceilingCents) await writeCeilings(tx, new Map([[sessionId, ceiling]]));
    }
    return { breakdown, stopFor };
  });
}

/** Whether a money limit of its fleet or RFID card can cover the session, now or at `at`. */
async function isUnderLimit(sql: AnySql, sessionId: string, at: Date): Promise<boolean> {
  const rows = await sql`
    SELECT 1 FROM charging_sessions cs
    LEFT JOIN fleets f ON f.id = cs.billing_fleet_id AND cs.billing_mode = 'account'
    LEFT JOIN driver_tokens dt ON dt.id = cs.token_id
    WHERE cs.id = ${sessionId} AND cs.billing_mode IS NOT NULL
      AND (f.credit_limit_cents IS NOT NULL OR f.monthly_spend_limit_cents IS NOT NULL
        OR f.member_monthly_spend_limit_cents IS NOT NULL OR dt.monthly_limit_cents IS NOT NULL
        OR cs.cost_ceiling_cents IS NOT NULL
        OR EXISTS (SELECT 1 FROM money_limit_changes m
                   WHERE (m.fleet_id = f.id OR m.token_id = cs.token_id)
                     AND m.replaced_at >= ${at.toISOString()}))
  `;
  return rows.length > 0;
}

export interface CeilingRaise {
  /** The station gets a ceiling above the one it reached. */
  raised: boolean;
  /** The limit the session stops for, null while it goes on. */
  stopFor: MoneyLimitKind | null;
}

/**
 * A 2.1 station suspended the session at a cost limit (CostLimitReached): it gets a new ceiling,
 * or the limit stops it (R2). `costCents` is the cost at the report, null when it is not known:
 * then the station stands at the ceiling it was sent. More than CEILING_TOLERANCE_CENTS below it, it
 * stands at a limit of its own, one the driver set, and gets nothing new. Null when the session is not a running one
 * that got a ceiling. Errors propagate.
 */
export async function raiseUnderLimits(
  sql: postgres.Sql,
  sessionId: string,
  costCents: number | null,
): Promise<CeilingRaise | null> {
  const c = await loadContext();
  return sql.begin(async (tx): Promise<CeilingRaise | null> => {
    const scope = await scopeOfSession(tx, sessionId);
    if (scope == null) return null;
    const loaded = await loadState(tx, c, scope, { lock: true });
    const own = loaded.sessions.get(sessionId);
    const sent = num(loaded.rows.get(sessionId)?.sent ?? null);
    if (own?.open !== true || sent == null) return null;
    const cost = Math.max(own.costCents, costCents ?? sent);
    const atCeiling = cost >= sent - CEILING_TOLERANCE_CENTS;
    const reached = atCeiling ? Math.max(cost, sent) : cost;
    const state = withCost(loaded, sessionId, reached);
    const stopFor = stopsFor(state, sessionId);
    if (stopFor != null || !atCeiling) return { raised: false, stopFor };
    const ceiling = ceilingFor(state, sessionId, c.sliceCents);
    if (ceiling !== own.ceilingCents) await writeCeilings(tx, new Map([[sessionId, ceiling]]));
    return { raised: ceiling == null || ceiling > reached, stopFor: null };
  });
}

/**
 * The most a session is billed for what was measured at `at` (R3), read without a lock; `final`
 * for an ended one. Null without a limit.
 */
export async function readBillableCents(
  sql: AnySql,
  sessionId: string,
  at: Date,
  final = false,
): Promise<number | null> {
  if (!(await isUnderLimit(sql, sessionId, at))) return null;
  const scope = await scopeOfSession(sql, sessionId);
  if (scope == null) return null;
  const c = await loadContext();
  const now = await loadState(sql, c, scope, { lock: false });
  return billableAt(sql, c, scope, now, sessionId, at, final);
}

// ---------------------------------------------------------------------------
// A saved limit
// ---------------------------------------------------------------------------

/**
 * Gives the running sessions of changed limits their ceilings from the new ones, in the
 * transaction that saves them. A session a limit had asked to stop, whose transaction still
 * runs, goes on when there is room again (R2). The replaced limits are kept with the time
 * (`money_limit_changes`) for readings that come late. Returns the sessions whose OCPP 2.1 station has
 * to hear a new limit: the caller asks those stations for a TransactionEvent after the commit.
 */
export async function applyLimitsToRunningSessions(
  tx: DrizzleTx,
  limits: ChangedLimit[],
): Promise<SessionLimitPush[]> {
  const sql = postgresTag(tx);
  const c = await loadContext();
  const tokenIds = limits.flatMap((l) => ('tokenId' in l ? [l.tokenId] : []));
  const fleetIds = new Set(limits.flatMap((l) => ('fleetId' in l ? [l.fleetId] : [])));
  if (tokenIds.length > 0) {
    const owners = await sql<Array<{ fleet_id: string | null }>>`
      SELECT DISTINCT fleet_id FROM driver_tokens WHERE id = ANY(${tokenIds})`;
    for (const { fleet_id } of owners) if (fleet_id != null) fleetIds.add(fleet_id);
  }
  await stampEnergyLimits(sql, c, limits);
  const state = await loadState(sql, c, { fleetIds: [...fleetIds], tokenIds }, { lock: true });

  const covers = (limit: ChangedLimit, row: SessionRow): boolean =>
    'tokenId' in limit ? row.token_id === limit.tokenId : row.account_fleet_id === limit.fleetId;
  const lowered = limits.filter((limit) => {
    const now = 'cents' in limit ? limit.cents : limit.kwh;
    return now != null && (limit.before == null || now < limit.before);
  });
  await keepReplacedLimits(sql, limits);

  const covered = [...state.rows.values()].filter((row) => limits.some((l) => covers(l, row)));
  // Those a limit had asked to stop go on first: they share what is left.
  const goOn: string[] = [];
  for (const row of covered) {
    const session = state.sessions.get(row.id);
    const byLimit = LIMIT_STOP_REASONS.includes(row.stopped_reason ?? '');
    // A refused start is faulted, or has the ceiling 0 until it is: it never goes on.
    if (session == null || !byLimit || session.ceilingCents === 0 || row.ended) continue;
    if (state.energyReached.has(row.id)) continue;
    state.sessions.set(row.id, limitedSession({ ...session, stopping: false }));
    if (stopsFor(state, row.id) == null) goOn.push(row.id);
    else state.sessions.set(row.id, session);
  }
  const ceilings = new Map<string, number | null>();
  for (const row of covered) {
    if (state.sessions.get(row.id)?.open !== true) continue;
    const target = ceilingFor(state, row.id, c.sliceCents);
    // Its billing fleet is not locked here (its RFID card moved): it may only come down.
    const known = row.account_fleet_id == null || fleetIds.has(row.account_fleet_id);
    const ceiling = known ? target : Math.min(num(row.ceiling) ?? Infinity, target ?? Infinity);
    const next = ceiling === Infinity ? null : ceiling;
    if (next !== num(row.ceiling)) ceilings.set(row.id, next);
  }
  await writeCeilings(sql, ceilings);
  const nowLower = covered.filter((row) => lowered.some((limit) => covers(limit, row)));
  if (nowLower.length > 0) {
    await sql`
      UPDATE charging_sessions SET limits_saved_at = clock_timestamp(), updated_at = now()
      WHERE id = ANY(${nowLower.map((row) => row.id)})
    `;
  }
  if (goOn.length > 0) {
    await sql`
      UPDATE charging_sessions
      SET stopped_reason = NULL, stop_requested_at = NULL, updated_at = now()
      WHERE id = ANY(${goOn})
    `;
  }
  return [...state.rows.values()]
    .filter((r) => isOcpp21(r.ocpp_protocol) && (ceilings.has(r.id) || goOn.includes(r.id)))
    .map((r) => ({ sessionId: r.id, stationId: r.station_ocpp_id, evseId: r.evse_ocpp_id }));
}

/** Keeps the money limits a save replaces. The time is taken under the locks, so saves are in order. */
async function keepReplacedLimits(sql: Sql, limits: ChangedLimit[]): Promise<void> {
  for (const limit of limits) {
    if (!('cents' in limit)) continue;
    const fleetId = 'fleetId' in limit ? limit.fleetId : null;
    const tokenId = 'tokenId' in limit ? limit.tokenId : null;
    await sql`
      INSERT INTO money_limit_changes (fleet_id, token_id, kind, limit_cents, replaced_at)
      VALUES (${fleetId}, ${tokenId}, ${limit.kind}, ${limit.before}, clock_timestamp())
    `;
  }
}

/** The energy each session may still take, as checkUsageLimits stamps it at a start. */
async function stampEnergyLimits(sql: Sql, c: Context, limits: ChangedLimit[]): Promise<void> {
  for (const limit of limits) {
    if (limit.kind !== 'fleet_energy' && limit.kind !== 'card_energy') continue;
    if (limit.kwh == null) continue;
    const counted =
      limit.kind === 'fleet_energy'
        ? fleetSessions(sql, limit.fleetId)
        : sql`cs.token_id = ${limit.tokenId}`;
    const { energyWh } = await queryUse(sql, c, {}, counted);
    const leftWh = Math.max(limit.kwh * 1000 - energyWh, 0);
    const own = sql`(GREATEST(COALESCE(cs.energy_delivered_wh, 0), 0) + ${leftWh}::numeric)::bigint`;
    await sql`
      UPDATE charging_sessions cs
      SET energy_limit_wh = LEAST(COALESCE(cs.energy_limit_wh, ${own}), ${own})
      WHERE ${counted} AND cs.status = 'active'
        AND cs.billing_mode IS NOT NULL
    `;
  }
}
