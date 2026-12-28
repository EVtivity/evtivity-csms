// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

interface Texts {
  loadManagement: Record<string, unknown>;
  audit: { fields: Record<string, string> };
  errors: Record<string, string>;
}
const LOCALES = Object.entries(
  import.meta.glob<Texts>('../locales/*.json', { import: 'default', eager: true }),
);

/** Field of a request body -> the label of its field in the load management forms. */
const LABELS: Record<string, string> = {
  breakerRatingAmps: 'breakerRating',
  voltageV: 'voltage',
  phases: 'phases',
  continuousLoadPercent: 'continuousLoad',
  safetyMarginKw: 'safetyMargin',
  oversubscriptionRatio: 'oversubscriptionRatio',
  phaseConnections: 'phaseConnections',
  transformerId: 'fedByTransformer',
  parentPanelId: 'parentPanel',
  phaseRotation: 'phaseRotation',
  estimatedDrawKw: 'estimatedDraw',
  ratedKva: 'ratedKva',
  secondaryVoltageV: 'secondaryVoltage',
  powerFactor: 'powerFactor',
  loadingLimitPercent: 'loadingLimit',
  fedFromPanelId: 'fedFromPanel',
  capacityKwh: 'capacityKwh',
  peakKwp: 'peakKwp',
  inverterKw: 'inverterKw',
  maxDischargeKw: 'maxDischargeKw',
  maxChargeKw: 'maxChargeKw',
  connectionTransformerId: 'connectionPoint',
  connectionPanelId: 'connectionPoint',
  gridCharging: 'gridCharging',
  reservePercent: 'reservePercent',
  telemetry: 'telemetry',
  readingTtlSeconds: 'readingTtl',
  loadMinPowerKw: 'minPower',
};

describe.each(LOCALES)('load management texts of %s', (_file, texts) => {
  it('calls a refused field what its form calls it', () => {
    for (const [field, label] of Object.entries(LABELS)) {
      expect([field, texts.audit.fields[field]]).toEqual([field, texts.loadManagement[label]]);
    }
  });

  it('writes the multiplication sign in one way', () => {
    const strings = JSON.stringify([
      texts.loadManagement.formula,
      texts.loadManagement.transformerCapacityRule,
    ]);
    expect(strings).toContain(' × ');
    expect(strings).not.toMatch(/ x /);
  });

  it('names the panels a transformer feeds', () => {
    expect(texts.errors.TRANSFORMER_FEEDS_PANEL).toContain('{{panels}}');
    expect(texts.errors.UNIT_LOAD_BUDGET_TOO_LOW).toContain('{{minimumA}}');
    expect(texts.errors.UNIT_LOAD_BUDGET_TOO_LOW).toContain('{{percent}}');
  });
});

describe('English load management texts', () => {
  const en = LOCALES.find(([file]) => file.endsWith('/en.json'))?.[1];

  it('fit every action they answer', () => {
    // Blocking a station, a new limit method, a unit rating and the limit check.
    expect(en?.errors.STATION_HAS_ACTIVE_SESSION).not.toMatch(/block/i);
    // Placing a station, and deleting a panel or a circuit.
    expect(en?.errors.LOCAL_CONTROLLER_CIRCUIT_INVALID).not.toMatch(/placed/i);
    // A load is on a circuit or on a panel.
    expect(en?.loadManagement.deleteUnmanagedLoadDescription).not.toMatch(/circuit/i);
    expect(en?.loadManagement.confirmDeletePanelWithSubPanels).toMatch(/sub-panels stay/i);
  });
});
