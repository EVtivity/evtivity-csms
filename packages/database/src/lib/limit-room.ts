// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { grossPriceCents, kwhCents } from '@evtivity/lib';
import type { TaxBasis } from '@evtivity/lib';

/**
 * The money limits of running sessions, pure.
 * running-session-limits.ts reads the state under the locks and writes the result.
 */

/** The money limits, in the order a refused start names them. */
export const MONEY_LIMIT_KINDS = [
  'card_spend',
  'fleet_spend',
  'member_spend',
  'fleet_credit',
] as const;
export type MoneyLimitKind = (typeof MONEY_LIMIT_KINDS)[number];

/**
 * The ceiling a station is sent when no limit covers its session any more: a limit once set is
 * only changed, never unset (E16.FR.17), so a value no session reaches (1,000,000.00).
 */
export const NO_CEILING_CENTS = 100_000_000;

/**
 * A station may stop a little below its ceiling (E16.FR.19, one meter step): a session within
 * this of the ceiling it was sent stands at that ceiling, not at a limit the driver set.
 */
export const CEILING_TOLERANCE_CENTS = 10;

export interface ChargePrices {
  pricePerSession: string | number | null;
  pricePerKwh: string | number | null;
  pricePerMinute: string | number | null;
  taxRate: string | number | null;
}

/** What a session costs the moment it starts: its session fee, with tax. */
export function startFeeCents(prices: ChargePrices, basis: TaxBasis): number {
  return grossPriceCents(prices.pricePerSession, prices.taxRate, basis);
}

/** The first kWh of a session: ten minutes, a kWh at 6 kW. Asked of a start (R5). */
export function firstKwhCents(prices: ChargePrices, basis: TaxBasis): number {
  return kwhCents(prices, basis, 10);
}

/** One more kWh of a car that charges, with one minute: what is too little to go on (R2). */
export function nextKwhCents(prices: ChargePrices, basis: TaxBasis): number {
  return kwhCents(prices, basis, 1);
}

/** What a start needs: the session fee and the first kWh. */
export function startWorthCents(prices: ChargePrices, basis: TaxBasis): number {
  return startFeeCents(prices, basis) + firstKwhCents(prices, basis);
}

/** What is known of a running session. */
export interface SessionFacts {
  feeCents: number;
  /** The first kWh (`firstKwhCents`) and one more kWh (`nextKwhCents`) at its tariff. */
  firstKwhCents: number;
  smallCents: number;
  /** The cost stored at its last reading, 0 before the first one. */
  storedCents: number;
  energyWh: number;
  /** The ceiling its start or a saved limit gave it; null when none did yet. */
  ceilingCents: number | null;
  /** Its station is connected: only then its first kWh is held for it. */
  online: boolean;
  /** The CSMS asked it to stop. */
  stopping: boolean;
  /** A limit was lowered or set while it charged: its first kWh is no longer promised (R2). */
  limitLowered: boolean;
}

export interface LimitedSession extends SessionFacts {
  /** What it is billed so far, at least its session fee. */
  costCents: number;
  /** What its first kWh still needs. */
  firstCents: number;
  /** Its start was allowed and it is not stopping. */
  open: boolean;
}

export function limitedSession(facts: SessionFacts): LimitedSession {
  // A start whose gate has not run yet, or that was refused: it does not count.
  const pending = (facts.ceilingCents ?? 0) === 0 && facts.storedCents === 0;
  const costCents = pending ? 0 : Math.max(facts.storedCents, facts.feeCents);
  const hasFirst =
    facts.limitLowered ||
    facts.energyWh >= 1000 ||
    facts.storedCents >= facts.feeCents + facts.firstKwhCents;
  const open = !pending && !facts.stopping;
  return {
    ...facts,
    costCents,
    firstCents: open && !hasFirst ? facts.feeCents + facts.firstKwhCents - costCents : 0,
    open,
  };
}

/** One limit with the running sessions it covers. */
export interface MoneyLimit {
  kind: MoneyLimitKind;
  /** The fleet, the driver or the RFID card it is for. */
  subject: string;
  limitCents: number;
  /** What the ended sessions it counts were billed. */
  endedCents: number;
  sessionIds: string[];
}

export interface LimitState {
  sessions: Map<string, LimitedSession>;
  limits: MoneyLimit[];
}

function sessionsOf(state: LimitState, limit: MoneyLimit): LimitedSession[] {
  return limit.sessionIds.flatMap((id) => state.sessions.get(id) ?? []);
}

