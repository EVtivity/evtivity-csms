// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { formatNumber } from '@/lib/formatting';
import type { FormulaText } from './formula-text';
import { kw } from './infrastructure-formulas';

/** The site figures one allocation change logged (`summarizeSiteCapacity` and the measured draw). */
interface LoggedSiteFigures {
  siteLimitKw: number;
  availableKw: number;
  totalDrawKw: number;
}

/** Draw: the measured power of every station of the site when the change was logged. */
export function historyDrawFormula(t: TFunction, entry: LoggedSiteFigures): FormulaText {
  return {
    formula: t('loadManagement.formula.historyDraw'),
    calculation: `= ${kw(entry.totalDrawKw)}`,
    value: entry.totalDrawKw,
  };
}

/**
 * Site Limit: the usable capacity of the top of the electrical tree (service
 * transformers, else top-level panels) after safety margins, with battery and
 * solar credit. The log keeps the total only.
 */
export function historySiteLimitFormula(t: TFunction, entry: LoggedSiteFigures): FormulaText {
  return {
    formula: t('loadManagement.formula.historySiteLimit'),
    calculation: `= ${kw(entry.siteLimitKw)}`,
    value: entry.siteLimitKw,
  };
}

/** Available: the site limit less the fixed loads and the power kept for stations. */
export function historyAvailableFormula(t: TFunction, entry: LoggedSiteFigures): FormulaText {
  const fixedKw = Math.max(0, entry.siteLimitKw - entry.availableKw);
  return {
    formula: t('loadManagement.formula.historyAvailable'),
    calculation: `${kw(entry.siteLimitKw)} - ${kw(fixedKw)} = ${kw(entry.availableKw)}`,
    value: entry.availableKw,
  };
}

/** A station's total in a change without a station limit row: its EVSE limits added up. */
export function historyStationTotalFormula(t: TFunction, evseKw: readonly number[]): FormulaText {
  const value = evseKw.reduce((sum, v) => sum + v, 0);
  const shown = evseKw.length > 0 ? evseKw : [0];
  return {
    formula: t('loadManagement.formula.historyStationTotal'),
    calculation: `${shown.map((v) => `${formatNumber(v, 1)} kW`).join(' + ')} = ${formatNumber(
      value,
      1,
    )} kW`,
    value,
  };
}

/** A logged limit: what held it, by the reason the log stored; null when it stored none. */
export function historyLimitFormula(
  t: TFunction,
  row: { allocatedKw: number; limitA: number | null; reason: string | null },
): FormulaText | null {
  if (row.reason == null) return null;
  const value = row.limitA ?? row.allocatedKw;
  return {
    formula: t('loadManagement.formula.allocated', {
      reason: t(`loadManagement.reasons.${row.reason}`, { defaultValue: row.reason }),
    }),
    calculation: t('loadManagement.formula.allocatedResult', {
      kw:
        row.limitA != null
          ? `${formatNumber(row.limitA, 1)} A (${kw(row.allocatedKw)})`
          : kw(row.allocatedKw),
    }),
    value,
  };
}
