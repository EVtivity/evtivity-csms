// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A redraw (other counts, another site type, Regenerate) keeps what a person
// drew, moved or changed wherever it still fits, and names what cannot stay.

import { describe, expect, it, vi } from 'vitest';
import type {
  DesignElement,
  DesignFloor,
  DesignSettings,
  DesignerSiteType,
} from '@evtivity/lib/site-layout-design';
import { layoutForType } from '@evtivity/lib/site-layout-generate';
import type { DesignerSite } from '../designer-site';
import { keepDrawn, losesAnything } from '../keep-drawn';
import { SITES } from './helpers/designer-sites';

vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

const lot = (): DesignerSite => {
  const site = SITES['parking lot'];
  if (site == null) throw new Error('no parking lot');
  return site;
};
const drawn = (settings?: DesignSettings, type: DesignerSiteType = lot().ownType): DesignFloor[] =>
  layoutForType(lot(), type, settings).floors;
const first = (floors: DesignFloor[]): DesignFloor => {
  const [f] = floors;
  if (f == null) throw new Error('no floor');
  return f;
};
const maxZ = (f: DesignFloor): number =>
  Math.max(...f.elements.flatMap((e) => (e.geometry.type === 'rect' ? [e.geometry.center.z] : [])));

const box = (id: string, kind: 'building' | 'planting_area', x: number, z: number, more = {}) =>
  ({
    id,
    kind,
    v: 1,
    geometry: {
      type: 'polygon',
      points: [
        { x, z },
        { x: x + 6, z },
        { x: x + 6, z: z + 5 },
        { x, z: z + 5 },
      ],
    },
    ...more,
  }) as DesignElement;
const mine = (): DesignElement[] => [
  box('b1', 'building', -60, 0, { heightM: 4, style: 'office' }),
  {
    id: 't1',
    kind: 'tree',
    v: 1,
    geometry: { type: 'point', at: { x: -40, z: 3 }, angleDeg: 0 },
  },
  {
    id: 'l1',
    kind: 'lane',
    v: 1,
    oneWay: false,
    geometry: {
      type: 'polyline',
      widthM: 7,
      points: [
        { x: 5, z: -20 },
        { x: 5, z: 6 },
      ],
    },
  },
];

