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
}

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

/**
 * "Unit total 25.6 of 25.6 A (80 percent of 32 A)": the EVSE defaults of a unit
 * against the continuous limit of its budget; null without a rating or EVSEs.
 */
export function unitDefaultsTotalText(
  limits: readonly EvseLimitView[],
  budget: UnitBudgetRating | null,
  t: TFunction,
): string | null {
  if (budget == null || limits.length === 0) return null;
  const rating = budget.kind === 'ac' ? budget.maxCurrentA : budget.maxPowerKw;
  if (rating == null) return null;
  const ac = budget.kind === 'ac';
  const total = limits.reduce((sum, l) => sum + (ac ? (l.limitA ?? 0) : l.limitKw), 0);
  const digits = ac ? 1 : 2;
  return t('loadManagement.unitDefaultsTotal', {
    total: formatNumberUpTo(total, digits),
    limit: formatNumberUpTo(rating * CONTINUOUS_LOAD_FACTOR, digits),
    rating: formatNumberUpTo(rating, digits),
    percent: Math.round(CONTINUOUS_LOAD_FACTOR * 100),
    unit: ac ? 'A' : 'kW',
  });
}
