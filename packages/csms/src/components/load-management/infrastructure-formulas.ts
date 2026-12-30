// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import {
  circuitConductorPhases,
  computeMaxContinuousKw,
  computeTransformerCapacityKw,
  effectiveCircuitVoltageV,
  type ContinuousLoad,
} from '@evtivity/load-rules/load-allocation';
import { continuousLoadOrDefault, continuousLoadTerm } from './continuous-load';
import { formatNumber, formatPercentUpTo } from '@/lib/formatting';
import { phaseFactorText, plain, withUnit, type FormulaText } from './formula-text';

/** A power figure as the detail pane shows it: one decimal, "63.5 kW". */
export function kw(value: number): string {
  return `${formatNumber(value, 1)} kW`;
}

/** The draw as a whole percent of a capacity, as the detail pane shows it (0 without a capacity). */
export function drawPercent(drawKw: number, capacityKw: number): number {
  return capacityKw > 0 ? Math.round((drawKw / capacityKw) * 100) : 0;
}

function capacityText(
  t: TFunction,
  formula: string,
  amps: number,
  voltageV: number,
  phases: number,
  load: ContinuousLoad | null | undefined,
): FormulaText {
  const cl = continuousLoadOrDefault(load);
  const value = computeMaxContinuousKw(amps, voltageV, phases, cl.percent);
  return {
    formula,
    calculation: `${withUnit(amps, 'A')} × ${withUnit(voltageV, 'V')} × ${phaseFactorText(
      phases,
    )} × ${continuousLoadTerm(t, cl)} = ${kw(value)}`,
    value,
  };
}

/**
 * Panel capacity: breaker × voltage × phase factor × Continuous Load (%)
 * (`computeMaxContinuousKw`), the percent set on the panel or the site
 * country default.
 */
export function panelCapacityFormula(
  t: TFunction,
  panel: {
    breakerRatingAmps: number;
    voltageV: number;
    phases: number;
    continuousLoad?: ContinuousLoad | null;
  },
): FormulaText {
  return capacityText(
    t,
    t('loadManagement.formula.capacityPanel'),
    panel.breakerRatingAmps,
    panel.voltageV,
    panel.phases,
    panel.continuousLoad,
  );
}

/**
 * Circuit capacity: breaker × circuit voltage × phase factor of its conductor
 * phases × Continuous Load (%), the circuit voltage its own when its panel
 * allows it, else the panel voltage (`effectiveCircuitVoltageV`,
 * `circuitConductorPhases`).
 */
export function circuitCapacityFormula(
  t: TFunction,
  circuit: {
    breakerRatingAmps: number;
    voltageV?: number | null;
    phaseConnections?: string | null;
    continuousLoad?: ContinuousLoad | null;
  },
  panel: { voltageV: number; phases: number },
): FormulaText {
  return capacityText(
    t,
    t('loadManagement.formula.capacityCircuit'),
    circuit.breakerRatingAmps,
    effectiveCircuitVoltageV(circuit.voltageV, panel.voltageV, panel.phases),
    circuitConductorPhases(circuit.phaseConnections, panel.phases),
    circuit.continuousLoad,
  );
}

/** Transformer capacity: kVA × power factor × loading limit (`computeTransformerCapacityKw`). */
export function transformerCapacityFormula(
  t: TFunction,
  transformer: { ratedKva: number | null; powerFactor: number; loadingLimitPercent: number },
): FormulaText | null {
  const value = computeTransformerCapacityKw(
    transformer.ratedKva,
    transformer.powerFactor,
    transformer.loadingLimitPercent,
  );
  if (value == null || transformer.ratedKva == null) return null;
  return {
    formula: t('loadManagement.formula.capacityTransformer'),
    calculation: `${withUnit(transformer.ratedKva, 'kVA')} × ${plain(
      transformer.powerFactor,
      2,
    )} × ${formatPercentUpTo(transformer.loadingLimitPercent, 0)} = ${kw(value)}`,
    value,
  };
}

/** The draw as a percent of a capacity or limit, as `capacityValue` shows it. */
export function drawPercentFormula(t: TFunction, drawKw: number, capacityKw: number): FormulaText {
  const value = drawPercent(drawKw, capacityKw);
  return {
    formula: t('loadManagement.formula.drawPercent'),
    calculation: `${kw(drawKw)} / ${kw(capacityKw)} × 100 = ${formatPercentUpTo(value, 0)}`,
    value,
  };
}

/**
 * The help of the Safety Margin field: load management limits the panel or
 * transformer to its usable power less the margin, and each phase of a
 * three-phase one to its phase capacity less a third of the margin. With the
 * numbers when editing an existing item (`current`).
 */
export function safetyMarginHint(
  t: TFunction,
  kind: 'panel' | 'transformer',
  current: { usableKw: number | null; marginKw: number; phases: number } | null,
): string {
  const text = t(
    kind === 'panel'
      ? 'loadManagement.safetyMarginHintPanel'
      : 'loadManagement.safetyMarginHintTransformer',
  );
  if (current == null || current.usableKw == null || !Number.isFinite(current.marginKw)) {
    return text;
  }
  const limit = current.usableKw - current.marginKw;
  const sum = `${kw(current.usableKw)} - ${kw(current.marginKw)} = ${kw(limit)}`;
  const calculation =
    current.phases === 3
      ? t('loadManagement.formula.marginPerPhase', {
          sum,
          kw: withUnit(current.marginKw / 3, 'kW', 2),
        })
      : sum;
  return `${text} ${t('loadManagement.formula.withCurrentNumbers', { calculation })}`;
}