describe('keepDrawn', () => {
  it.each(Object.keys(SITES))('gives the new drawing itself when nothing was changed: %s', (n) => {
    const site = SITES[n] as DesignerSite;
    const was = layoutForType(site, site.ownType).floors;
    const next = layoutForType(site, site.ownType === 'depot' ? 'parking_lot' : 'depot').floors;
    // As the server gives it back: the fields in another order.
    const old = JSON.parse(
      JSON.stringify(was, (_, v: unknown) =>
        v != null && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).reverse())
          : v,
      ),
    ) as DesignFloor[];
    const kept = keepDrawn(old, was, next, { sameType: false });
    expect(losesAnything(kept.lost)).toBe(false);
    expect(kept.floors.map((f) => [f.elements, f.equipment, f.evseSpaces])).toEqual(
      next.map((f) => [f.elements, f.equipment, f.evseSpaces]),
    );
  });

  it('keeps drawn things over one row more and one row less', () => {
    const was = drawn();
    const rows = layoutForType(lot(), 'parking_lot').settings.rows;
    for (const n of [rows + 1, rows - 1]) {
      const old = was.map((f, i) => (i === 0 ? { ...f, elements: [...f.elements, ...mine()] } : f));
      const { floors, lost } = keepDrawn(old, was, drawn({ rows: n }), { sameType: true });
      expect(lost).toEqual({ removed: {}, putBack: {} });
      expect(first(floors).elements).toEqual(expect.arrayContaining(mine()));
    }
  });

  it('names what stands where the new row goes', () => {
    const was = drawn();
    const rows = layoutForType(lot(), 'parking_lot').settings.rows;
    const next = drawn({ rows: rows + 2 });
    const z = maxZ(first(next));
    expect(z).toBeGreaterThan(maxZ(first(was)));
    const old = was.map((f) => ({
      ...f,
      elements: [
        ...f.elements,
        ...mine(),
        box('inWay', 'building', 5, z - 2, { heightM: 4 }),
        box('green', 'planting_area', 14, z - 2),
      ],
    }));
    const { floors, lost } = keepDrawn(old, was, next, { sameType: true });
    expect(lost).toEqual({ removed: { building: 1, planting: 1 }, putBack: {} });
    const ids = first(floors).elements.map((e) => e.id);
    expect(ids).toEqual(expect.arrayContaining(['b1', 't1', 'l1']));
    expect(ids).not.toContain('inWay');
  });

  it('keeps a moved charger with its space, its style and its lock', () => {
    const was = drawn();
    const f = first(was);
    const q = f.equipment.find((x) => x.kind === 'station');
    const link = f.evseSpaces.find((l) => l.stationId === q?.refId);
    if (q == null || link == null) throw new Error('no charger');
    const far = { x: -80, z: 40 };
    const old: DesignFloor[] = was.map((x, i) =>
      i > 0
        ? x
        : {
            ...x,
            equipment: x.equipment.map((o) => (o === q ? { ...o, at: far, angleDeg: 90 } : o)),
            elements: x.elements.map((e) =>
              e.id === link.spaceId && e.geometry.type === 'rect'
                ? ({
                    ...e,
                    geometry: { ...e.geometry, center: { x: -76, z: 40 } },
                  } as DesignElement)
                : e,
            ),
            pinned: [`eq:${q.id}`],
          },
    );
    const rows = layoutForType(lot(), 'parking_lot').settings.rows;
    const { floors, lost } = keepDrawn(old, was, drawn({ rows: rows + 1 }), { sameType: true });
    expect(losesAnything(lost)).toBe(false);
    const out = first(floors);
    expect(out.equipment.filter((x) => x.id === q.id)).toEqual([{ ...q, at: far, angleDeg: 90 }]);
    const mineNow = out.evseSpaces.filter((l) => l.stationId === q.refId);
    expect(mineNow).toHaveLength(f.evseSpaces.filter((l) => l.stationId === q.refId).length);
    const space = out.elements.find((e) => e.id === mineNow[0]?.spaceId);
    expect(space?.geometry).toMatchObject({ center: { x: -76, z: 40 } });
    expect(out.pinned).toEqual([`eq:${q.id}`]);
    // Every link still names a space of the floor.
    const ids = new Set(out.elements.map((e) => e.id));
    expect(out.evseSpaces.every((l) => ids.has(l.spaceId))).toBe(true);
    expect(ids.size).toBe(out.elements.length);
  });

  it('puts a moved charger back when a building of the new type stands there', () => {
    const was = drawn();
    const next = drawn(undefined, 'office_retail');
    const building = first(next).elements.find((e) => e.kind === 'building');
    if (building?.geometry.type !== 'polygon') throw new Error('no building');
    const xs = building.geometry.points.map((p) => p.x);
    const zs = building.geometry.points.map((p) => p.z);
    const middle = {
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      z: (Math.min(...zs) + Math.max(...zs)) / 2,
    };
    const q = first(was).equipment.find((x) => x.kind === 'station');
    const old = was.map((f) => ({
      ...f,
      equipment: f.equipment.map((x) => (x.id === q?.id ? { ...x, at: middle } : x)),
    }));
    const { floors, lost } = keepDrawn(old, was, next, { sameType: false });
    expect(lost.putBack).toEqual({ charger: 1 });
    expect(floors.flatMap((f) => f.equipment.filter((x) => x.id === q?.id))).toHaveLength(1);
  });

  it('takes an entrance away that would lie alone in the grass, and names it', () => {
    const was = drawn();
    const end = maxZ(first(was));
    const entrance = {
      id: 'in',
      kind: 'lane',
      v: 1,
      oneWay: false,
      geometry: {
        type: 'polyline',
        widthM: 7,
        points: [
          { x: 5, z: end - 1 },
          { x: 5, z: end + 11 },
        ],
      },
    } as DesignElement;
    const old = was.map((f) => ({ ...f, elements: [...f.elements, entrance] }));
    const { floors, lost } = keepDrawn(old, was, drawn(undefined, 'office_retail'), {
      sameType: false,
    });
    expect(lost.removed).toEqual({ lane: 1 });
    expect(floors.flatMap((f) => f.elements.map((e) => e.id))).not.toContain('in');
  });

  it('keeps moved power equipment not shown on a site type that does not draw it', () => {
    const was = drawn();
    const old = was.map((f) => ({
      ...f,
      equipment: f.equipment.map((q) =>
        q.kind === 'transformer' ? { ...q, at: { x: -60, z: -60 } } : q,
      ),
    }));
    const { floors } = keepDrawn(old, was, drawn(undefined, 'office_retail'), { sameType: false });
    const moved = floors.flatMap((f) => f.equipment).filter((q) => q.kind === 'transformer');
    expect(moved.map((q) => [q.at, q.hidden])).toEqual([[{ x: -60, z: -60 }, true]]);
  });

  it('puts a moved charger back that would stand off the smaller lot', () => {
    const was = drawn();
    const f = first(was);
    const q = f.equipment.find((x) => x.kind === 'station');
    const far = { x: 5, z: maxZ(f) };
    const old = was.map((x) => ({
      ...x,
      equipment: x.equipment.map((o) => (o === q ? { ...o, at: far } : o)),
    }));
    const { lost } = keepDrawn(old, was, drawn({ rows: 1, spotsPerRow: 40 }), { sameType: true });
    expect(lost.putBack).toMatchObject({ charger: 1 });
  });

  it('puts a charger back whose post stands beside the paving when its spaces leave the lot', () => {
    const was = drawn();
    const f = first(was);
    const q = f.equipment.find((x) => x.kind === 'station');
    const spaces = new Set(
      f.evseSpaces.flatMap((l) => (l.stationId === q?.refId ? [l.spaceId] : [])),
    );
    // Spaces at the far end of the edge row, the post just past the lot's edge.
    const edge = maxZ(f);
    const x = Math.max(
      ...f.elements.flatMap((e) => (e.geometry.type === 'rect' ? [e.geometry.center.x] : [])),
    );
    const move = (at: { x: number; z: number }, own: DesignElement[] = []) => [
      {
        ...f,
        equipment: f.equipment.map((o) => (o === q ? { ...o, at: { x, z: at.z + 6 } } : o)),
        elements: [
          ...f.elements.map((e) =>
            spaces.has(e.id) && e.geometry.type === 'rect'
              ? ({ ...e, geometry: { ...e.geometry, center: at } } as DesignElement)
              : e,
          ),
          ...own,
        ],
      },
      ...was.slice(1),
    ];
    const smaller = drawn({ spotsPerRow: 6, rows: 8 });
    const lost = keepDrawn(move({ x, z: edge }), was, smaller, { sameType: true }).lost;
    expect(lost.putBack).toEqual({ charger: 1 });
    // On ground the person drew it stays.
    const area = box('mine', 'planting_area', x - 3, edge - 3);
    const ground = [{ ...area, kind: 'paved_area' } as DesignElement];
    expect(
      losesAnything(keepDrawn(move({ x, z: edge }, ground), was, smaller, { sameType: true }).lost),
    ).toBe(false);
  });

  it('leaves a deleted element away on other counts and brings it back on Regenerate', () => {
    const was = drawn();
    const gone = first(was).elements.find(
      (e) => !first(was).evseSpaces.some((l) => l.spaceId === e.id),
    );
    const old = was.map((f) => ({ ...f, elements: f.elements.filter((e) => e !== gone) }));
    const has = (keepDeleted: boolean) =>
      keepDrawn(old, was, was, { sameType: true, keepDeleted }).floors.some((f) =>
        f.elements.some((e) => e.id === gone?.id),
      );
    expect(has(true)).toBe(false);
    expect(has(false)).toBe(true);
  });

  it('keeps a floor the person added', () => {
    const was = drawn();
    const roof: DesignFloor = {
      ...first(was),
      id: 'level-7',
      name: 'Roof',
      level: 7,
      equipment: [],
      evseSpaces: [],
      elements: mine(),
    };
    const { floors } = keepDrawn([...was, roof], was, drawn(undefined, 'depot'), {
      sameType: false,
    });
    expect(floors.find((f) => f.id === 'level-7')?.elements).toEqual(mine());
  });
});
