// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A saved design follows the station list of the site: it loads as it was saved while the list
// is the same, a station
// added later gets a place and its spaces, one that left takes its charger
// away, and nothing drawn by hand changes.

import { describe, expect, it, vi } from 'vitest';
import {
  checkDesignForWrite,
  designToStored,
  type DesignElement,
  type DesignFloor,
  type DesignerSiteType,
} from '@evtivity/lib/site-layout-design';
import { bayToPosition } from '@evtivity/lib/site-layout';
import { lotDimensions } from '../../regions';
import { sitePlacement } from '../../site-layout-placement';
import { isSpaceKind, outlinesOverlap } from '../footprints';
import { boundsOf } from '../selection-ops';
import { outlineOf } from '../shape-ops';
import { stationsOn, withSiteChanges } from '../site-changes';
import { layoutForType } from '@evtivity/lib/site-layout-generate';
import type { DesignerSite } from '../designer-site';
import { accessibleHoldersOf } from '../use-designed-scene';
import { SITES, withNewStation } from './helpers/designer-sites';

vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

const BENCH: DesignElement = {
  id: 'bench-mine',
  kind: 'bench',
  v: 1,
  geometry: { type: 'point', at: { x: 3.21, z: 4.56 }, angleDeg: 12 },
};

/** The design of a site as it was saved: the drawing of its type, a bench drawn by hand. */
function savedOf(site: DesignerSite, type: DesignerSiteType = site.ownType): DesignFloor[] {
  return layoutForType(site, type).floors.map((f, i) =>
    i === 0 ? { ...f, elements: [...f.elements, BENCH] } : f,
  );
}
const heldOf = (floors: DesignFloor[]) => ({
  stations: stationsOn(floors),
  accessible: new Map(accessibleHoldersOf(floors)),
});
const opened = (
  floors: DesignFloor[],
  site: DesignerSite,
  type: DesignerSiteType = site.ownType,
): DesignFloor[] =>
  withSiteChanges(
    floors,
    layoutForType(site, type, undefined, heldOf(floors)),
    site.stations,
    lotDimensions(site.region),
  );
const siteOf = (name: string): DesignerSite => {
  const site = SITES[name];
  if (site == null) throw new Error(`no site ${name}`);
  return site;
};
const NEW_TYPES: readonly DesignerSiteType[] = [
  'blank',
  'multifamily',
  'multi_storey',
  'fast_charging_hub',
  'truck_coach',
  'campus',
];
const CASES: Array<[string, string, DesignerSiteType]> = [
  ...Object.keys(SITES).map((n): [string, string, DesignerSiteType] => [n, n, siteOf(n).ownType]),
  ...NEW_TYPES.map((t): [string, string, DesignerSiteType] => [t, 'parking lot', t]),
];

/** Everything saved is there as it was, and the new charger stands clear with its own spaces. */
function expectPlaced(before: DesignFloor[], after: DesignFloor[], site: DesignerSite): void {
  before.forEach((f, i) => {
    const next = after[i];
    expect(next?.elements.slice(0, f.elements.length)).toEqual(f.elements);
    expect(next?.equipment.slice(0, f.equipment.length)).toEqual(f.equipment);
    expect(next?.evseSpaces.slice(0, f.evseSpaces.length)).toEqual(f.evseSpaces);
  });
  const floor = after.find((f) => f.equipment.some((q) => q.refId.startsWith('sta_new')));
  if (floor == null) throw new Error('the new charger is on no floor');
  const charger = floor.equipment.find((q) => q.refId.startsWith('sta_new'));
  const own = floor.evseSpaces.filter((s) => s.stationId.startsWith('sta_new'));
  const station = site.stations.find((s) => s.id === 'sta_new');
  expect(own.map((s) => s.evseId).sort()).toEqual(station?.evses.map((e) => e.evseId).sort());
  const spaces = new Set(own.map((s) => s.spaceId));
  const others = new Set(
    floor.evseSpaces.filter((s) => !s.stationId.startsWith('sta_new')).map((s) => s.spaceId),
  );
  for (const id of spaces) {
    expect(others.has(id), `${id} serves one charger`).toBe(false);
    const space = floor.elements.find((e) => e.id === id);
    expect(space, `${id} is drawn`).toBeDefined();
    // The accessible space stays whose it was.
    expect(space?.kind).not.toBe('accessible_space');
    if (space == null) continue;
    for (const e of floor.elements) {
      if (e.id === id || !isSpaceKind(e.kind)) continue;
      expect(outlinesOverlap(outlineOf(space), outlineOf(e)), `${id} on ${e.id}`).toBe(false);
    }
  }
  for (const q of floor.equipment) {
    if (q === charger || q.kind !== 'station' || charger == null) continue;
    if (q.refId.startsWith('sta_new')) continue;
    expect(Math.hypot(q.at.x - charger.at.x, q.at.z - charger.at.z)).toBeGreaterThan(1.5);
  }
  // The server takes it.
  const check = checkDesignForWrite(designToStored({ v: 1, floors: after }), []);
  expect(check.ok).toBe(true);
}

