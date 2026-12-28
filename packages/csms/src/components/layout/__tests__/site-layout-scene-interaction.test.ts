// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Picking, hovering, dragging and focusing in the 3D site scene, through the
// real three.js raycasting (no WebGL): a top-down camera over a 100 m square,
// so canvas pixel (px, py) of a 1000 px canvas is lot point (x, z).

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { US_LOT_DIMENSIONS } from '../site-layout-grid';
import { distanceToSegment, installInteraction } from '../site-layout-scene-interaction';
import type { SceneLayout } from '../site-layout-scene-types';

type Ctx = Parameters<typeof installInteraction>[0];
type Lot = SceneLayout['lot'];

function px(x: number, z: number): { clientX: number; clientY: number } {
  return { clientX: (x / 50 + 1) * 500, clientY: (z / 50 + 1) * 500 };
}

function box(userData: Record<string, unknown>, size = 2): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshBasicMaterial());
  m.position.y = size / 2;
  Object.assign(m.userData, userData);
  return m;
}

const gridLot: Lot = {
  siteType: 'parking_lot',
  dims: US_LOT_DIMENSIONS,
  rowLengths: [4],
  cols: 4,
  rows: 1,
  spotW: 2.6,
  spotD: 5.5,
  lane: 7,
  pitch: 12.5,
  width: 10.4,
  depth: 5.5,
  facing: 0,
  mounting: 'wall',
  depot: null,
};

interface StationSpec {
  id: string;
  at: { x: number; z: number };
  free?: boolean;
  top?: number;
}

function station(spec: StationSpec) {
  const group = new THREE.Group();
  group.userData['stationId'] = spec.id;
  group.add(box({ stationId: spec.id }));
  const ring = new THREE.Mesh(new THREE.RingGeometry(1, 1.2), new THREE.MeshBasicMaterial());
  ring.userData['ring'] = true;
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 3;
  group.add(ring);
  group.position.set(spec.at.x, 0, spec.at.z);
  const st = {
    id: spec.id,
    free:
      spec.free === true ? { x: spec.at.x, z: spec.at.z, rotationDeg: 0, spotType: 'car' } : null,
  };
  return { group, ring, top: spec.top ?? 2, station: st };
}

interface SceneOptions {
  lot?: Lot;
  stations?: StationSpec[];
  doubleClickFocus?: boolean;
}

function scene(opts: SceneOptions = {}) {
  const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 500);
  camera.position.set(0, 100, 0);
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const site = new THREE.Group();
  const objects = new Map<string, ReturnType<typeof station>>();
  for (const s of opts.stations ?? []) {
    const obj = station(s);
    site.add(obj.group);
    objects.set(s.id, obj);
  }
  const transformer = new THREE.Group();
  transformer.add(box({ transformerId: 'tfm_a' }));
  transformer.position.set(20, 0, 20);
  site.add(transformer);
  const battery = new THREE.Group();
  battery.add(box({ batteryId: 'ena_bat' }));
  battery.position.set(-20, 0, 20);
  site.add(battery);
  const canopy = new THREE.Group();
  canopy.add(box({ solarId: 'ena_sol' }));
  canopy.position.set(-20, 0, -20);
  site.add(canopy);
  // A grid canopy over two solar rows (not a free canopy).
  const rowCanopy = new THREE.Group();
  rowCanopy.userData['solarRowIds'] = ['ena_r1', 'ena_r2'];
  const roof = box({ solarRowIds: ['ena_r1', 'ena_r2'] }, 1);
  roof.scale.set(6, 1, 20);
  rowCanopy.add(roof);
  rowCanopy.position.set(35, 0, -10);
  site.add(rowCanopy);
  // A panelboard (not at a transformer).
  const panel = new THREE.Group();
  panel.userData['panelId'] = 'pnl_1';
  panel.add(box({ panelId: 'pnl_1' }, 1));
  panel.position.set(0, 0, 40);
  site.add(panel);
  site.updateMatrixWorld(true);
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000 }) as DOMRect;
  let captured = false;
  Object.assign(canvas, {
    setPointerCapture: vi.fn(() => {
      captured = true;
    }),
    hasPointerCapture: () => captured,
    releasePointerCapture: vi.fn(() => {
      captured = false;
    }),
  });
  const virtualSign = new THREE.Sprite(new THREE.SpriteMaterial());
  virtualSign.userData['virtualSign'] = 'sta_sign';
  virtualSign.scale.set(4, 4, 1);
  virtualSign.position.set(-35, 5, 35);
  virtualSign.updateMatrixWorld(true);
  const callbacks = {
    onPick: vi.fn(),
    onHover: vi.fn(),
    onEquipmentHover: vi.fn(),
  };
  const lot = opts.lot ?? gridLot;
  const scn = {
    batteryObjects: new Map([['ena_bat', battery]]),
    built: {},
    callbacks,
    viewCamera: () => camera,
    energyLabels: new Map([
      ['ena_r1', new THREE.Vector3(35, 0, -18)],
      ['ena_r2', new THREE.Vector3(35, 0, -2)],
    ]),
    focusAt: vi.fn(),
    layout: {
      lot,
      stations: [],
      links: {
        segments: [
          {
            flowId: 'flow_a',
            points: [
              { x: -40, z: -40 },
              { x: -40, z: 0 },
            ],
          },
          { flowId: 'flow_unlabeled', points: [{ x: 45, z: 45 }, null, { x: 45, z: 30 }] },
        ],
      },
    },
    linkLabels: new Map([['flow_a', {}]]),
    objects,
    options: { reducedMotion: false, doubleClickFocus: opts.doubleClickFocus },
    renderer: { domElement: canvas },
    site,
    solarObjects: new Map([['ena_sol', canopy]]),
    transformerObjects: new Map([['tfm_a', transformer]]),
    virtualSprites: new Map([['sta_sign', virtualSign]]),
  } as unknown as Ctx;
  installInteraction(scn);
  const handlers = scn as unknown as Record<string, (e: unknown) => void>;
  const fire = (
    name: 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onDoubleClick',
    at: { clientX: number; clientY: number },
    extra: Partial<{
      pointerType: string;
      buttons: number;
      shiftKey: boolean;
      timeStamp: number;
      isPrimary: boolean;
    }> = {},
  ): void => {
    handlers[name]?.({
      ...at,
      pointerId: 1,
      pointerType: 'mouse',
      shiftKey: false,
      timeStamp: 0,
      isPrimary: true,
      ...extra,
    });
  };
  const leave = (pointerType = 'mouse'): void => {
    handlers['onPointerLeave']?.({ pointerType });
  };
  return { scn, fire, leave, callbacks, canvas, objects, transformer, battery, canopy };
}

