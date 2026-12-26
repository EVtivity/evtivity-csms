// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { freeSpotRects, freeSpotTypeOf, layoutFacingOf } from '@evtivity/lib/site-layout';
import { convertGenerated } from '@evtivity/lib/site-layout-generate';
import { chargerPieces } from '../edit-ops';
import { designedFramePoints } from '../frame-points';
import { fixtureInputs, type FixtureSite } from './helpers/fixture-site';
import { sitePlacement } from '../../site-layout-placement';
import {
  convexOverlap,
  rectCorners,
  checkElementForWrite,
  type Point,
  type DesignElement,
} from '@evtivity/lib/site-layout-design';

const fixtures = import.meta.glob<FixtureSite>('./fixtures/*.json', {
  import: 'default',
  eager: true,
});
const sites = Object.entries(fixtures).map(([path, f]): [string, FixtureSite] => [
  path.replace(/^.*\/|\.json$/g, ''),
  f,
]);

const SPACE_KINDS = new Set([
  'parking_space',
  'accessible_space',
  'bus_bay',
  'truck_lane',
  'pull_through_bay',
]);

function outline(e: DesignElement): Point[] {
  if (e.geometry.type === 'rect') return rectCorners(e.geometry);
  if (e.geometry.type === 'polygon') return e.geometry.points;
  throw new Error(`${e.kind} has no outline`);
}

