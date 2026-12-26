// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Where a fleet RFID card may charge, and the usage limits of fleet cards and
 * fleets. The pure rules every layer decides with: Authorize, the 2.1
 * Started answer, the payment gate and the local authorization list.
 */

/**
 * Charge scopes of a fleet card, all on the operator's own stations (fleet
 * cards never charge on partner networks): `network` (every station, the
 * default), `fleet_stations` (the fleet's own stations) and `sites` (the
 * sites chosen on the card).
 */
export const FLEET_CARD_CHARGE_SCOPES = ['network', 'fleet_stations', 'sites'] as const;
export type FleetCardChargeScope = (typeof FLEET_CARD_CHARGE_SCOPES)[number];

/** The most sites a card with the `sites` scope may name. */
export const FLEET_CARD_CHARGE_SITES_MAX = 100;

export function isFleetCardChargeScope(value: unknown): value is FleetCardChargeScope {
  return (
    typeof value === 'string' && (FLEET_CARD_CHARGE_SCOPES as readonly string[]).includes(value)
  );
}

/** The station a card is presented at. */
export interface ChargePlace {
  /** The station is one of the fleet's stations (`fleet_stations`). */
  fleetStation: boolean;
  /** The station's site is one of the card's sites (`driver_token_charge_sites`). */
  inScopeSites: boolean;
}

/** The one rule of where a card may charge. An unknown scope allows nothing (fail closed). */
export function chargeScopeAllows(scope: string, place: ChargePlace): boolean {
  switch (scope) {
    case 'network':
      return true;
    case 'fleet_stations':
      return place.fleetStation;
    case 'sites':
      return place.inScopeSites;
    default:
      return false;
  }
}

/** The authorization reason of a card refused outside its charge scope. */
export const CARD_CHARGE_SCOPE_REASON = 'card_charge_scope';

/** The authorization reason of a card or member refused for a usage limit. */
export const USAGE_LIMIT_REASON = 'usage_limit';

/** Kinds of usage limit. */
export const USAGE_LIMIT_KINDS = [
  'daily_sessions',
  'concurrent_sessions',
  'energy',
  'pool_spend',
  'member_spend',
] as const;
export type UsageLimitKind = (typeof USAGE_LIMIT_KINDS)[number];

/** Whose limit: the card's, the fleet's, or the fleet's limit for each member. */
export type UsageLimitScope = 'card' | 'fleet' | 'member';

/** Bounds of the limit values (inclusive). */
export const USAGE_LIMIT_BOUNDS = {
  cardDailySessions: { min: 1, max: 1000 },
  cardConcurrentSessions: { min: 1, max: 100 },
  cardMonthlyEnergyKwh: { min: 1, max: 1_000_000 },
  fleetDailySessions: { min: 1, max: 100_000 },
  fleetConcurrentSessions: { min: 1, max: 10_000 },
  fleetMonthlyEnergyKwh: { min: 1, max: 100_000_000 },
  fleetMonthlySpendCents: { min: 1, max: 2_000_000_000 },
  memberMonthlySpendCents: { min: 1, max: 100_000_000 },
  alertPercent: { min: 1, max: 99 },
} as const;

/** One limit and what was used of it in its period. */
export interface UsageLimitState {
  kind: UsageLimitKind;
  scope: UsageLimitScope;
  /** The limit: sessions, kWh as Wh, or cents. */
  limit: number;
  /** What the period really used (the session being decided left out). */
  used: number;
}

/**
 * What a new session may still use of a limit: sessions, Wh or cents, never
 * below 0. A count limit leaves 0 when the count reached it.
 */
export function usageRemaining(state: UsageLimitState): number {
  return Math.max(state.limit - state.used, 0);
}

/** The first limit with nothing left, in the order of the list, or null. */
export function firstReachedLimit(states: readonly UsageLimitState[]): UsageLimitState | null {
  return states.find((s) => usageRemaining(s) <= 0) ?? null;
}

/**
 * The alert level of a limit: `reached` at or above it, `warning` at or above
 * the alert percent (integer math; count limits only alert when reached),
 * else null.
 */
export function usageAlertLevel(
  state: UsageLimitState,
  alertPercent: number,
): 'warning' | 'reached' | null {
  if (state.used >= state.limit) return 'reached';
  if (state.kind === 'daily_sessions' || state.kind === 'concurrent_sessions') return null;
  return state.used * 100 >= state.limit * alertPercent ? 'warning' : null;
}

/**
 * The OCPP authorize status a reached limit answers: a daily count is "not
 * now" (2.1 NotAtThisTime), a concurrent count ConcurrentTx, energy and
 * spending NoCredit. 1.6 maps each to Blocked (ConcurrentTx stays).
 */
export function usageLimitAuthorizeStatus(
  kind: UsageLimitKind,
): 'not_at_this_time' | 'concurrent_tx' | 'no_credit' {
  if (kind === 'daily_sessions') return 'not_at_this_time';
  if (kind === 'concurrent_sessions') return 'concurrent_tx';
  return 'no_credit';
}
