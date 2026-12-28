// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Fit to View and a look at a station use the part of the stage no panel
// covers, in the 3D view and in the 2D plan view.

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { CAMERA_FOV } from '../site-layout-grid';
import { installCamera } from '../site-layout-scene-camera';

type Ctx = Parameters<typeof installCamera>[0];
const STAGE = { width: 1200, height: 700 };
const INSETS = { left: 300, top: 120, right: 130, bottom: 80 };
const SITE = { minX: -20, maxX: 40, minZ: -5, maxZ: 25 };

function scene(siteBox = SITE) {
  const station = new THREE.Group();
  station.position.set(30, 0, 20);
  const site = new THREE.Group();
  site.add(station);
  const scn = {
    container: { clientWidth: STAGE.width, clientHeight: STAGE.height },
    viewSize: STAGE,
    camera: new THREE.PerspectiveCamera(CAMERA_FOV, STAGE.width / STAGE.height, 0.5, 2000),
    planCamera: new THREE.OrthographicCamera(),
    controls: {
      target: new THREE.Vector3(),
      update: () => true,
      mouseButtons: {},
      touches: {},
    },
    fog: new THREE.Fog(0xffffff),
    layout: { stations: [], lot: { siteType: 'parking_lot', facing: 0 } },
    siteBox,
    lotBox: siteBox,
    frameBox: siteBox,
    pan: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
    objects: new Map([['a', { group: station }]]),
    options: { reducedMotion: true },
    sun: { castShadow: true },
    renderer: { setSize: vi.fn() },
    site,
  } as unknown as Ctx;
  installCamera(scn);
  scn.setFreeArea(INSETS);
  const screen = (x: number, z: number, y = 0) => {
    scn.camera.lookAt(scn.controls.target);
    scn.camera.updateMatrixWorld();
    if (scn.planView) scn.syncPlanCamera();
    const cam = scn.viewCamera();
    cam.updateMatrixWorld();
    const v = new THREE.Vector3(x, y, z).project(cam);
    return { x: (v.x / 2 + 0.5) * STAGE.width, y: (0.5 - v.y / 2) * STAGE.height };
  };
  return { scn, screen };
}

const middle = {
  x: (INSETS.left + STAGE.width - INSETS.right) / 2,
  y: (INSETS.top + STAGE.height - INSETS.bottom) / 2,
};

describe('framing in the free area', () => {
  it.each([
    ['3D', SITE],
    ['2D', SITE],
    ['2D', { minX: 0, maxX: 20, minZ: 0, maxZ: 60 }],
  ] as const)('fits every corner of the site between the panels: %s', (view, box) => {
    const { scn, screen } = scene(box);
    scn.setPlanView(view === '2D');
    scn.fit();
    for (const x of [box.minX, box.maxX]) {
      for (const z of [box.minZ, box.maxZ]) {
        const p = screen(x, z);
        expect(p.x).toBeGreaterThan(INSETS.left);
        expect(p.x).toBeLessThan(STAGE.width - INSETS.right);
        expect(p.y).toBeGreaterThan(INSETS.top);
        expect(p.y).toBeLessThan(STAGE.height - INSETS.bottom);
      }
    }
  });

  it('puts a searched station in the middle of it, near enough to tell it apart', () => {
    const { scn, screen } = scene();
    scn.fit();
    const far = scn.camera.position.distanceTo(scn.controls.target);
    scn.focusStation('a', 14);
    const p = screen(30, 20, 0.8);
    expect(p.x).toBeCloseTo(middle.x, 0);
    expect(p.y).toBeCloseTo(middle.y, 0);
    expect(scn.camera.position.distanceTo(scn.controls.target)).toBeLessThan(far / 1.5);
  });

  it('puts a Local Controller picked in the list in the middle of it', () => {
    const { scn, screen } = scene();
    const controller = new THREE.Group();
    controller.add(new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.4, 0.2)));
    controller.position.set(5, 1, 12);
    controller.userData['controllerId'] = 'lcl_1';
    scn.site.add(controller);
    scn.fit();
    scn.focusStation('lcl_1', 14);
    const p = screen(5, 12, 1);
    expect(p.x).toBeCloseTo(middle.x, 0);
    expect(p.y).toBeCloseTo(middle.y, 0);
  });
});