describe('distanceToSegment', () => {
  it('measures to the nearest point of the segment, its ends included', () => {
    expect(distanceToSegment({ x: 1, z: 3 }, { x: 0, z: 0 }, { x: 4, z: 0 })).toBeCloseTo(3);
    expect(distanceToSegment({ x: -3, z: 4 }, { x: 0, z: 0 }, { x: 4, z: 0 })).toBeCloseTo(5);
    expect(distanceToSegment({ x: 7, z: 4 }, { x: 0, z: 0 }, { x: 4, z: 0 })).toBeCloseTo(5);
  });

  it('measures to the point of a zero-length segment', () => {
    expect(distanceToSegment({ x: 3, z: 4 }, { x: 0, z: 0 }, { x: 0, z: 0 })).toBeCloseTo(5);
  });
});

describe('hovering with a mouse', () => {
  it('reports the station under the pointer once per change and sets the cursor', () => {
    const { fire, callbacks, canvas } = scene({
      stations: [{ id: 'sta_a', at: { x: 0, z: 0 } }],
    });
    fire('onPointerMove', px(0, 0));
    fire('onPointerMove', px(0.2, 0.2));
    expect(callbacks.onHover).toHaveBeenCalledTimes(1);
    expect(callbacks.onHover).toHaveBeenLastCalledWith('sta_a');
    expect(canvas.style.cursor).toBe('pointer');
    // A station hides any equipment label: onEquipmentHover keeps its first null.
    expect(callbacks.onEquipmentHover).not.toHaveBeenCalled();
    fire('onPointerMove', px(10, 10));
    expect(callbacks.onHover).toHaveBeenLastCalledWith(null);
    expect(canvas.style.cursor).toBe('default');
  });

  it('ignores touch moves without a drag', () => {
    const { fire, callbacks } = scene({ stations: [{ id: 'sta_a', at: { x: 0, z: 0 } }] });
    fire('onPointerMove', px(0, 0), { pointerType: 'touch' });
    expect(callbacks.onHover).not.toHaveBeenCalled();
  });

  it('hovers nothing while a button is held to turn the view', () => {
    const { fire, callbacks } = scene({ stations: [{ id: 'sta_a', at: { x: 0, z: 0 } }] });
    fire('onPointerMove', px(0, 0), { buttons: 1 });
    expect(callbacks.onHover).not.toHaveBeenCalled();
    fire('onPointerMove', px(0, 0), { buttons: 0 });
    expect(callbacks.onHover).toHaveBeenLastCalledWith('sta_a');
  });

  it('names the equipment under the pointer by its label key', () => {
    const { fire, callbacks } = scene();
    fire('onPointerMove', px(20, 20));
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith('transformer:tfm_a');
    fire('onPointerMove', px(-20, 20));
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith('energy:ena_bat');
    fire('onPointerMove', px(-20, -20));
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith('energy:ena_sol');
    fire('onPointerMove', px(0, 40));
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith('panel:pnl_1');
  });

  it('names the solar row of a row canopy nearest the pointer', () => {
    const { fire, callbacks } = scene();
    fire('onPointerMove', px(35, -17));
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith('energy:ena_r1');
    fire('onPointerMove', px(35, -3));
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith('energy:ena_r2');
  });

  it('names a labeled cable run within 0.45 m of the ground point, never an unlabeled one', () => {
    const { fire, callbacks } = scene();
    fire('onPointerMove', px(-39.7, -20));
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith('flow_a');
    fire('onPointerMove', px(-39, -20));
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith(null);
    fire('onPointerMove', px(45, 38));
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith(null);
  });

  it('shows a virtual status sign instead of the station tooltip', () => {
    const { fire, callbacks } = scene();
    fire('onPointerMove', px(-35, 35));
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith('virtual:sta_sign');
    expect(callbacks.onHover).not.toHaveBeenCalled();
  });

  it('clears both labels when the pointer leaves the canvas', () => {
    const { fire, leave, callbacks } = scene({
      stations: [{ id: 'sta_a', at: { x: 0, z: 0 } }],
    });
    fire('onPointerMove', px(0, 0));
    fire('onPointerMove', px(20, 20));
    leave();
    expect(callbacks.onHover).toHaveBeenLastCalledWith(null);
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith(null);
  });
});

