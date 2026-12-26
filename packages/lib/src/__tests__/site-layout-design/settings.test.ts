// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  DESIGN_SETTING_FIELDS,
  designSettingsSchema,
  effectiveDesignSettings,
  type DesignSettings,
} from '../../site-layout-design/settings.js';
import {
  LAYOUT_GRID_LIMITS as L,
  chargerMountingOf,
  chargerPlacementOf,
  layoutFacingOf,
  type SiteLayoutSettings,
} from '../../site-layout.js';

const parse = (value: unknown): boolean => designSettingsSchema.safeParse(value).success;

/** A design value and a different stored value for every field. */
const DESIGN: Required<DesignSettings> = {
  spotsPerRow: 12,
  rows: 4,
  facingDeg: 90,
  chargerPlacement: 'lot_edge',
  chargers: 6,
  mounting: 'stall',
  chargersLeft: 3,
  chargersRight: 2,
  busBays: 5,
  truckLanes: 1,
};
const STORED: SiteLayoutSettings = {
  siteType: 'parking_lot',
  spotsPerRow: 8,
  rows: 2,
  facingDeg: 180,
  chargerPlacement: 'islands',
  chargers: 2,
  mounting: 'wall',
  chargersLeft: 1,
  chargersRight: 1,
  busBays: 2,
  truckLanes: 2,
  transformers: [{ id: 'tr_1', x: -5, z: 3 }],
};

describe('designSettingsSchema', () => {
  it('accepts an empty object and every field at its limits', () => {
    expect(parse({})).toBe(true);
    expect(parse(DESIGN)).toBe(true);
    expect(parse({ spotsPerRow: L.spotsPerRow.max, rows: L.rows.min })).toBe(true);
    expect(parse({ chargersLeft: 0, chargersRight: 1, busBays: 0, truckLanes: 1 })).toBe(true);
  });

  it('refuses values outside the stored settings ranges', () => {
    expect(parse({ spotsPerRow: L.spotsPerRow.max + 1 })).toBe(false);
    expect(parse({ spotsPerRow: 0 })).toBe(false);
    expect(parse({ rows: L.rows.max + 1 })).toBe(false);
    expect(parse({ rows: 1.5 })).toBe(false);
    expect(parse({ facingDeg: 45 })).toBe(false);
    expect(parse({ chargerPlacement: 'roof' })).toBe(false);
    expect(parse({ chargers: 0 })).toBe(false);
    expect(parse({ mounting: 'ceiling' })).toBe(false);
    expect(parse({ chargersLeft: -1 })).toBe(false);
    expect(parse({ chargersRight: L.chargersPerSide.max + 1 })).toBe(false);
    expect(parse({ busBays: L.depotSpots.max + 1 })).toBe(false);
    expect(parse({ truckLanes: -1 })).toBe(false);
  });

  it('refuses an unknown field and an empty street or depot', () => {
    expect(parse({ transformers: [] })).toBe(false);
    expect(parse({ siteType: 'depot' })).toBe(false);
    expect(parse({ chargersLeft: 0, chargersRight: 0 })).toBe(false);
    expect(parse({ busBays: 0, truckLanes: 0 })).toBe(false);
  });
});

describe('effectiveDesignSettings', () => {
  it('lists the fields of the removed Site Settings panel', () => {
    expect([...DESIGN_SETTING_FIELDS].sort()).toEqual(Object.keys(DESIGN).sort());
  });

  for (const field of DESIGN_SETTING_FIELDS) {
    it(`${field}: the design value wins over the stored one`, () => {
      const out = effectiveDesignSettings({ [field]: DESIGN[field] }, STORED);
      expect(out[field]).toBe(DESIGN[field]);
      expect(STORED[field]).not.toBe(DESIGN[field]);
    });

    it(`${field}: the stored value stays while the design leaves it out`, () => {
      expect(effectiveDesignSettings({}, STORED)[field]).toBe(STORED[field]);
      expect(effectiveDesignSettings(undefined, STORED)[field]).toBe(STORED[field]);
    });

    it(`${field}: absent when neither sets it`, () => {
      expect(effectiveDesignSettings({}, {})[field]).toBeUndefined();
    });
  }

  it('keeps every stored field the design does not hold', () => {
    const out = effectiveDesignSettings(DESIGN, STORED);
    expect(out.siteType).toBe('parking_lot');
    expect(out.transformers).toEqual(STORED.transformers);
  });

  it('reads the defaults when neither sets a field', () => {
    const none = effectiveDesignSettings({}, {});
    expect(chargerMountingOf(none)).toBe('wall');
    expect(chargerPlacementOf({ ...none, siteType: 'parking_lot' })).toBe('islands');
    const lot = effectiveDesignSettings({}, { spotsPerRow: 10, rows: 2, facingDeg: 0 as const });
    expect(layoutFacingOf({ ...lot, siteType: 'parking_lot' })).toBe(0);
    expect(
      layoutFacingOf({ ...effectiveDesignSettings({ facingDeg: 270 }, lot), siteType: 'depot' }),
    ).toBe(270);
  });
});
