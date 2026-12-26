// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A charger warns like every other item: on another charger, in a driving
// lane, a building or a space of others. The drawn layouts of every site type
// give no warning, so each one shown is about what a person moved.

import { describe, expect, it, vi } from 'vitest';
import {
  DESIGN_SITE_TYPES,
  type DesignElement,
  type DesignFloor,
  type DesignerSiteType,
} from '@evtivity/lib/site-layout-design';
import { layoutForType } from '@evtivity/lib/site-layout-generate';
import type { DesignerSite } from '../designer-site';
import { chargerPieces, itemsOf } from '../edit-ops';
import { CHARGER_SPACE_M, itemOutline, overlappingIds, type ChargerBoxes } from '../selection-ops';
import { SITES } from './helpers/designer-sites';

vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

const warned = (floor: DesignFloor, ids?: string[]): string[] => {
  const items = itemsOf(floor);
  const linked = new Map(
    chargerPieces(floor).flatMap((ids) => ids.map((id) => [id, new Set(ids)] as const)),
  );
  return [...overlappingIds(items, ids ?? Object.keys(items), linked)];
};
const site = SITES['parking lot'] as DesignerSite;
const TYPES: DesignerSiteType[] = [
  'parking_lot',
  'office_retail',
  'curbside',
  'depot',
  ...DESIGN_SITE_TYPES,
];

describe('warnings of a charger', () => {
  it.each(TYPES)('gives none on the drawn layout: %s', (type) => {
    for (const f of layoutForType(site, type).floors) {
      expect(warned(f).filter((id) => id.startsWith('eq:station'))).toEqual([]);
    }
  });

  it.each(Object.keys(SITES))('gives none on the site as it stands: %s', (n) => {
    const s = SITES[n] as DesignerSite;
    for (const f of layoutForType(s, s.ownType).floors) {
      expect(warned(f).filter((id) => id.startsWith('eq:station'))).toEqual([]);
    }
  });

  it.each(
    Object.keys(SITES).flatMap((n) =>
      TYPES.flatMap((type) =>
        (type === 'office_retail'
          ? [{ mounting: 'wall' as const }, { mounting: 'stall' as const }]
          : type === 'parking_lot'
            ? [{ chargerPlacement: 'islands' as const }, { chargerPlacement: 'lot_edge' as const }]
            : [{}]
        ).map((settings) => [n, type, settings] as const),
      ),
    ),
  )('gives none on any item of an untouched layout: %s as %s, %j', (n, type, settings) => {
    for (const f of layoutForType(SITES[n] as DesignerSite, type, settings).floors) {
      expect(warned(f)).toEqual([]);
    }
  });

  const floor = layoutForType(site, 'parking_lot').floors[0] as DesignFloor;
  const [a, b] = floor.equipment.filter((q) => q.kind === 'station');
  const charger = `eq:${a?.id ?? ''}`;
  const at = (x: number, z: number, more: DesignElement[] = []): DesignFloor => ({
    ...floor,
    equipment: floor.equipment.map((q) => (q === a ? { ...q, at: { x, z } } : q)),
    elements: [...floor.elements, ...more],
  });

  it('warns on another charger, in a lane and in a building', () => {
    expect(warned(at(b?.at.x ?? 0, b?.at.z ?? 0), [charger])).toEqual([charger]);
    const lane = {
      id: 'l',
      kind: 'lane',
      v: 1,
      oneWay: false,
      geometry: {
        type: 'polyline',
        widthM: 7,
        points: [
          { x: -90, z: -80 },
          { x: -60, z: -80 },
        ],
      },
    } as DesignElement;
    const building = {
      id: 'b',
      kind: 'building',
      v: 1,
      heightM: 4,
      geometry: {
        type: 'polygon',
        points: [
          { x: -90, z: -70 },
          { x: -60, z: -70 },
          { x: -60, z: -50 },
          { x: -90, z: -50 },
        ],
      },
    } as DesignElement;
    expect(warned(at(-75, -80), [charger])).toEqual([]);
    expect(warned(at(-75, -80, [lane]), [charger])).toEqual([charger]);
    expect(warned(at(-75, -60, [building]), [charger])).toEqual([charger]);
    // Drawn over a charger, the building warns too.
    expect(warned(at(-75, -60, [building]), ['el:b'])).toEqual(['el:b']);
  });

  const boxes = (kind: 'ac' | 'dc', offsetZ = 0): ChargerBoxes =>
    new Map(floor.equipment.map((q) => [q.refId, { sizeM: CHARGER_SPACE_M[kind], offsetZ }]));

  it('takes two pedestals 1 m apart as neighbors, and two dispensers not', () => {
    // On an island, clear of every space.
    const pair = [a, b].flatMap((q, i) => (q == null ? [] : [{ ...q, at: { x: i, z: 0 } }]));
    const items = itemsOf({ ...floor, elements: [], evseSpaces: [], equipment: pair });
    expect([...overlappingIds(items, [charger], undefined, boxes('ac'))]).toEqual([]);
    expect([...overlappingIds(items, [charger], undefined, boxes('dc'))]).toEqual([charger]);
  });

  it('looks at a wall box where it hangs, not at the point of its spot', () => {
    const [item] = Object.values(itemsOf(at(10, 20))).filter(
      (x) => x.type === 'equipment' && x.equipment.id === a?.id,
    );
    if (item == null) throw new Error('no charger');
    const angle = item.type === 'equipment' ? item.equipment.angleDeg : 0;
    const zs = itemOutline(item, boxes('ac', -3.6)).map((p) => p.z);
    const middle = (Math.min(...zs) + Math.max(...zs)) / 2;
    expect(middle).toBeCloseTo(20 - 3.6 * Math.cos((angle * Math.PI) / 180), 1);
  });

  it('warns for a charger on power equipment, and for equipment in a lane', () => {
    const transformer = {
      id: 'transformer:t',
      kind: 'transformer' as const,
      refId: 't',
      at: { x: -75, z: -80 },
      angleDeg: 0,
      readOnly: false,
      hidden: false,
    };
    const f = at(-75, -80);
    const withT = { ...f, equipment: [...f.equipment, transformer] };
    expect(warned(withT, [charger])).toEqual([charger]);
    const hidden = { ...f, equipment: [...f.equipment, { ...transformer, hidden: true }] };
    expect(warned(hidden, [charger])).toEqual([]);
    const lane = {
      id: 'l',
      kind: 'lane',
      v: 1,
      oneWay: false,
      geometry: {
        type: 'polyline',
        widthM: 7,
        points: [
          { x: -90, z: -80 },
          { x: -60, z: -80 },
        ],
      },
    } as DesignElement;
    const inLane = { ...floor, equipment: [transformer], elements: [lane] };
    expect(warned(inLane, ['eq:transformer:t'])).toEqual(['eq:transformer:t']);
  });
});
