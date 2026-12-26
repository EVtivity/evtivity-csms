// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { NO_POWER_EQUIPMENT } from '@evtivity/lib/site-layout';
import { siteRegion } from '@evtivity/lib/site-region';
import type { DesignFloor } from '@evtivity/lib/site-layout-design';
import type { FixtureSite } from './helpers/fixture-site';
import harbor from './fixtures/harbor-point.json';
import { layoutForType, ownTypeOf } from '@evtivity/lib/site-layout-generate';
import { type DesignerSiteType } from '@evtivity/lib/site-layout-design';
import type { DesignerSite } from '../designer-site';
import { useDesignedScene } from '../use-designed-scene';

vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

const fixture = harbor as unknown as FixtureSite;
const site: DesignerSite = {
  stations: fixture.layout,
  stored: fixture.site.layoutSettings,
  equipment: fixture.site.powerEquipment ?? NO_POWER_EQUIPMENT,
  hierarchy: null,
  region: siteRegion(fixture.site),
  california: false,
  logoUrl: null,
  ownType: ownTypeOf(fixture.site.layoutSettings),
};

function sceneOf(type: DesignerSiteType, floors: readonly DesignFloor[], index: number) {
  const layout = layoutForType(site, type);
  return renderHook(() => useDesignedScene(layout, floors[index] ?? null, floors)).result.current;
}
const ids = (items: ReadonlyArray<{ id: string }>): string[] => items.map((i) => i.id).sort();
const empty = (level: number): DesignFloor => ({
  id: `level-${String(level)}`,
  name: `Level ${String(level)}`,
  level,
  facingDeg: 0,
  elements: [],
  equipment: [],
  evseSpaces: [],
  plan: null,
});

describe('useDesignedScene', () => {
  it('draws every charger and the power equipment on the ground floor of a parking lot, none on a new floor', () => {
    const floors = [...layoutForType(site, 'parking_lot').floors, empty(1)];
    const ground = sceneOf('parking_lot', floors, 0);
    expect(ids(ground.stations)).toEqual(ids(site.stations));
    expect(ground.settings.transformers.length).toBeGreaterThan(0);
    expect(ground.home).toBe(true);
    const upper = sceneOf('parking_lot', floors, 1);
    expect(upper.stations).toEqual([]);
    expect(upper.settings.transformers).toEqual([]);
    expect(upper.settings.energyAssets).toEqual([]);
    expect(upper.home).toBe(false);
  });

  it('draws each charger of a car park on one level only', () => {
    const floors = layoutForType(site, 'multi_storey').floors;
    expect(floors.length).toBeGreaterThan(1);
    const drawn = floors.flatMap((_, i) => sceneOf('multi_storey', floors, i).stations);
    expect(ids(drawn)).toEqual(ids(site.stations));
    expect(floors.filter((_, i) => sceneOf('multi_storey', floors, i).home)).toHaveLength(1);
  });

  it('draws a station no floor holds yet on the home floor', () => {
    const floors = [...layoutForType(site, 'parking_lot').floors, empty(1)].map((f) => ({
      ...f,
      equipment: f.equipment.filter((q) => q.kind !== 'station'),
    }));
    expect(ids(sceneOf('parking_lot', floors, 0).stations)).toEqual(ids(site.stations));
    expect(sceneOf('parking_lot', floors, 1).stations).toEqual([]);
  });
});
