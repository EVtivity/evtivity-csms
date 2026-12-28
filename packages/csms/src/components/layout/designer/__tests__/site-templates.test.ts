// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { designTemplate, templateCounts } from '@evtivity/lib/site-layout-generate';
import { DESIGN_SITE_TYPES, type DesignSiteType } from '@evtivity/lib/site-layout-design';
import {
  convexOverlap,
  rectCorners,
  checkElementForWrite,
  type Point,
  type DesignElement,
  type ElementOf,
} from '@evtivity/lib/site-layout-design';

const station = (id: string, evses: number) => ({
  id,
  chargingKind: 'ac' as const,
  evses: Array.from({ length: evses }, (_, i) => ({
    evseId: i + 1,
    status: 'available',
    connectors: [],
  })),
});

const COUNTS: Record<
  DesignSiteType,
  { spaces: number; floors?: number; bays?: number; areas?: number }
> = {
  blank: { spaces: 4, bays: 1 },
  single_family_home: { spaces: 2 },
  multifamily: { spaces: 8 },
  underground_garage: { spaces: 30 },
  multi_storey: { spaces: 24, floors: 3 },
  large_public: { spaces: 60 },
  fast_charging_hub: { spaces: 8, bays: 2 },
  truck_coach: { spaces: 4, bays: 4 },
  campus: { spaces: 40, areas: 3 },
};

/** Things that stand on the ground and may not overlap a space or each other. */
const SOLID = new Set([
  'parking_space',
  'accessible_space',
  'pull_through_bay',
  'bus_bay',
  'truck_lane',
  'pillar',
  'stair_core',
  'elevator_core',
  'building',
  'ramp',
  'curb_island',
]);

function outline(e: DesignElement): Point[] {
  if (e.geometry.type === 'rect') return rectCorners(e.geometry);
  if (e.geometry.type === 'polygon') return e.geometry.points;
  return [];
}