describe('convert the generated layout', () => {
  it('has the nine demo sites', () => {
    expect(sites).toHaveLength(9);
  });

  describe.each(sites)('%s', (_name, fixture) => {
    const { stations, settings } = fixtureInputs(fixture);
    const { floors, report } = convertGenerated(stations, settings);
    const floor = floors[0];
    if (floor == null) throw new Error('no floor');
    const placement = sitePlacement(stations, settings);
    const spaces = floor.elements.filter((e) => SPACE_KINDS.has(e.kind));

    it('keeps the facing of the site in degrees', () => {
      expect(floor.facingDeg).toBe(layoutFacingOf(settings));
    });

    it('represents everything: the report is empty', () => {
      expect(report).toEqual([]);
    });

    it('stores only valid elements of the current version with unique ids', () => {
      for (const e of floor.elements) expect(checkElementForWrite(e)).toMatchObject({ ok: true });
      const ids = floor.elements.map((e) => e.id);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it('has one space per generated stall', () => {
      const { lot } = placement;
      if (placement.custom) {
        const want = [...placement.freePlaces.values()].reduce(
          (n, p) => n + freeSpotRects(p.spots, freeSpotTypeOf(p.placement)).length,
          0,
        );
        expect(spaces).toHaveLength(want);
      } else if (lot.depot != null) {
        expect(spaces).toHaveLength(lot.depot.bays.length + lot.depot.lanes.length);
      } else {
        const spots = lot.rowLengths.reduce((n, r) => n + r, 0);
        const accessible = spaces.filter((e) => e.kind === 'accessible_space').length;
        // Lot Edge: the rows without chargers are ordinary parking, all of their spaces drawn.
        const ordinary =
          lot.siteType === 'parking_lot'
            ? lot.rowLengths.filter((n) => n === 0).length * lot.cols
            : 0;
        expect(spaces.length + accessible).toBe(spots + ordinary);
      }
    });

    it('places every station and unit charger, read-only', () => {
      const placed = floor.equipment.filter((q) => q.kind === 'station');
      expect(placed.map((q) => q.refId).sort()).toEqual(placement.stations.map((s) => s.id).sort());
      expect(placed.every((q) => q.readOnly)).toBe(true);
    });

    it('keeps every transformer and energy asset where it stands', () => {
      for (const t of settings.transformers) {
        expect(floor.equipment).toContainEqual(
          expect.objectContaining({ id: `transformer:${t.id}`, readOnly: false }),
        );
      }
      expect(
        floor.equipment.filter((q) => q.kind === 'battery' || q.kind === 'solar_canopy'),
      ).toHaveLength(settings.energyAssets.length);
    });

    it('gives every EVSE a space that exists, EVSE 1 on the left stall', () => {
      const ids = new Set(spaces.map((e) => e.id));
      const byId = new Map(spaces.map((e) => [e.id, e]));
      for (const s of placement.stations) {
        const mine = floor.evseSpaces.filter((x) => x.stationId === s.id);
        expect(mine.map((x) => x.evseId).sort((a, b) => a - b)).toEqual(
          s.evses.map((e) => e.evseId).sort((a, b) => a - b),
        );
        for (const x of mine) expect(ids.has(x.spaceId)).toBe(true);
        const distinct = [
          ...new Set(mine.sort((a, b) => a.evseId - b.evseId).map((x) => x.spaceId)),
        ];
        if (distinct.length < 2) continue;
        // In the station's own frame, the stalls run left to right with the EVSE numbers.
        const pose = floor.equipment.find((q) => q.id === `station:${s.id}`);
        if (pose == null) throw new Error('no pose');
        const t = (pose.angleDeg * Math.PI) / 180;
        const localX = (id: string) => {
          const g = byId.get(id)?.geometry;
          if (g?.type !== 'rect') throw new Error('space is not a rectangle');
          const dx = g.center.x - pose.at.x;
          const dz = g.center.z - pose.at.z;
          return dx * Math.cos(t) + dz * Math.sin(t);
        };
        const xs = distinct.map(localX);
        expect([...xs].sort((a, b) => a - b)).toEqual(xs);
      }
    });

    it('lets no two spaces overlap', () => {
      for (let i = 0; i < spaces.length; i++) {
        for (let j = i + 1; j < spaces.length; j++) {
          const a = spaces[i];
          const b = spaces[j];
          if (a == null || b == null) continue;
          expect(convexOverlap(outline(a), outline(b)), `${a.id} and ${b.id}`).toBe(false);
        }
      }
    });
  });

  const floorOf = (name: string) => {
    const fixture = fixtures[`./fixtures/${name}.json`];
    if (fixture == null) throw new Error(`no ${name} fixture`);
    const { stations, settings } = fixtureInputs(fixture);
    const floor = convertGenerated(stations, settings).floors[0];
    if (floor == null) throw new Error('no floor');
    return { floor, lot: sitePlacement(stations, settings).lot };
  };

  it('draws the ordinary rows of a Lot Edge lot, numbered after the charging spaces', () => {
    const { floor, lot } = floorOf('harbor-point');
    expect(lot.rowLengths).toEqual([12, 0, 12]);
    const inner = floor.elements.filter((e) => e.id.startsWith('space-r1-'));
    expect(inner).toHaveLength(12);
    const held = new Set(floor.evseSpaces.map((s) => s.spaceId));
    expect(inner.some((e) => held.has(e.id))).toBe(false);
    const numbers = (id: string) =>
      floor.elements.flatMap((e) =>
        e.id.startsWith(id) && 'spaceNumber' in e ? [Number(e.spaceNumber)] : [],
      );
    expect(Math.min(...numbers('space-r1-'))).toBeGreaterThan(
      Math.max(...numbers('space-r0-'), ...numbers('space-r2-')),
    );
  });

  it('draws the truck side of a depot: lanes along +x, island bollards and road arrows', () => {
    const { floor, lot } = floorOf('northgate-depot');
    const lanes = floor.elements.filter((e) => e.kind === 'truck_lane');
    expect(lanes).toHaveLength(3);
    for (const [i, e] of lanes.entries()) {
      const b = lot.depot?.lanes[i];
      if (b == null) throw new Error('no lane');
      // The rectangle's depth, along which the lane is drawn, runs toward +x.
      expect(e.geometry.depthM).toBeCloseTo(b.maxX - b.minX, 3);
      expect(e.geometry.widthM).toBeCloseTo(b.maxZ - b.minZ, 3);
      expect(e.geometry.angleDeg).toBe(-90);
    }
    expect(floor.elements.filter((e) => e.kind === 'bollard')).toHaveLength(6);
    const arrows = (name: string) =>
      floor.elements.flatMap((e) =>
        e.kind === 'direction_arrow' && e.id.startsWith(name) ? [e.geometry.angleDeg] : [],
      );
    // In: away from the drive lane. Out: back to it.
    expect(arrows('entry-arrow')).toEqual([-90, -90]);
    expect(arrows('exit-arrow')).toEqual([90, 90]);
  });

  it('puts a curb round each apron of a custom site, which moves with its charger', () => {
    const { floor } = floorOf('willow-creek');
    const aprons = floor.elements.filter((e) => /^apron-(?!curb)/.test(e.id));
    expect(aprons.length).toBeGreaterThan(0);
    const pieces = chargerPieces(floor);
    for (const a of aprons) {
      const curb = a.id.replace('apron-', 'apron-curb-');
      expect(floor.elements.find((e) => e.id === curb)?.kind).toBe('curb');
      expect(pieces.find((ids) => ids.includes(`el:${a.id}`))).toContain(`el:${curb}`);
    }
  });

  it('frames the spaces of a street, not its road, curbs and sidewalks running on', () => {
    const { floor, lot } = floorOf('maple-street');
    const xs = designedFramePoints(floor.elements).map((p) => p.x);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThanOrEqual(lot.width);
  });

  it('turns a facing of 90 degrees into 90, not radians', () => {
    const harbor = fixtures['./fixtures/harbor-point.json'];
    if (harbor == null) throw new Error('no Harbor Point fixture');
    const turned: FixtureSite = {
      ...harbor,
      site: {
        ...harbor.site,
        layoutSettings:
          harbor.site.layoutSettings == null
            ? null
            : { ...harbor.site.layoutSettings, facingDeg: 90 },
      },
    };
    const { stations, settings } = fixtureInputs(turned);
    expect(convertGenerated(stations, settings).floors[0]?.facingDeg).toBe(90);
  });
});