describe('clicking and tapping', () => {
  it('picks the station under a click and none on empty ground', () => {
    const { fire, callbacks } = scene({
      stations: [{ id: 'sta_a', at: { x: 0, z: 0 } }],
    });
    fire('onPointerDown', px(0, 0));
    fire('onPointerUp', px(0, 0));
    expect(callbacks.onPick).toHaveBeenLastCalledWith('sta_a');
    fire('onPointerDown', px(10, 10));
    fire('onPointerUp', px(10, 10));
    expect(callbacks.onPick).toHaveBeenLastCalledWith(null);
  });

  it('picks nothing after the pointer moved more than 5 px between down and up', () => {
    const { fire, callbacks } = scene({
      stations: [{ id: 'sta_a', at: { x: 0, z: 0 } }],
    });
    fire('onPointerDown', px(0, 0));
    fire('onPointerUp', px(1, 0));
    expect(callbacks.onPick).not.toHaveBeenCalled();
  });

  it('picks and names nothing with two fingers, also one that holds still on a station', () => {
    const { fire, callbacks } = scene({ stations: [{ id: 'sta_a', at: { x: 0, z: 0 } }] });
    const touch = { pointerType: 'touch' };
    fire('onPointerDown', px(20, 20), touch);
    fire('onPointerDown', px(0, 0), { ...touch, isPrimary: false });
    fire('onPointerUp', px(0, 0), { ...touch, isPrimary: false });
    fire('onPointerUp', px(20, 20), touch);
    expect(callbacks.onPick).not.toHaveBeenCalled();
    expect(callbacks.onEquipmentHover).not.toHaveBeenCalled();
    // The next finger alone picks again.
    fire('onPointerDown', px(0, 0), { ...touch, timeStamp: 1000 });
    fire('onPointerUp', px(0, 0), { ...touch, timeStamp: 1000 });
    expect(callbacks.onPick).toHaveBeenLastCalledWith('sta_a');
  });

  it('shows the equipment label on a touch tap and hides it on a tap elsewhere', () => {
    const { fire, leave, callbacks } = scene();
    fire('onPointerDown', px(20, 20), { pointerType: 'touch' });
    fire('onPointerUp', px(20, 20), { pointerType: 'touch' });
    // The browser says that a finger leaves with every lift: the label stays.
    leave('touch');
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith('transformer:tfm_a');
    fire('onPointerDown', px(-35, 35), { pointerType: 'touch', timeStamp: 1000 });
    fire('onPointerUp', px(-35, 35), { pointerType: 'touch', timeStamp: 1000 });
    expect(callbacks.onEquipmentHover).toHaveBeenLastCalledWith('virtual:sta_sign');
  });
});

describe('pointUnder', () => {
  it('returns the model point under the pointer, else the ground point', () => {
    const { scn } = scene({ stations: [{ id: 'sta_a', at: { x: 0, z: 0 } }] });
    const onModel = scn.pointUnder(px(0, 0));
    expect(onModel?.y).toBeCloseTo(2);
    const onPanel = scn.pointUnder(px(0, 40));
    expect(onPanel?.y).toBeCloseTo(1);
    const onGround = scn.pointUnder(px(10, -10));
    expect(onGround?.x).toBeCloseTo(10);
    expect(onGround?.y).toBeCloseTo(0);
    expect(onGround?.z).toBeCloseTo(-10);
  });
});

