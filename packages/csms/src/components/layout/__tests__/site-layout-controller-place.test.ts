// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A Local Controller on a site without power equipment stands on ground
// nobody drives, parks or walks on, on every site type.

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { NO_POWER_EQUIPMENT } from '@evtivity/lib/site-layout';
import { siteRegion } from '@evtivity/lib/site-region';
import { layoutForType, ownTypeOf } from '@evtivity/lib/site-layout-generate';
import type { DesignFloor } from '@evtivity/lib/site-layout-design';
import { DESIGNER_SITE_TYPES } from '@evtivity/lib/site-layout-design';
import type { FixtureSite } from '../designer/__tests__/helpers/fixture-site';
import harbor from '../designer/__tests__/fixtures/harbor-point.json';
import { areasOf, inside, square } from '../designer/footprints';
import { homeFloorOf } from '../designer/floor-contents';
import { SCENE_COLORS } from '../site-layout-colors';
import { installControllers } from '../site-layout-scene-controllers';
import type { ControllerStyleId } from '../site-layout-charger-styles';

vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

const fixture = harbor as unknown as FixtureSite;
const site = {
  stations: fixture.layout,
  stored: null,
  equipment: NO_POWER_EQUIPMENT,
  hierarchy: null,
  region: siteRegion(fixture.site),
  california: false,
  logoUrl: null,
  ownType: ownTypeOf(null),
};

/** Where two controllers of a style stand on a floor without power equipment. */
function controllersOn(floor: DesignFloor, style: ControllerStyleId): THREE.Vector3[] {
  const stations = floor.equipment.filter((q) => q.kind === 'station');
  const material = new THREE.MeshBasicMaterial();
  const poseOf = (s: { id: string }) => {
    const q = stations.find((x) => x.refId === s.id);
    if (q == null) throw new Error('no station');
    return { point: q.at, turn: (-q.angleDeg * Math.PI) / 180 };
  };
  const scn = {
    layout: {
      panels: [],
      transformers: [],
      batteries: [],
      stations: stations.map((q) => ({ id: q.refId, kind: 'dc' })),
      controllers: [
        { id: 'lcl_1', style },
        { id: 'lcl_2', style },
      ],
      designed: { elements: floor.elements },
    },
    M: () => material,
    track: (x: unknown) => x,
    modelKit: () => null,
    modelOf: () => new THREE.Group(),
    objects: new Map(
      stations.map((q) => {
        const group = new THREE.Group();
        const pose = poseOf({ id: q.refId });
        group.position.set(pose.point.x, 0, pose.point.z);
        group.rotation.y = pose.turn;
        return [q.refId, { group }] as const;
      }),
    ),
    poseOf,
    site: new THREE.Group(),
  } as unknown as Parameters<typeof installControllers>[0];
  installControllers(scn);
  scn.buildControllers(SCENE_COLORS.light);
  // The cabinet or post itself, which stands out from the group beside other equipment.
  scn.site.updateMatrixWorld(true);
  return scn.site.children.map((g) => {
    let model: THREE.Object3D = g;
    while (model.children[0] != null) model = model.children[0];
    return model.getWorldPosition(new THREE.Vector3());
  });
}

describe('a Local Controller without power equipment to stand beside', () => {
  it.each(DESIGNER_SITE_TYPES)('keeps off every space, lane and walkway: %s', (type) => {
    const floor = homeFloorOf(layoutForType(site, type).floors);
    if (floor == null) throw new Error('no floor');
    for (const style of ['outdoor_cabinet', 'post_enclosure'] as const) {
      const places = controllersOn(floor, style);
      expect(places).toHaveLength(2);
      for (const p of places) {
        const ground = square({ x: p.x, z: p.z }, 0.38);
        const on = floor.elements
          .filter((e) => areasOf(e).some((a) => ground.some((q) => inside(q, a))))
          .map((e) => e.kind);
        const allowed = on.includes('curb_island')
          ? ['curb_island', 'paved_area', 'depot_yard', 'planting_area']
          : ['planting_area'];
        expect(
          on.filter((kind) => !allowed.includes(kind)),
          `${type} ${style}`,
        ).toEqual([]);
      }
      const [a, b] = places;
      if (a == null || b == null) throw new Error('no place');
      expect(a.distanceTo(b)).toBeGreaterThan(0.8);
      const near = Math.min(
        ...floor.equipment
          .filter((q) => q.kind === 'station')
          .map((q) => Math.hypot(q.at.x - a.x, q.at.z - a.z)),
      );
      // Beside its charger, never on it and never far off.
      expect(near).toBeGreaterThan(1.2);
      expect(near).toBeLessThan(10);
    }
  });
});

describe('a Local Controller beside a panelboard on a wall', () => {
  /** Where the enclosure hangs along the wall; the panelboard is at 0, the wall boxes at `boxes`. */
  function enclosureAt(boxes: number[], wall = true): number {
    const scn = {
      layout: {
        panels: [{ model: 'wall', x: 0, z: 0, turn: 0 }],
        transformers: [],
        batteries: [],
        stations: boxes.map((x) => ({ id: String(x), kind: 'ac', wall })),
        controllers: [{ id: 'lcl_1', style: 'wall_enclosure' }],
      },
      M: () => new THREE.MeshBasicMaterial(),
      track: (x: unknown) => x,
      modelKit: () => null,
      modelOf: () => new THREE.Group(),
      objects: new Map(),
      // The spot of a wall box lies in front of the wall.
      poseOf: (s: { id: string }) => ({ point: { x: Number(s.id), z: 2.4 }, turn: 0 }),
      site: new THREE.Group(),
    } as unknown as Parameters<typeof installControllers>[0];
    installControllers(scn);
    scn.buildControllers(SCENE_COLORS.light);
    return scn.site.children[0]?.position.x ?? NaN;
  }

  it('hangs on the free side, where no cable of a wall box lies over it', () => {
    expect(enclosureAt([1.37, 4.1])).toBeCloseTo(-0.6);
    expect(enclosureAt([-1.37])).toBeCloseTo(0.6);
  });

  it('hangs right of the panelboard where the wall is free or both sides are taken', () => {
    expect(enclosureAt([])).toBeCloseTo(0.6);
    expect(enclosureAt([1.37], false)).toBeCloseTo(0.6);
    expect(enclosureAt([-1.37, 1.37])).toBeCloseTo(0.6);
  });
});