describe('withSiteChanges', () => {
  it.each(CASES)('opens a saved %s as it was saved', (_name, siteName, type) => {
    const site = siteOf(siteName);
    const floors = savedOf(site, type);
    expect(opened(floors, site, type)).toBe(floors);
  });

  it.each(CASES)('gives a station added to a saved %s a place and spaces', (_n, siteName, type) => {
    const site = siteOf(siteName);
    const floors = savedOf(site, type);
    const grown = withNewStation(site);
    const after = opened(floors, grown, type);
    expectPlaced(floors, after, grown);
    // The first save keeps the place: opened again, nothing moves.
    expect(opened(after, grown, type)).toBe(after);
  });

  it('keeps the power equipment of the design when the viewer may not read it', () => {
    const site = siteOf('parking lot');
    const floors = savedOf(site);
    const power = (list: DesignFloor[]) =>
      list.flatMap((f) => f.equipment.filter((q) => q.kind !== 'station').map((q) => q.refId));
    expect(power(floors).length).toBeGreaterThan(0);
    const hidden = { ...site, equipment: { transformers: [], energyAssets: [] } };
    const open = (equipmentHidden: boolean) =>
      withSiteChanges(
        floors,
        layoutForType(hidden, site.ownType, undefined, heldOf(floors)),
        site.stations,
        lotDimensions(site.region),
        equipmentHidden,
      );
    // Absent is not empty: nothing goes.
    expect(open(true)).toBe(floors);
    // A site whose equipment was deleted loses it.
    expect(power(open(false))).toEqual([]);
  });

  it('makes new spaces with a drive aisle on clear ground when no drawn space is free', () => {
    const site = siteOf('parking lot');
    const floors = savedOf(site).map((f) => {
      const used = new Set(f.evseSpaces.map((s) => s.spaceId));
      return {
        ...f,
        elements: f.elements.filter((e) => e.kind !== 'parking_space' || used.has(e.id)),
      };
    });
    const grown = withNewStation(site);
    const after = opened(floors, grown);
    expectPlaced(floors, after, grown);
    const before = floors[0];
    const added = after[0]?.elements.slice(before?.elements.length) ?? [];
    const paving = added.find((e) => e.kind === 'paved_area');
    const spaces = added.filter((e) => e.kind === 'parking_space');
    expect(spaces.length).toBeGreaterThan(0);
    const ground = paving == null ? null : boundsOf([outlineOf(paving)]);
    const stalls = boundsOf(spaces.map(outlineOf));
    const charger = after[0]?.equipment.at(-1);
    if (ground == null || stalls == null || charger == null) throw new Error('nothing was added');
    // The aisle of the region in front of the stalls, on the side away from the charger.
    const aisle = Math.max(ground.maxZ - stalls.maxZ, stalls.minZ - ground.minZ);
    expect(aisle).toBeGreaterThanOrEqual(lotDimensions(site.region).laneWidthM);
    // Clear of everything drawn and of the working space of the power equipment.
    for (const e of before?.elements ?? []) {
      if (paving != null && e.geometry.type !== 'polyline') {
        expect(outlinesOverlap(outlineOf(paving), outlineOf(e)), e.id).toBe(false);
      }
    }
    for (const q of before?.equipment ?? []) {
      if (q.kind === 'station') continue;
      const dx = Math.max(ground.minX - q.at.x, q.at.x - ground.maxX, 0);
      const dz = Math.max(ground.minZ - q.at.z, q.at.z - ground.maxZ, 0);
      expect(Math.max(dx, dz)).toBeGreaterThanOrEqual(4.5 - 1e-6);
    }
  });

  it('places several new stations apart', () => {
    const site = siteOf('parking lot');
    const floors = savedOf(site, 'multifamily');
    const grown = withNewStation(withNewStation(site, 'sta_new'), 'sta_more', 3);
    const after = opened(floors, grown, 'multifamily');
    expectPlaced(floors, after, grown);
    expect(stationsOn(after).has('sta_more')).toBe(true);
  });

  it.each(CASES)(
    'takes away the charger of a station that left a saved %s, keeps its space',
    (_n, siteName, type) => {
      const site = siteOf(siteName);
      const floors = savedOf(site, type);
      const left = site.stations[0]?.id ?? '';
      // Locked and grouped, so no list keeps the name of the charger that is gone.
      const charger = `eq:station:${left}`;
      const grouped = floors.map((f) => ({
        ...f,
        pinned: [charger],
        groups: [{ id: 'g', itemIds: [charger, 'el:bench-mine'] }],
      }));
      const after = opened(grouped, { ...site, stations: site.stations.slice(1) }, type);
      expect(stationsOn(after)).toEqual(new Set(site.stations.slice(1).map((s) => s.id)));
      expect(after.flatMap((f) => f.evseSpaces).some((s) => s.stationId.startsWith(left))).toBe(
        false,
      );
      expect(after.map((f) => f.elements)).toEqual(floors.map((f) => f.elements));
      if (stationsOn(floors).has(left)) {
        expect(after.flatMap((f) => f.pinned ?? []).some((id) => id === charger)).toBe(false);
      }
    },
  );
});

