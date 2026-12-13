// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import type { ContinuousLoadSource } from '@evtivity/load-rules/load-allocation';
import { withUnit, type FormulaText } from './formula-text';
import { kw } from './infrastructure-formulas';
import type { StationPath } from './infrastructure-detail-tree';

/** One unit with a load budget in `maxPowerParts`: its EVSE ratings, its cap and the cap's inputs. */
export interface MaxPowerUnitPart {
  unitId: string;
  unitName?: string | null;
  evseKw: number;
  capKw: number | null;
  kind?: 'ac' | 'dc';
  ratingA?: number | null;
  ratingKw?: number | null;
  continuousFactor?: number;
  /** The Continuous Load (%) of the box and where it comes from. */
  continuousPercent?: number;
  continuousSource?: ContinuousLoadSource;
  voltageV?: number | null;
  phaseFactor?: number | null;
}

/** The parts the reply's `stationMaxKw` adds up (`stationConnectedParts` on the server). */
export interface MaxPowerParts {
  evses: { evseNumber: number | null; unitId: string | null; kw: number | null }[];
  units: MaxPowerUnitPart[];
}

/** A unit box power figure: up to two decimals, "17.66 kW". */
function boxKw(value: number): string {
  return withUnit(value, 'kW', 2);
}

/** Terms of equal value grouped ("8 boxes x 17.66 kW"), a single one by its own name. */
function groupedTerms(
  items: ReadonlyArray<{ name: string; value: number }>,
  format: (v: number) => string,
  countLabel: (count: number) => string,
): string[] {
  const groups = new Map<string, { name: string; count: number }>();
  for (const item of items) {
    const key = format(item.value);
    const group = groups.get(key);
    if (group == null) groups.set(key, { name: item.name, count: 1 });
    else group.count += 1;
  }
  return [...groups.entries()].map(([value, g]) =>
    g.count > 1 ? `${countLabel(g.count)} x ${value}` : `${g.name} ${value}`,
  );
}

/**
 * Max Power: each EVSE outside a unit box at its highest connector rating,
 * each unit box with a budget at the lower of its usable power and its EVSE
 * ratings, added up, equal terms grouped. Null without parts (an older reply,
 * or no connector rows).
 */
export function maxPowerFormula(
  t: TFunction,
  parts: MaxPowerParts | null | undefined,
  unitNames: ReadonlyMap<string, string>,
): FormulaText | null {
  if (parts == null || parts.evses.length === 0) return null;
  const capped = parts.units.some((u) => u.capKw != null && u.capKw < u.evseKw);
  const formula = t(
    capped ? 'loadManagement.formula.maxPowerBoxes' : 'loadManagement.formula.maxPower',
  );
  const unrated = parts.evses.find((e) => e.kw == null);
  if (unrated != null) {
    return {
      formula,
      calculation: t('loadManagement.formula.maxPowerUnrated', {
        evse: unrated.evseNumber ?? '?',
      }),
      value: 0,
    };
  }
  const budgeted = new Set(parts.units.map((u) => u.unitId));
  const evseItems = parts.evses
    .filter((e) => e.unitId == null || !budgeted.has(e.unitId))
    .map((e) => ({ name: `EVSE ${String(e.evseNumber ?? '?')}`, value: e.kw ?? 0 }));
  const unitItems = parts.units.map((u) => ({
    name: unitNames.get(u.unitId) ?? u.unitName ?? t('loadManagement.formula.unitFallback'),
    value: u.capKw == null ? u.evseKw : Math.min(u.evseKw, u.capKw),
  }));
  const value = [...evseItems, ...unitItems].reduce((sum, item) => sum + item.value, 0);
  const terms = [
    ...groupedTerms(evseItems, kw, (count) => t('loadManagement.formula.evseCount', { count })),
    ...groupedTerms(unitItems, boxKw, (count) => t('loadManagement.formula.boxCount', { count })),
  ];
  return { formula, calculation: `${terms.join(' + ')} = ${kw(value)}`, value };
}

function usableKw(node: {
  maxContinuousKw: number;
  safetyMarginKw: number;
  capacityKw?: number;
}): number {
  return node.capacityKw ?? node.maxContinuousKw - node.safetyMarginKw;
}

/**
 * The numbers of the limit that held an allocation, named by the reply's
 * reason; null when the reply carries none for it.
 */
function bindingText(
  t: TFunction,
  reason: string,
  station: { stationMaxKw?: number; maxPowerKw: number; maxPowerParts?: MaxPowerParts | null },
  path: StationPath | null,
  unitNames: ReadonlyMap<string, string>,
): string | null {
  const maxKw = station.stationMaxKw ?? station.maxPowerKw;
  switch (reason) {
    case 'circuit_limit':
    case 'station_share': {
      if (path == null) return null;
      const charging = path.circuit.stations.filter((s) => s.hasActiveSession).length;
      return t('loadManagement.formula.bindingCircuit', {
        name: path.circuit.name,
        capacity: kw(path.circuit.maxContinuousKw),
        count: Math.max(1, charging),
      });
    }
    case 'panel_limit':
    case 'transformer_limit': {
      const wantTransformer = reason === 'transformer_limit';
      const nodes = (path?.ancestors ?? []).filter(
        (n) => (n.type === 'transformer') === wantTransformer,
      );
      if (nodes.length === 0) return null;
      return nodes
        .map((n) =>
          t('loadManagement.formula.bindingNode', { name: n.name, capacity: kw(usableKw(n)) }),
        )
        .join('; ');
    }
    case 'station_max':
    case 'connector_max':
      return maxKw > 0 ? t('loadManagement.formula.bindingStationMax', { max: kw(maxKw) }) : null;
    case 'reserved':
      return maxKw > 0 ? t('loadManagement.formula.bindingReserved', { max: kw(maxKw) }) : null;
    case 'unit_budget': {
      const units = (station.maxPowerParts?.units ?? []).filter((u) => u.capKw != null);
      if (units.length === 0) return null;
      return units
        .map((u) =>
          t('loadManagement.formula.bindingNode', {
            name: unitNames.get(u.unitId) ?? t('loadManagement.formula.unitFallback'),
            capacity: kw(u.capKw ?? 0),
          }),
        )
        .join('; ');
    }
    default:
      return null;
  }
}

/**
 * Allocated: the result of the sharing rules, so the tooltip names the limit
 * that held it (the reply's `allocationLimitedBy`) and that limit's numbers,
 * never a replay of the algorithm.
 */
export function allocatedFormula(
  t: TFunction,
  station: {
    allocatedLimitKw: number | null;
    allocationLimitedBy?: string | null;
    stationMaxKw?: number;
    maxPowerKw: number;
    maxPowerParts?: MaxPowerParts | null;
  },
  path: StationPath | null,
  unitNames: ReadonlyMap<string, string>,
): FormulaText | null {
  const allocated = station.allocatedLimitKw;
  if (allocated == null) return null;
  const reason = station.allocationLimitedBy ?? null;
  const formula =
    reason == null
      ? t('loadManagement.formula.allocatedUnknown')
      : t('loadManagement.formula.allocated', {
          reason: t(`loadManagement.reasons.${reason}`, { defaultValue: reason }),
        });
  const binding = reason == null ? null : bindingText(t, reason, station, path, unitNames);
  const result = t('loadManagement.formula.allocatedResult', { kw: kw(allocated) });
  return {
    formula,
    calculation: binding == null ? result : `${binding}; ${result}`,
    value: allocated,
  };
}
