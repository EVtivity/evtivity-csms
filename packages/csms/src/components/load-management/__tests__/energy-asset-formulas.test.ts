// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { assetCreditFormula, assetLoadFormula } from '../energy-asset-formulas';
import { kw } from '../infrastructure-formulas';
import type { EnergyAssetItem } from '../load-management-types';

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts == null ? key : `${key}:${JSON.stringify(opts)}`) as unknown as TFunction;

const AT = '2026-12-01T10:00:00.000Z';

function asset(overrides: Partial<EnergyAssetItem> = {}): EnergyAssetItem {
  return {
    id: 'ena_1',
    siteId: 'sit_1',
    type: 'solar',
    name: 'Canopy',
    capacityKwh: null,
    peakKwp: 50,
    inverterKw: 40,
    maxDischargeKw: null,
    maxChargeKw: null,
    phases: 3,
    connectionTransformerId: null,
    connectionPanelId: 'pnl_1',
    gridCharging: 'never',
    reservePercent: 10,
    telemetry: 'api',
    readingTtlSeconds: 120,
    reading: {
      reportedAt: AT,
      receivedAt: AT,
      powerKw: 30,
      availableKw: 35,
      socPercent: null,
      source: 'api',
    },
    supply: { state: 'fresh', counted: true, creditKw: 35, loadKw: 0 },
    ...overrides,
  };
}

describe('energy asset formulas', () => {
  it('credits solar at the higher of power and available, capped at the inverter', () => {
    const a = asset();
    const f = assetCreditFormula(t, a);
    expect(kw(f.value)).toBe(kw(a.supply.creditKw));
    expect(f.calculation).toBe('min(max(30.0 kW, 35.0 kW), 40.0 kW) = 35.0 kW');
    const capped = asset({
      inverterKw: 20,
      supply: { state: 'fresh', counted: true, creditKw: 20, loadKw: 0 },
    });
    expect(assetCreditFormula(t, capped).value).toBe(capped.supply.creditKw);
  });

  it('credits a battery at its available power within its lowest rating', () => {
    const a = asset({
      type: 'battery',
      peakKwp: null,
      capacityKwh: 200,
      maxDischargeKw: 50,
      inverterKw: 60,
      reading: {
        reportedAt: AT,
        receivedAt: AT,
        powerKw: 20,
        availableKw: 70,
        socPercent: 60,
        source: 'api',
      },
      supply: { state: 'fresh', counted: true, creditKw: 50, loadKw: 0 },
    });
    const f = assetCreditFormula(t, a);
    expect(f.value).toBe(a.supply.creditKw);
    expect(f.calculation).toBe('min(70.0 kW, 50.0 kW, 60.0 kW) = 50.0 kW');
  });

  it('gives no battery credit at the reserve or while charging, and names the charging load', () => {
    const base = {
      type: 'battery' as const,
      peakKwp: null,
      maxDischargeKw: 50,
      inverterKw: 60,
      maxChargeKw: 40,
    };
    const reserve = asset({
      ...base,
      reading: {
        reportedAt: AT,
        receivedAt: AT,
        powerKw: 20,
        availableKw: 30,
        socPercent: 8,
        source: 'api',
      },
      supply: { state: 'fresh', counted: true, creditKw: 0, loadKw: 0 },
    });
    expect(assetCreditFormula(t, reserve).value).toBe(0);
    expect(assetCreditFormula(t, reserve).calculation).toBe('8% <= 10% = 0.0 kW');
    const charging = asset({
      ...base,
      reading: {
        reportedAt: AT,
        receivedAt: AT,
        powerKw: -12,
        availableKw: null,
        socPercent: 40,
        source: 'api',
      },
      supply: { state: 'fresh', counted: true, creditKw: 0, loadKw: 12 },
    });
    expect(assetCreditFormula(t, charging).value).toBe(0);
    const load = assetLoadFormula(t, charging);
    expect(load?.value).toBe(charging.supply.loadKw);
    expect(load?.calculation).toBe('-(-12.0 kW) = 12.0 kW');
  });

  it('gives no credit without a fresh reading and counts a grid-charging battery at its rating', () => {
    const stale = asset({
      type: 'battery',
      peakKwp: null,
      maxChargeKw: 40,
      gridCharging: 'possible',
      supply: { state: 'stale', counted: true, creditKw: 0, loadKw: 40 },
    });
    expect(assetCreditFormula(t, stale).value).toBe(0);
    const load = assetLoadFormula(t, stale);
    expect(load?.formula).toBe('loadManagement.formula.loadBatteryNoReading');
    expect(load?.value).toBe(40);
    expect(assetLoadFormula(t, asset())).toBeNull();
  });
});