/** Whether every point lies inside or on convex outline `hull` (corners in either turn order). */
function within(points: readonly Point[], hull: readonly Point[]): boolean {
  const side = (p: Point, a: Point, b: Point) =>
    (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
  return points.every((p) => {
    const s = hull.map((a, i) => side(p, a, hull[(i + 1) % hull.length] ?? a));
    return s.every((v) => v >= -1e-9) || s.every((v) => v <= 1e-9);
  });
}

/** A garage column standing wholly on a curb island between two rows is allowed. */
function columnOnIsland(a: DesignElement, b: DesignElement): boolean {
  const [pillar, island] = a.kind === 'pillar' ? [a, b] : [b, a];
  return (
    pillar.kind === 'pillar' &&
    island.kind === 'curb_island' &&
    within(outline(pillar), outline(island))
  );
}

describe('site type templates', () => {
  describe.each(DESIGN_SITE_TYPES)('%s', (type) => {
    // A home holds two spaces: one two-EVSE wall box there, a second station elsewhere.
    const home = type === 'single_family_home';
    const stations = home ? [station('a', 2)] : [station('a', 2), station('b', 1)];
    const { floors, report } = designTemplate(type, COUNTS[type], stations);

    it('builds valid elements with unique ids and an empty report', () => {
      expect(report).toEqual([]);
      const ids = floors.flatMap((f) => f.elements.map((e) => e.id));
      expect(new Set(ids).size).toBe(ids.length);
      for (const f of floors) {
        for (const e of f.elements)
          expect(checkElementForWrite(e), e.id).toMatchObject({ ok: true });
      }
    });

    it('puts no two solid things on top of each other', () => {
      for (const f of floors) {
        const solid = f.elements.filter((e) => SOLID.has(e.kind));
        for (let i = 0; i < solid.length; i++) {
          for (let j = i + 1; j < solid.length; j++) {
            const a = solid[i];
            const b = solid[j];
            if (a == null || b == null || columnOnIsland(a, b)) continue;
            expect(convexOverlap(outline(a), outline(b)), `${a.id} and ${b.id}`).toBe(false);
          }
        }
      }
    });

    it('assigns every EVSE of the site to a space and places every station read-only', () => {
      const links = floors.flatMap((f) => f.evseSpaces);
      expect(links.map((l) => `${l.stationId}:${String(l.evseId)}`).sort()).toEqual(
        home ? ['a:1', 'a:2'] : ['a:1', 'a:2', 'b:1'],
      );
      const spaceIds = new Set(floors.flatMap((f) => f.elements.map((e) => e.id)));
      for (const l of links) expect(spaceIds.has(l.spaceId)).toBe(true);
      expect(new Set(links.map((l) => l.spaceId)).size).toBe(links.length);
      const placed = floors.flatMap((f) => f.equipment.filter((q) => q.kind === 'station'));
      expect(placed.map((q) => q.refId).sort()).toEqual(home ? ['a'] : ['a', 'b']);
      expect(placed.every((q) => q.readOnly)).toBe(true);
    });
  });

  it('builds one floor per level of a multi-storey car park on one column grid', () => {
    const { floors } = designTemplate('multi_storey', { spaces: 24, floors: 4 }, []);
    expect(floors.map((f) => f.level)).toEqual([0, 1, 2, 3]);
    expect(floors.at(-1)?.name).toBe('Roof');
    const columns = (i: number) =>
      (floors[i]?.elements ?? [])
        .filter((e): e is ElementOf<'pillar'> => e.kind === 'pillar')
        .map((e) => `${String(e.geometry.center.x)},${String(e.geometry.center.z)}`)
        .sort();
    expect(columns(0).length).toBeGreaterThan(0);
    expect(columns(1)).toEqual(columns(0));
    expect(columns(2)).toEqual(columns(0));
    // The open roof keeps the grid but no column stands on it; its spaces lie over the ones below.
    expect(columns(3)).toEqual([]);
    const spaces = (i: number) =>
      (floors[i]?.elements ?? [])
        .filter((e) => e.kind === 'parking_space')
        .map((e) => JSON.stringify(e.geometry));
    expect(spaces(3)).toEqual(spaces(0));
    // Ramps lead to the floor above, none from the roof.
    for (const f of floors.slice(0, -1)) {
      const ramps = f.elements.filter((e) => e.kind === 'ramp');
      expect(ramps).toHaveLength(2);
      for (const r of ramps) expect(r).toMatchObject({ toFloorId: `level-${String(f.level + 1)}` });
    }
    expect(floors.at(-1)?.elements.some((e) => e.kind === 'ramp')).toBe(false);
  });

  it('puts an underground garage one level below ground with its clear height at the entrance', () => {
    const { floors } = designTemplate('underground_garage', { spaces: 12 }, []);
    expect(floors.map((f) => [f.level, f.name])).toEqual([[-1, 'Level -1']]);
    expect(floors[0]?.elements).toContainEqual(
      expect.objectContaining({ kind: 'height_clearance_bar', clearanceM: 2.134 }),
    );
  });

  it('opens the outer wall of a garage where its ramps leave', () => {
    for (const type of ['underground_garage', 'multi_storey'] as const) {
      for (const f of designTemplate(type, templateCounts(type, []), []).floors) {
        const wall = f.elements.find((e): e is ElementOf<'wall'> => e.kind === 'wall');
        const points = wall?.geometry.points ?? [];
        const edges = points.slice(1).map((b, i) => [points[i] ?? b, b] as const);
        const ramps = f.elements.filter((e): e is ElementOf<'ramp'> => e.kind === 'ramp');
        // Only the open roof, which no ramp leaves, is closed all round.
        expect(JSON.stringify(points[0]) === JSON.stringify(points.at(-1))).toBe(!ramps.length);
        for (const r of ramps) {
          const { center } = r.geometry;
          const across = edges.filter(
            ([a, b]) =>
              a.z === b.z &&
              a.z > center.z &&
              Math.min(a.x, b.x) < center.x &&
              Math.max(a.x, b.x) > center.x,
          );
          expect(across).toEqual([]);
        }
      }
    }
  });

  it('reports the EVSEs it cannot give a space', () => {
    // A station takes its spaces side by side or none: both EVSEs of a two-space wall box.
    const { report } = designTemplate('single_family_home', { spaces: 1 }, [station('a', 2)]);
    expect(report).toEqual([
      { code: 'evse_without_space', refId: 'a', detail: 'EVSE 1' },
      { code: 'evse_without_space', refId: 'a', detail: 'EVSE 2' },
    ]);
  });

  // The least numbers the website docs name ("Types Drawn in the Layout Only"), for a small site.
  it.each([
    ['multifamily', [12]],
    ['underground_garage', [24]],
    ['multi_storey', [20, 20, 20]],
    ['large_public', [60]],
    ['campus', [60]],
  ] as const)('draws at least the documented spaces: %s', (type, least) => {
    const stations = [station('a', 1), station('b', 1)];
    const { floors } = designTemplate(type, templateCounts(type, stations), stations);
    const spaces = floors.map((f) => f.elements.filter((e) => e.kind === 'parking_space').length);
    expect(spaces).toHaveLength(least.length);
    least.forEach((n, i) => {
      expect(spaces[i]).toBeGreaterThanOrEqual(n);
    });
  });

  it('marks the way in and out of a garage with its signs and the clearance bar', () => {
    for (const type of ['underground_garage', 'multi_storey'] as const) {
      const [entry] = designTemplate(type, templateCounts(type, []), []).floors;
      const faces = entry?.elements.flatMap((e) => (e.kind === 'road_sign' ? [e.face] : []));
      expect(faces).toEqual(['entrance', 'exit']);
      expect(entry?.elements.filter((e) => e.kind === 'height_clearance_bar')).toHaveLength(1);
    }
  });
});
