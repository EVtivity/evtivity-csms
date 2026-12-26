// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The generated drawing follows the design's own layout values field by
// field, and the stored settings where the design sets none.

import { describe, expect, it } from 'vitest';
import { NO_POWER_EQUIPMENT, layoutCapacity } from '@evtivity/lib/site-layout';
import type { FixtureSite } from './helpers/fixture-site';
import { layoutForType, ownTypeOf } from '@evtivity/lib/site-layout-generate';
import type { DesignerSite } from '../designer-site';
import harbor from './fixtures/harbor-point.json';
import lakeside from './fixtures/lakeside-retail.json';
import maple from './fixtures/maple-street.json';
import northgate from './fixtures/northgate-depot.json';
import { siteRegion } from '@evtivity/lib/site-region';

function siteOf(raw: unknown): DesignerSite {
  const f = raw as FixtureSite;
  return {
    stations: f.layout,
    stored: f.site.layoutSettings,
    equipment: f.site.powerEquipment ?? NO_POWER_EQUIPMENT,
    hierarchy: f.loadManagement?.hierarchy ?? null,
    region: siteRegion(f.site),
    california: false,
    logoUrl: null,
    ownType: ownTypeOf(f.site.layoutSettings),
    controllers: [],
  };
}

describe('layoutForType with the design layout values', () => {
  it('draws the stored values while the design sets none', () => {
    const site = siteOf(harbor);
    const stored = layoutForType(site, 'parking_lot');
    expect(layoutForType(site, 'parking_lot', {}).settings.spotsPerRow).toBe(12);
    expect(stored.settings).toMatchObject({
      spotsPerRow: 12,
      rows: 3,
      chargerPlacement: 'lot_edge',
    });
  });

  it('draws each design value over the stored one and redraws the floor', () => {
    const site = siteOf(harbor);
    const stored = layoutForType(site, 'parking_lot');
    const wider = layoutForType(site, 'parking_lot', { spotsPerRow: 14, facingDeg: 90 });
    expect(wider.settings).toMatchObject({ spotsPerRow: 14, rows: 3, facingDeg: 90 });
    expect(JSON.stringify(wider.floors)).not.toBe(JSON.stringify(stored.floors));
    const islands = layoutForType(site, 'parking_lot', { chargerPlacement: 'islands' });
    expect(layoutCapacity(islands.settings)).toBe(36);
    // Every station keeps its place on the new layout.
    expect(wider.stations.map((s) => s.id).sort()).toEqual(site.stations.map((s) => s.id).sort());
  });

  it('takes the design mounting over the stored one, both ways', () => {
    const site = siteOf(lakeside);
    expect(layoutForType(site, 'office_retail').settings.mounting).toBe('wall');
    expect(layoutForType(site, 'office_retail', { mounting: 'stall' }).settings.mounting).toBe(
      'stall',
    );
    const stall = { ...site, stored: { ...site.stored!, mounting: 'stall' as const } };
    expect(layoutForType(stall, 'office_retail', { mounting: 'wall' }).settings.mounting).toBe(
      'wall',
    );
    expect(layoutForType(site, 'office_retail', { chargers: 14 }).settings.chargers).toBe(14);
  });

  it('draws the street and depot counts of the design', () => {
    const street = layoutForType(siteOf(maple), 'curbside', { chargersRight: 6 }).settings;
    expect(street).toMatchObject({ chargersLeft: 5, chargersRight: 6 });
    const depot = layoutForType(siteOf(northgate), 'depot', {
      busBays: 7,
      facingDeg: 180,
    }).settings;
    expect(depot).toMatchObject({ busBays: 7, truckLanes: 3, facingDeg: 180 });
  });

  it('keeps the design values of a type the site is switched to, and grows only the counts it left', () => {
    const site = siteOf(harbor);
    const office = layoutForType(site, 'office_retail', { chargers: 20, mounting: 'stall' });
    expect(office.settings).toMatchObject({
      siteType: 'office_retail',
      chargers: 20,
      mounting: 'stall',
    });
    // A template draws free positions and reads no layout values.
    expect(layoutForType(site, 'campus', { spotsPerRow: 3 }).settings.siteType).toBe('custom');
  });
});