const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);

/** The limits that cover a session. */
export function limitsOf(state: LimitState, id: string): MoneyLimit[] {
  return state.limits.filter((limit) => limit.sessionIds.includes(id));
}

/**
 * What a limit leaves that no running session needs for its first kWh (R1, R5). A station that is
 * offline counts at its cost alone: it stops and refuses nobody.
 */
export function roomCents(state: LimitState, limit: MoneyLimit): number {
  const sessions = sessionsOf(state, limit);
  const used = sum(sessions.map((s) => s.costCents + (s.online ? s.firstCents : 0)));
  return limit.limitCents - limit.endedCents - used;
}

/** What a limit leaves this session of its cost: the limit less what the others used (R3). */
function leavesCents(state: LimitState, limit: MoneyLimit, id: string): number {
  const others = limit.sessionIds.flatMap((other) =>
    other === id ? [] : (state.sessions.get(other)?.costCents ?? 0),
  );
  return limit.limitCents - limit.endedCents - sum(others);
}

/** The most a session is billed (R3), null when no limit covers it. */
export function billableCents(state: LimitState, id: string): number | null {
  const limits = limitsOf(state, id);
  if (limits.length === 0) return null;
  const leaves = Math.min(...limits.map((limit) => leavesCents(state, limit, id)));
  return Math.max(leaves, state.sessions.get(id)?.storedCents ?? 0);
}

/** The state after a session was billed `costCents` at a reading. */
export function withCost(state: LimitState, id: string, costCents: number): LimitState {
  const session = state.sessions.get(id);
  if (session == null) return state;
  const sessions = new Map(state.sessions);
  return {
    ...state,
    sessions: sessions.set(id, limitedSession({ ...session, storedCents: costCents })),
  };
}

/** A limit is used up when its room is at most the cheapest next kWh, or a cent for each car. */
function usedUp(state: LimitState, limit: MoneyLimit): boolean {
  const open = sessionsOf(state, limit).filter((s) => s.open);
  const small = open.length === 0 ? 1 : Math.min(...open.map((s) => s.smallCents));
  return roomCents(state, limit) <= Math.max(small, open.length);
}

/** The limit a session stops for now, null while it goes on (R2). */
export function stopsFor(state: LimitState, id: string): MoneyLimitKind | null {
  if ((state.sessions.get(id)?.firstCents ?? 0) > 0) return null;
  const reached = limitsOf(state, id).filter((limit) => usedUp(state, limit));
  return MONEY_LIMIT_KINDS.find((kind) => reached.some((limit) => limit.kind === kind)) ?? null;
}

/** The ceiling a station is given (R4), null when no limit covers the session. */
export function ceilingFor(state: LimitState, id: string, sliceCents: number): number | null {
  const session = state.sessions.get(id);
  const limits = limitsOf(state, id);
  if (session == null || limits.length === 0) return null;
  const parts = limits.map((limit) => {
    const room = Math.max(roomCents(state, limit), 0);
    const cars = sessionsOf(state, limit).filter((s) => s.open).length;
    const even = Math.floor(room / Math.max(cars, 1));
    return Math.min(Math.max(even, Math.min(session.smallCents, room)), room);
  });
  const part = Math.min(...parts, Math.max(sliceCents, session.smallCents));
  return session.costCents + session.firstCents + part;
}

/**
 * The ceiling after a reading: a new one when half of the old one is used up, when the next
 * readings could pass it, or when it is twice what it should be; else the one it has.
 */
export function renewedCeiling(
  session: Pick<LimitedSession, 'costCents' | 'ceilingCents'>,
  targetCents: number,
  lastReadingCents: number,
): number {
  if (session.ceilingCents == null) return targetCents;
  const headroom = session.ceilingCents - session.costCents;
  const ahead = targetCents - session.costCents;
  if (headroom > 2 * ahead) return targetCents;
  const short = 2 * headroom < ahead || headroom < 2 * lastReadingCents;
  return short ? Math.max(targetCents, session.ceilingCents) : session.ceilingCents;
}

/** The first limit without the room a start needs (R5), null when it may start. */
export function startRefusedBy(
  state: LimitState,
  limits: readonly MoneyLimit[],
  worthCents: number,
): MoneyLimit | null {
  const short = limits.filter((limit) => roomCents(state, limit) < worthCents);
  return MONEY_LIMIT_KINDS.flatMap((kind) => short.filter((l) => l.kind === kind))[0] ?? null;
}
