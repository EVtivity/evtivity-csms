// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Look at Selection: one rule for every kind of item. The view looks at the
// middle of what the item draws, for a sign on a post its plate, and stands far
// enough off that the whole item shows between the panels.

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { CAMERA_FOV } from '../../site-layout-grid';
import { installCamera } from '../../site-layout-scene-camera';
import type { DesignElement } from '@evtivity/lib/site-layout-design';
import { SCENE_COLORS } from '../../site-layout-colors';
import { installKit } from '../../site-layout-scene-kit';
import { ENGLISH_SIGN_TEXTS } from '../../regions/us/site-layout-sign-faces';
import { buildElement, type BuilderScene } from '../builders';
import { designerSceneApi, drawnPoints } from '../scene-api';

const STAGE = { width: 1200, height: 700 };
const INSETS = { left: 300, top: 120, right: 130, bottom: 80 };
const AT = { x: 12, z: 8 };
/** What the editor frames round a small item. */
const ITEM_VIEW_M = 8;

/** A scene with one item of `kind`, a box of `size` standing on the ground, seen from `distance`. */
function scene(
  kind: string,
  size: readonly [number, number, number],
  distance = 60,
  model?: THREE.Object3D,
) {
  const site = new THREE.Group();
  const item = new THREE.Group();
  item.userData['designElementId'] = 'a';
  const body = new THREE.Mesh(new THREE.BoxGeometry(...size));
  body.position.set(AT.x, size[1] / 2, AT.z);
  item.add(model ?? body);
  site.add(item);
  site.updateMatrixWorld(true);
  const camera = new THREE.PerspectiveCamera(CAMERA_FOV, STAGE.width / STAGE.height, 0.5, 2000);
  camera.position.set(0, distance * 0.6, distance * 0.8);
  const box = { minX: -100, maxX: 100, minZ: -100, maxZ: 100 };
  const scn = {
    container: { clientWidth: STAGE.width, clientHeight: STAGE.height },
    viewSize: STAGE,
    camera,
    planCamera: new THREE.OrthographicCamera(),
    controls: { target: new THREE.Vector3(), update: () => true, mouseButtons: {}, touches: {} },
    fog: new THREE.Fog(0xffffff),
    layout: {
      stations: [],
      lot: { siteType: 'parking_lot', facing: 0 },
      designed: { elements: [{ id: 'a', kind }] },
    },
    siteBox: box,
    lotBox: box,
    frameBox: box,
    pan: box,
    objects: new Map(),
    options: { reducedMotion: true },
    sun: { castShadow: true },
    renderer: { setSize: vi.fn() },
    site,
  } as unknown as Parameters<typeof installCamera>[0];
  installCamera(scn);
  scn.setFreeArea(INSETS);
  const api = designerSceneApi({
    site,
    viewCamera: scn.viewCamera,
    focusAt: scn.focusAt,
    controls: scn.controls,
    canvas: null,
    container: null,
    viewSize: () => STAGE,
    builder: scn,
  } as unknown as Parameters<typeof designerSceneApi>[0]);
  const look = (sizeM: number) => {
    api.focusOn({ ids: ['el:a'], at: AT, sizeM: Math.max(sizeM, ITEM_VIEW_M) });
    camera.lookAt(scn.controls.target);
    camera.updateMatrixWorld();
  };
  return { api, scn, look, distance: () => camera.position.distanceTo(scn.controls.target) };
}