describe('double click focus', () => {
  it('focuses a station at half its height', () => {
    const { fire, scn } = scene({
      stations: [{ id: 'sta_a', at: { x: 5, z: 5 }, top: 3 }],
    });
    fire('onDoubleClick', px(5, 5));
    const [point, height] = (scn.focusAt as ReturnType<typeof vi.fn>).mock.calls[0] as [
      THREE.Vector3,
      number,
    ];
    expect(point.x).toBeCloseTo(5);
    expect(point.y).toBeCloseTo(1.5);
    expect(point.z).toBeCloseTo(5);
    expect(height).toBe(3);
  });

  it('keeps a low station focus at least 0.5 m up and 1.2 m high', () => {
    const { fire, scn } = scene({
      stations: [{ id: 'sta_a', at: { x: 5, z: 5 }, top: 0.4 }],
    });
    fire('onDoubleClick', px(5, 5));
    const [point, height] = (scn.focusAt as ReturnType<typeof vi.fn>).mock.calls[0] as [
      THREE.Vector3,
      number,
    ];
    expect(point.y).toBeCloseTo(0.5);
    expect(height).toBe(1.2);
  });

  it('focuses equipment at the center of its box', () => {
    const { fire, scn } = scene();
    fire('onDoubleClick', px(20, 20));
    const [point, height] = (scn.focusAt as ReturnType<typeof vi.fn>).mock.calls[0] as [
      THREE.Vector3,
      number,
    ];
    expect(point.x).toBeCloseTo(20);
    expect(point.y).toBeCloseTo(1);
    expect(height).toBeCloseTo(2);
  });

  it('focuses a panel at its group, at least 1 m high', () => {
    const { fire, scn } = scene();
    fire('onDoubleClick', px(0, 40));
    const [point, height] = (scn.focusAt as ReturnType<typeof vi.fn>).mock.calls[0] as [
      THREE.Vector3,
      number,
    ];
    expect(point.z).toBeCloseTo(40);
    expect(height).toBe(1);
  });

  it('focuses nothing on empty ground', () => {
    const { fire, scn } = scene({ stations: [{ id: 'sta_a', at: { x: 0, z: 0 } }] });
    fire('onDoubleClick', px(10, -10));
    expect(scn.focusAt).not.toHaveBeenCalled();
  });

  it('focuses on a touch double tap and ignores the browser dblclick after a touch', () => {
    const { fire, scn } = scene();
    fire('onPointerDown', px(20, 20), { pointerType: 'touch', timeStamp: 100 });
    fire('onPointerUp', px(20, 20), { pointerType: 'touch', timeStamp: 100 });
    fire('onDoubleClick', px(20, 20));
    expect(scn.focusAt).not.toHaveBeenCalled();
    fire('onPointerDown', px(20, 20), { pointerType: 'touch', timeStamp: 250 });
    fire('onPointerUp', px(20, 20), { pointerType: 'touch', timeStamp: 250 });
    expect(scn.focusAt).toHaveBeenCalledTimes(1);
    // A third tap starts a new pair.
    fire('onPointerDown', px(20, 20), { pointerType: 'touch', timeStamp: 400 });
    fire('onPointerUp', px(20, 20), { pointerType: 'touch', timeStamp: 400 });
    expect(scn.focusAt).toHaveBeenCalledTimes(1);
  });

  it('leaves the double click and double tap to the designer that has its own', () => {
    const { fire, scn } = scene({ doubleClickFocus: false });
    fire('onDoubleClick', px(20, 20));
    for (const timeStamp of [100, 250]) {
      fire('onPointerDown', px(20, 20), { pointerType: 'touch', timeStamp });
      fire('onPointerUp', px(20, 20), { pointerType: 'touch', timeStamp });
    }
    expect(scn.focusAt).not.toHaveBeenCalled();
  });

  it('ends a tap pair when the touch moved', () => {
    const { fire, scn } = scene();
    fire('onPointerDown', px(20, 20), { pointerType: 'touch', timeStamp: 100 });
    fire('onPointerUp', px(20, 20), { pointerType: 'touch', timeStamp: 100 });
    fire('onPointerDown', px(20, 20), { pointerType: 'touch', timeStamp: 200 });
    fire('onPointerUp', px(22, 20), { pointerType: 'touch', timeStamp: 200 });
    fire('onPointerDown', px(20, 20), { pointerType: 'touch', timeStamp: 300 });
    fire('onPointerUp', px(20, 20), { pointerType: 'touch', timeStamp: 300 });
    expect(scn.focusAt).not.toHaveBeenCalled();
  });
});