describe('the generated layout behind a saved design', () => {
  const held = (site: DesignerSite) => heldOf(savedOf(site));

  it.each(['depot', 'curbside'])('adds a %s spot for a station past a full one', (name) => {
    const site = siteOf(name);
    const grown = withNewStation(site);
    const plain = layoutForType(grown, site.ownType);
    const behind = layoutForType(grown, site.ownType, undefined, held(site));
    expect(plain.report.some((r) => r.refId === 'sta_new')).toBe(true);
    expect(behind.report.some((r) => r.refId === 'sta_new')).toBe(false);
    // The switchboards keep standing beside the ground the design drew.
    expect(behind.ground).toEqual(expect.objectContaining({ siteType: site.ownType }));
    expect(layoutForType(site, site.ownType, undefined, held(site)).ground).toBeUndefined();
  });

  it('leaves the accessible space with the charger the design drew it for', () => {
    const site = siteOf('parking lot');
    const holders = accessibleHoldersOf(savedOf(site));
    expect(holders.length).toBeGreaterThan(0);
    const grown = withNewStation(site);
    const behind = layoutForType(grown, 'parking_lot', undefined, held(site));
    expect(accessibleHoldersOf(behind.floors)).toEqual(holders);
  });

  it('keeps the aisle of the accessible space for a station the API put on it', () => {
    const site = siteOf('parking lot');
    const floors = savedOf(site);
    const layout = layoutForType(site, 'parking_lot');
    const dims = lotDimensions(site.region);
    const aisle = sitePlacement(layout.stations, layout.settings, dims).access?.aisle;
    if (aisle == null) throw new Error('no accessible space');
    const at = bayToPosition(aisle);
    const grown = withNewStation(site);
    const stations = grown.stations.map((s) =>
      s.id === 'sta_new' ? { ...s, positionX: at.x, positionY: at.y } : s,
    );
    const after = opened(floors, { ...grown, stations });
    expectPlaced(floors, after, grown);
    // Saved, the charger still holds that slot of the API: the space stays whose it was.
    const saved = layoutForType({ ...grown, stations }, 'parking_lot', undefined, heldOf(after));
    const p = sitePlacement(saved.stations, saved.settings, dims, heldOf(after).accessible);
    expect(p.access?.aisle).toEqual(aisle);
  });

  it.each(Object.keys(SITES))('has the accessible space where a saved %s drew it', (name) => {
    const site = siteOf(name);
    const dims = lotDimensions(site.region);
    const plain = layoutForType(site, site.ownType);
    const p = sitePlacement(plain.stations, plain.settings, dims);
    const behind = sitePlacement(plain.stations, plain.settings, dims, held(site).accessible);
    expect(behind.access).toEqual(p.access);
    expect([...behind.places]).toEqual([...p.places]);
  });
});