describe('focusOn', () => {
  it.each(['road_sign', 'ev_sign'])('looks at the plate of a sign on its post: %s', (kind) => {
    const { scn, look } = scene(kind, [0.6, 3, 0.1]);
    look(0.6);
    expect(scn.controls.target.x).toBeCloseTo(AT.x);
    expect(scn.controls.target.z).toBeCloseTo(AT.z);
    // The plate is the top 0.9 m of the 3 m.
    expect(scn.controls.target.y).toBeCloseTo(2.55);
  });

  it('looks at the middle of any other item, and at the ground for a low one', () => {
    const tree = scene('tree', [2, 5, 2]);
    tree.look(2);
    expect(tree.scn.controls.target.y).toBeCloseTo(2.5);
    const low = scene('planting_bed', [3, 0.1, 2]);
    low.look(3);
    expect(low.scn.controls.target.y).toBeCloseTo(0.05);
    // A small item keeps the view of what stands beside it.
    expect(low.distance()).toBeCloseTo(
      ITEM_VIEW_M / 0.6 / (2 * Math.tan((CAMERA_FOV * Math.PI) / 360)),
    );
  });

  it.each([
    [[40, 12, 25], 60],
    [[40, 12, 25], 6],
    [[30, 30, 15], 6],
  ] as const)('shows a building of %j m whole, also from %d m off', (size, from) => {
    const { api, look } = scene('building', size, from);
    look(Math.max(size[0], size[2]));
    const box = api.screenBoxOf(['el:a']);
    expect(box?.minX).toBeGreaterThanOrEqual(INSETS.left);
    expect(box?.maxX).toBeLessThanOrEqual(STAGE.width - INSETS.right);
    expect(box?.minY).toBeGreaterThanOrEqual(INSETS.top);
    expect(box?.maxY).toBeLessThanOrEqual(STAGE.height - INSETS.bottom);
  });

  it('fills a good part of the free height with a tree, whichever way it is turned', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      (() =>
        new Proxy({}, { get: () => () => ({ addColorStop: () => undefined, width: 1 }) })) as never,
    );
    const kit = {
      theme: { dark: false, signs: ENGLISH_SIGN_TEXTS },
      layout: { region: 'us', roadSigns: 'us' },
      renderer: { capabilities: { getMaxAnisotropy: () => 1 } },
    } as unknown as BuilderScene & Parameters<typeof installKit>[0];
    installKit(kit);
    for (const angleDeg of [0, 45, 130]) {
      const element = {
        id: 'a',
        kind: 'tree',
        geometry: { type: 'point', at: AT, angleDeg },
      } as unknown as DesignElement;
      const model = buildElement(kit, element, SCENE_COLORS.light);
      if (model == null) throw new Error('drew nothing');
      const { scn, look } = scene('tree', [1, 1, 1], 60, model);
      look(1);
      const px = drawnPoints(model).map((p) => {
        const v = p.project(scn.viewCamera());
        return { x: (v.x * 0.5 + 0.5) * STAGE.width, y: (-v.y * 0.5 + 0.5) * STAGE.height };
      });
      const top = Math.min(...px.map((p) => p.y));
      const bottom = Math.max(...px.map((p) => p.y));
      expect(top).toBeGreaterThanOrEqual(INSETS.top);
      expect(bottom).toBeLessThanOrEqual(STAGE.height - INSETS.bottom);
      expect(Math.min(...px.map((p) => p.x))).toBeGreaterThanOrEqual(INSETS.left);
      expect(Math.max(...px.map((p) => p.x))).toBeLessThanOrEqual(STAGE.width - INSETS.right);
      expect((bottom - top) / (STAGE.height - INSETS.top - INSETS.bottom)).toBeGreaterThan(0.7);
    }
    vi.restoreAllMocks();
  });

  it('counts each copy of a part drawn many times', () => {
    const posts = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 2, 1),
      new THREE.MeshBasicMaterial(),
      2,
    );
    posts.setMatrixAt(0, new THREE.Matrix4());
    posts.setMatrixAt(1, new THREE.Matrix4().makeTranslation(20, 0, 0));
    posts.position.set(0, 1, 0);
    const box = new THREE.Box3().setFromPoints(drawnPoints(posts));
    expect(box.min.toArray()).toEqual([-0.5, 0, -0.5]);
    expect(box.max.toArray()).toEqual([20.5, 2, 0.5]);
  });

  it('never backs off from a small item the view already shows whole', () => {
    const { look, distance } = scene('bench', [1.8, 0.9, 0.6], 6);
    look(1.8);
    expect(distance()).toBeCloseTo(6);
  });
});
