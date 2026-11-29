// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { CONTINUOUS_LOAD_FACTOR } from '@evtivity/lib/load-allocation';
import { formatNumberUpTo } from '@/lib/formatting';

/** One charging EVSE limit of the load management reply. */
export interface EvseLimitView {
  evseNumber: number;
  unitId: string | null;
  kind: 'ac' | 'dc';
  limitA: number | null;
  limitKw: number;
  paused: boolean;
  /** The EVSE reports SmartChargingCtrlr.ACPhaseSwitchingSupported true (OCPP 2.x). */
  phaseSwitchingSupported?: boolean;
  /** The EVSE phase the single-phase car is sent to charge on; null: none. */
  phaseToUse?: number | null;
  /** An EVSE without a session on a station on EVSE Default Limits: the limit is its default. */
  idle?: boolean;
  /** When this EVSE limit was last sent (ISO 8601). */
  limitAt?: string | null;
  /** The profile id the station holds for this limit; null: none sent. */
  profileId?: number | null;
  /** The SetChargingProfile load management sends for this limit; null: none stored. */
  profile?: Record<string, unknown> | null;
}

/** What the station limit record holds. */
export type StationLimitStatus = 'accepted' | 'awaiting' | 'refused' | 'lost' | 'unknown';

/** The station limit of a station held by one station limit, as the reply carries it. */
export interface StationLimitView {
  allocatedKw: number;
  limitA: number | null;
  rateUnit: 'A' | 'W' | null;
  status: StationLimitStatus;
  profileId: number;
  profile: Record<string, unknown>;
  limitAt: string | null;
}

/** The badge variant of a station limit record status. */
export const STATION_LIMIT_STATUS_VARIANT = {
  accepted: 'success',
  awaiting: 'info',
  refused: 'destructive',
  lost: 'warning',
  unknown: 'outline',
} as const;

/** The fuse or power rating of a unit, as the unit budgets reply holds it. */
export interface UnitBudgetRating {
  kind: 'ac' | 'dc';
  maxCurrentA: number | null;
  maxPowerKw: number | null;
}

/** The limit of one EVSE without its number: "16 A", "16 A, on phase 3" or "paused". */
export function evseLimitValueText(limit: EvseLimitView, t: TFunction): string {
  const value = limit.paused ? t('loadManagement.unitBudgetPaused') : limitValue(limit);
  if (limit.phaseToUse != null) {
    return t('loadManagement.evseLimitPhaseToUse', { text: value, phase: limit.phaseToUse });
  }
  if (limit.phaseSwitchingSupported === true) {
    return t('loadManagement.evseLimitPhaseSwitching', { text: value });
  }
  return value;
}

/** "EVSE 2: 16 A, on phase 3", "EVSE 1: 16 A, phase switching" or "EVSE 1: 7.4 kW". */
export function evseLimitText(limit: EvseLimitView, t: TFunction): string {
  if (limit.idle === true) {
    const text = t('loadManagement.unitBudgetEvseLimit', {
      evse: limit.evseNumber,
      limit: limitValue(limit),
    });
    const reserved = (limit.limitA ?? limit.limitKw) > 0;
    return t(reserved ? 'loadManagement.evseLimitIdleReserved' : 'loadManagement.evseLimitIdle', {
      text,
    });
  }
  const value = limit.paused
    ? t('loadManagement.unitBudgetPaused')
    : limit.limitA != null
      ? `${formatNumberUpTo(limit.limitA, 1)} A`
      : `${formatNumberUpTo(limit.limitKw, 2)} kW`;
  const text = t('loadManagement.unitBudgetEvseLimit', { evse: limit.evseNumber, limit: value });
  if (limit.phaseToUse != null) {
    return t('loadManagement.evseLimitPhaseToUse', { text, phase: limit.phaseToUse });
  }
  if (limit.phaseSwitchingSupported === true) {
    return t('loadManagement.evseLimitPhaseSwitching', { text });
  }
  return text;
}

function limitValue(limit: EvseLimitView): string {
  return limit.limitA != null
    ? `${formatNumberUpTo(limit.limitA, 1)} A`
    : `${formatNumberUpTo(limit.limitKw, 2)} kW`;
}

export type EvseLimitsSummaryUnit = 'A' | 'kW';

/** The Total / Max line of an EVSE table: the limits' sum over the bound they may reach. */
export interface EvseLimitsSummaryValue {
  total: number;
  max: number;
  unit: EvseLimitsSummaryUnit;
  /** The i18n key of the tooltip that explains how the Max is calculated. */
  maxHint: 'loadManagement.evseLimitsMaxUnitHint' | 'loadManagement.evseLimitsMaxStationHint';
}

/** "Total 13.6 / Max 25.6 A", the one-line form of the summary. */
export function evseLimitsSummaryText(
  total: number,
  max: number,
  unit: EvseLimitsSummaryUnit,
  t: TFunction,
): string {
  return t('loadManagement.evseLimitsSummary', {
    total: formatNumberUpTo(total, 1),
    max: formatNumberUpTo(max, 1),
    unit,
  });
}

/** The EVSE defaults of a unit against the continuous limit of its budget; null without a rating or EVSEs. */
export function unitDefaultsSummary(
  limits: readonly EvseLimitView[],
  budget: UnitBudgetRating | null,
): EvseLimitsSummaryValue | null {
  if (budget == null || limits.length === 0) return null;
  const rating = budget.kind === 'ac' ? budget.maxCurrentA : budget.maxPowerKw;
  if (rating == null) return null;
  const ac = budget.kind === 'ac';
  const total = limits.reduce((sum, l) => sum + (ac ? (l.limitA ?? 0) : l.limitKw), 0);
  return {
    total,
    max: rating * CONTINUOUS_LOAD_FACTOR,
    unit: ac ? 'A' : 'kW',
    maxHint: 'loadManagement.evseLimitsMaxUnitHint',
  };
}
