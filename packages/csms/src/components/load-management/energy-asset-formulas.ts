// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { energyAssetSupply } from '@evtivity/load-rules/energy-supply';
import { formatPercentUpTo } from '@/lib/formatting';
import { type FormulaText } from './formula-text';
import { kw } from './infrastructure-formulas';
import type { EnergyAssetItem } from './load-management-types';

/** The asset's last reading as the supply rules take it, valued at the time it was received. */
function supplyAtReading(asset: EnergyAssetItem): { creditKw: number; loadKw: number | null } {
  const reading = asset.reading;
  const receivedAtMs = reading == null ? 0 : Date.parse(reading.receivedAt);
  return energyAssetSupply(
    {
      type: asset.type,
      inverterKw: asset.inverterKw,
      peakKwp: asset.peakKwp,
      maxDischargeKw: asset.maxDischargeKw,
      maxChargeKw: asset.maxChargeKw,
      gridCharging: asset.gridCharging,
      reservePercent: asset.reservePercent,
      ttlSeconds: asset.readingTtlSeconds,
      reading:
        reading == null
          ? null
          : {
              receivedAtMs,
              reportedAtMs: Date.parse(reading.reportedAt),
              powerKw: reading.powerKw,
              availableKw: reading.availableKw,
              socPercent: reading.socPercent,
            },
    },
    receivedAtMs,
  );
}

function ratingsText(values: ReadonlyArray<number | null>): string {
  return values
    .filter((v): v is number => v != null)
    .map(kw)
    .join(', ');
}

/**
 * The credit of a battery or solar asset (`energyAssetSupply`): solar the
 * higher of its power and its available power, at most the inverter rating
 * (else the peak rating); a battery its available power (else its power), at
 * most the lower of its discharge and inverter ratings, none while it charges
 * or at or below its reserve; none without a fresh reading.
 */
export function assetCreditFormula(t: TFunction, asset: EnergyAssetItem): FormulaText {
  const shown = asset.supply.creditKw;
  if (asset.supply.state !== 'fresh') {
    return {
      formula: t('loadManagement.formula.creditNoReading'),
      calculation: `= ${kw(0)}`,
      value: 0,
    };
  }
  const reading = asset.reading;
  if (reading == null) {
    return {
      formula: t('loadManagement.formula.creditSimulated'),
      calculation: `= ${kw(shown)}`,
      value: shown,
    };
  }
  const value = supplyAtReading(asset).creditKw;
  if (asset.type === 'solar') {
    const cap = asset.inverterKw ?? asset.peakKwp;
    return {
      formula: t('loadManagement.formula.creditSolar'),
      calculation:
        cap == null
          ? `= ${kw(0)}`
          : `min(max(${kw(reading.powerKw)}, ${kw(reading.availableKw ?? 0)}), ${kw(cap)}) = ${kw(
              value,
            )}`,
      value,
    };
  }
  if (reading.powerKw < 0) {
    return {
      formula: t('loadManagement.formula.creditBatteryCharging'),
      calculation: `${kw(reading.powerKw)} < 0 = ${kw(0)}`,
      value: 0,
    };
  }
  if (reading.socPercent != null && reading.socPercent <= asset.reservePercent) {
    return {
      formula: t('loadManagement.formula.creditBatteryReserve'),
      calculation: `${formatPercentUpTo(reading.socPercent, 0)} <= ${formatPercentUpTo(asset.reservePercent, 0)} = ${kw(
        0,
      )}`,
      value: 0,
    };
  }
  const ratings = ratingsText([asset.maxDischargeKw, asset.inverterKw]);
  return {
    formula: t('loadManagement.formula.creditBattery'),
    calculation:
      ratings === ''
        ? `= ${kw(0)}`
        : `min(${kw(reading.availableKw ?? reading.powerKw)}, ${ratings}) = ${kw(value)}`,
    value,
  };
}

/** The load a battery adds at its connection point: its charging power, or its charge rating without a fresh reading. */
export function assetLoadFormula(t: TFunction, asset: EnergyAssetItem): FormulaText | null {
  const load = asset.supply.loadKw;
  if (load <= 0 || asset.type !== 'battery') return null;
  if (asset.supply.state === 'fresh' && asset.reading != null && asset.reading.powerKw < 0) {
    return {
      formula: t('loadManagement.formula.loadBatteryCharging'),
      calculation: `-(${kw(asset.reading.powerKw)}) = ${kw(load)}`,
      value: load,
    };
  }
  return {
    formula: t('loadManagement.formula.loadBatteryNoReading'),
    calculation: `= ${kw(load)}`,
    value: load,
  };
}
