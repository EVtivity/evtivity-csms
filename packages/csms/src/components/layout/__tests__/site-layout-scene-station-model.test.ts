// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One station's model in the 3D site scene: its card readers, props, virtual
// status sign, rotation handle and the vehicles of a dual-outlet bus charger
// and a two-port curb post, through the real station builder (no WebGL).

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { freeSpotRects } from '@evtivity/lib/site-layout';
import { STATUS_COLORS } from '@evtivity/lib/charger-status';
import { sceneCar } from '../site-layout-car';
import { SCENE_COLORS } from '../site-layout-colors';
import { SPLIT_SATELLITE } from '../regions/generic/site-layout-model-split-satellite';
import {
  CHARGER_LOGO_PANELS,
  US_LOT_DIMENSIONS,
  CURB_POST_BACK_M,
  readerMount,
  wallBoxOffset,
} from '../site-layout-grid';
import { READER_SCENE_SCALE } from '../regions/generic/site-layout-model-reader-parts';
import { US_PROFILE } from '../regions/us/profile';
import { DE_PROFILE } from '../regions/de/profile';
import { dcEichrechtAt } from '../regions/de/site-layout-model-eichrecht-display';
import { dcPriceDisplayAt, showsPriceDisplay } from '../regions/eu/site-layout-model-price-display';
import { installCables } from '../site-layout-scene-cables';
import { installChargerModel } from '../site-layout-scene-charger-model';
import { installStyledChargers } from '../site-layout-scene-styled-chargers';
import { installConnectors } from '../site-layout-scene-connectors';
import type { SceneCtx } from '../site-layout-scene-context';
import { installDressing } from '../site-layout-scene-dressing';
import { installEvsePlates } from '../site-layout-scene-evse-plates';
import { installFreeSpots } from '../site-layout-scene-free-spots';
import { installKit } from '../site-layout-scene-kit';
import { installLargeChargers } from '../site-layout-scene-large-chargers';
import { installMerge } from '../site-layout-scene-merge';
import { installRfidPads } from '../site-layout-scene-rfid';
import { installConnectorLabels } from '../site-layout-scene-connector-labels';
import { installBillingDisplays } from '../site-layout-scene-billing-displays';
import { installStationModel } from '../site-layout-scene-station-model';
import { installTemplates } from '../site-layout-scene-templates';
import { installUnitPlates } from '../site-layout-scene-unit-plates';
import { createPlanSymbols } from '../designer/plan-symbols';
import { BUS_DISPENSER } from '../regions/generic/site-layout-model-bus-dispenser';
import { VIRTUAL_SIGN_Y_M, type SceneLayout, type SceneStation } from '../site-layout-scene-types';
import { ENGLISH_SIGN_TEXTS } from '../regions/us/site-layout-sign-faces';

type Lot = SceneLayout['lot'];

function lotOf(overrides: Partial<Lot> = {}): Lot {
  return {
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
    ...overrides,
  };
}

const POSE = { point: { x: 3, z: 4 }, turn: Math.PI / 2 };

function sceneCtx(lot: Lot, region: SceneLayout['region'] = 'us'): SceneCtx {
  const color = STATUS_COLORS.charging;
  const scn = {} as SceneCtx;
  scn.theme = {
    dark: false,
    signs: ENGLISH_SIGN_TEXTS,
    virtualColors: { reserved: color, maintenance: color },
    plateColors: { ac: '#336699', dc: '#336699' },
    primary: color,
    destructive: color,
  };
  scn.layout = {
    lot,
    stations: [],
    transformers: [],
    batteries: [],
    solar: [],
    panels: [],
    links: { segments: [], labels: [] },
    region,
  };
  scn.logo = null;
  scn.chargeFlowTextures = [];
  scn.objects = new Map();
  scn.site = new THREE.Group();
  scn.poseOf = () => POSE;
  scn.lotPoint = (p, y = 0) => new THREE.Vector3(p.x, y, p.z);
  installKit(scn);
  installCables(scn);
  installConnectors(scn);
  installFreeSpots(scn);
  installTemplates(scn);
  installDressing(scn);
  installLargeChargers(scn);
  installRfidPads(scn);
  installConnectorLabels(scn);
  installBillingDisplays(scn);
  installEvsePlates(scn);
  installUnitPlates(scn);
  installStyledChargers(scn);
  installChargerModel(scn);
  installStationModel(scn);
  installMerge(scn);
  scn.addScreenMessage = () => undefined;
  scn.evSignTexture = () => new THREE.CanvasTexture(document.createElement('canvas'));
  scn.parkingSignTexture = () => new THREE.CanvasTexture(document.createElement('canvas'));
  scn.warningTexture = () => new THREE.CanvasTexture(document.createElement('canvas'));
  scn.virtualSignSprite = (kind, id) => {
    const sprite = new THREE.Sprite();
    sprite.userData['virtualSign'] = id;
    sprite.userData['kind'] = kind;
    return sprite;
  };
  return scn;
}

function station(over: Partial<SceneStation>): SceneStation {
  return {
    id: 'sta_m',
    bay: { col: 1, row: 0 },
    lightColor: STATUS_COLORS.charging,
    lit: true,
    pulsing: false,
    glow: false,
    wall: false,
    prop: null,
    terminals: [],
    blinking: false,
    kind: 'ac',
    cables: [1],
    evseConnectors: [1],
    connectorKinds: [['type1']],
    ...over,
  };
}

function build(s: SceneStation, lot: Partial<Lot> = {}, region: SceneLayout['region'] = 'us') {
  const scn = sceneCtx(lotOf(lot), region);
  const palette = SCENE_COLORS.light;
  return { obj: scn.buildModel(s, palette, scn.templates(palette)), scn };
}

describe('station model', () => {
  it('places the group at its pose and marks every part with the station id', () => {
    const { obj } = build(station({}));
    expect(obj.group.position.toArray()).toEqual([3, 0, 4]);
    expect(obj.group.rotation.y).toBeCloseTo(Math.PI / 2);
    obj.group.traverse((o) => {
      expect(o.userData['stationId']).toBe('sta_m');
    });
    expect(obj.ring.userData['ring']).toBe(true);
    expect(obj.ring.material.opacity).toBe(0);
    expect(obj.virtualSign).toBeNull();
  });

  it('mounts each card reader where its interface is in reach, scaled for the site, by its id', () => {
    const terminals = [
      { id: 'trm_left', side: -1 as const, hasDisplay: true, online: true },
      { id: 'trm_whole', side: 0 as const, hasDisplay: false, online: false },
    ];
    const { obj } = build(station({ terminals }));
    const readers: THREE.Object3D[] = [];
    obj.group.traverse((o) => {
      if (typeof o.userData['terminalId'] === 'string') readers.push(o);
    });
    expect(readers.map((r) => r.userData['terminalId'])).toEqual(['trm_left', 'trm_whole']);
    terminals.forEach((t, i) => {
      const at = readerMount(
        'ac',
        false,
        t.side,
        i,
        wallBoxOffset(),
        1,
        1,
        US_PROFILE.readerReachM,
      );
      const r = readers[i];
      expect(r?.position.x).toBeCloseTo(at.x);
      expect(r?.position.y).toBeCloseTo(at.y);
      expect(r?.position.z).toBeCloseTo(at.z);
      expect(r?.scale.x).toBeCloseTo(READER_SCENE_SCALE);
    });
    expect(readers[0]?.userData['model']).toBe('reader-screen');
    expect(readers[1]?.userData['model']).toBe('reader-contactless');
  });

  it('stands a maintenance cone in the spot, at a curb in the parking lane in front of the post', () => {
    const lot = build(station({ prop: 'cone', carOffsetX: 1.3 }));
    const cone = lot.obj.group.children.find((c) => c.position.z === 2.2);
    expect(cone?.position.x).toBeCloseTo(0.15 + 1.3);
    const curb = build(station({ prop: 'cone' }), { siteType: 'curbside', rowLengths: [2, 2] });
    const cones = curb.obj.group.children.filter(
      (c) => c.position.x === 2.2 && c.position.z === CURB_POST_BACK_M + 1.2,
    );
    expect(cones).toHaveLength(1);
  });

  it('floats the virtual sign over the spot, the parking lane at a curb, or the middle of a bay', () => {
    const lot = build(station({ virtualSign: 'reserved', carOffsetX: 1.3 }));
    expect(lot.obj.virtualSign?.position.toArray()).toEqual([1.3, VIRTUAL_SIGN_Y_M, 2.6]);
    expect(lot.obj.virtualSign?.userData['kind']).toBe('reserved');
    const pair = build(
      station({
        virtualSign: 'maintenance',
        carOffsetX: 1.3,
        stallCars: [null, null],
        stalls: [
          { x: -1.3, width: 2.6 },
          { x: 1.3, width: 2.6 },
        ],
      }),
    );
    expect(pair.obj.virtualSign?.position.x).toBe(0);
    const curb = build(station({ virtualSign: 'reserved' }), {
      siteType: 'curbside',
      rowLengths: [2, 2],
    });
    expect(curb.obj.virtualSign?.position.toArray()).toEqual([
      2.2,
      VIRTUAL_SIGN_Y_M,
      CURB_POST_BACK_M + 1.2,
    ]);
    const bay = build(
      station({
        kind: 'dc',
        charger: 'bus_dispenser',
        free: { x: 0, z: 0, rotationDeg: 0, spotType: 'bus_bay' },
        virtualSign: 'reserved',
        connectorKinds: [['ccs1']],
      }),
      { siteType: 'custom' },
    );
    const rect = freeSpotRects(1, 'bus_bay')[0];
    if (rect == null) throw new Error('no bay');
    expect(bay.obj.virtualSign?.position.x).toBeCloseTo((rect.minX + rect.maxX) / 2);
    expect(bay.obj.virtualSign?.position.y).toBeCloseTo(VIRTUAL_SIGN_Y_M + 1.5);
    expect(bay.obj.virtualSign?.position.z).toBeCloseTo((rect.minZ + rect.maxZ) / 2);
  });

  it.each([false, true])(
    'draws a bus charger on the 2D plan where its cabinet stands, not under its arms (merged: %s)',
    (merged) => {
      const { obj, scn } = build(
        station({
          kind: 'dc',
          charger: 'bus_dispenser',
          free: { x: 0, z: 0, rotationDeg: 0, spotType: 'bus_bay' },
          spots: 2,
          evseConnectors: [1, 1],
          cables: [1, 1],
          connectorKinds: [['ccs1'], ['ccs1']],
        }),
        { siteType: 'custom' },
      );
      obj.group.position.set(0, 0, 0);
      obj.group.rotation.set(0, 0, 0);
      const parent = new THREE.Scene();
      parent.add(scn.site);
      scn.site.add(obj.group);
      scn.objects.set(obj.station.id, obj);
      if (merged) scn.mergeStations();
      obj.group.updateMatrix();
      const symbols = createPlanSymbols(parent, scn.site, () => false);
      symbols.setOn(true);
      const lines = parent.children
        .flatMap((o) => o.children)
        .find((o) => o instanceof THREE.LineSegments);
      if (lines == null) throw new Error('no symbol');
      const box = new THREE.Box3().setFromBufferAttribute(
        lines.geometry.getAttribute('position') as THREE.BufferAttribute,
      );
      // The arms reach 3.5 m to the left and 0.8 m to the right, 4.5 m above the ground.
      expect((box.min.x + box.max.x) / 2).toBeCloseTo(0, 2);
      expect(box.max.x - box.min.x).toBeLessThan(BUS_DISPENSER.widthM + 0.2);
      symbols.dispose();
    },
  );

  it('puts a bus in each bay of a dual-outlet bus charger with a plug in', () => {
    const bus = sceneCar({ color: null, bodyType: 'bus' });
    const { obj } = build(
      station({
        kind: 'dc',
        charger: 'bus_dispenser',
        free: { x: 0, z: 0, rotationDeg: 0, spotType: 'bus_bay' },
        spots: 2,
        evseConnectors: [1, 1],
        cables: [1, 1],
        connectorKinds: [['ccs1'], ['ccs1']],
        stallCars: [bus, bus],
        stallFlows: [true, false],
        stallPlugged: [0, 0],
        pluggedSlot: { evse: 1, connector: 0 },
        prop: 'car',
      }),
      { siteType: 'custom' },
    );
    // A plugged handle per outlet, each in its own bus.
    const plugged: THREE.Object3D[] = [];
    obj.group.traverse((o) => {
      if (o.userData['plugged'] === true) plugged.push(o);
    });
    expect(plugged).toHaveLength(2);
    const bays = freeSpotRects(2, 'bus_bay');
    expect(bays).toHaveLength(2);
    // The avatar floats over the station session's bus, in the second bay.
    const second = bays[1];
    if (second == null || obj.avatarAnchor == null) throw new Error('no anchor');
    expect(obj.avatarAnchor.x).toBeGreaterThan(second.minX - 0.5);
    expect(obj.avatarAnchor.x).toBeLessThan(second.maxX + 0.5);
    // Each bay's bus has its own avatar anchor.
    expect(obj.stallAvatarAnchors.map((a) => a != null)).toEqual([true, true]);
  });

  it('parks a car in each spot of a two-port curb post, the avatar over the session car', () => {
    const car = sceneCar(null);
    const { obj } = build(
      station({
        curbPair: true,
        evseConnectors: [1, 1],
        cables: [1, 1],
        connectorKinds: [['type1'], ['type1']],
        stallCars: [car, car],
        stallFlows: [true, true],
        stallPlugged: [0, 0],
        pluggedSlot: { evse: 0, connector: 0 },
        prop: 'car',
      }),
      { siteType: 'curbside', rowLengths: [2, 2] },
    );
    expect(obj.avatarAnchor).not.toBeNull();
    // The left spot's car (EVSE 1) is on the left of the post.
    expect(obj.avatarAnchor?.x ?? 0).toBeLessThan(0);
    // A driver avatar over each spot's car: EVSE 2's on the right.
    expect(obj.stallAvatarAnchors).toHaveLength(2);
    expect(obj.stallAvatarAnchors[0]?.x ?? 0).toBeLessThan(0);
    expect(obj.stallAvatarAnchors[1]?.x ?? 0).toBeGreaterThan(0);
  });
});

function tagged(obj: THREE.Object3D, key: string): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  obj.traverse((o) => {
    if (o.userData[key] != null) out.push(o);
  });
  return out;
}

describe('station model billing displays (AFIR Art. 5(4), PTB-A 50.7)', () => {
  const dc = (over: Partial<SceneStation> = {}): SceneStation =>
    station({
      kind: 'dc',
      cables: [2],
      evseConnectors: [1, 1],
      connectorKinds: [['ccs2'], ['ccs2']],
      ...over,
    });

  it('shows the price display on a DC charger of 50 kW or more in Germany and the EU only', () => {
    const at = dcPriceDisplayAt();
    for (const region of ['de', 'eu'] as const) {
      const plates = tagged(build(dc({ maxPowerKw: 150 }), {}, region).obj.group, 'priceDisplay');
      expect(plates, region).toHaveLength(1);
      expect(plates[0]?.position.toArray()).toEqual([...at]);
      // A station that reports no power draws the 150 to 400 kW class dispenser.
      expect(tagged(build(dc(), {}, region).obj.group, 'priceDisplay')).toHaveLength(1);
      expect(
        tagged(build(dc({ maxPowerKw: 50 }), {}, region).obj.group, 'priceDisplay'),
      ).toHaveLength(1);
      expect(
        tagged(build(dc({ maxPowerKw: 49.9 }), {}, region).obj.group, 'priceDisplay'),
      ).toHaveLength(0);
    }
    expect(tagged(build(dc({ maxPowerKw: 150 })).obj.group, 'priceDisplay')).toHaveLength(0);
    expect(showsPriceDisplay(50, 'ac', 150)).toBe(false);
  });

  it("hands each price display the station's tariff, a split satellite's too", () => {
    const texts = { perKwh: '0,59 €', perMinute: null };
    const shown = (s: SceneStation): unknown[] => {
      const scn = sceneCtx(lotOf(), 'de');
      const calls: unknown[] = [];
      const add = scn.addPriceDisplay;
      scn.addPriceDisplay = (g, at, t) => {
        calls.push(t);
        return add(g, at, t);
      };
      scn.buildModel(s, SCENE_COLORS.light, scn.templates(SCENE_COLORS.light));
      return calls;
    };
    expect(shown(dc({ maxPowerKw: 150, priceTexts: texts }))).toEqual([texts]);
    expect(shown(dc({ maxPowerKw: 150 }))).toEqual([undefined]);
    // A split system of 150 kW: a display on each satellite.
    const split = dc({
      maxPowerKw: 150,
      priceTexts: texts,
      dispensers: [-1.3, 1.3],
      cables: [1, 1],
      evseConnectors: undefined,
    });
    expect(shown(split)).toEqual([texts, texts]);
    expect(shown({ ...split, maxPowerKw: 49 })).toEqual([]);
  });

  it('puts the logo on the back of each slim satellite, none behind the first', () => {
    const plates = (s: SceneStation): THREE.Vector3[] => {
      const found: THREE.Vector3[] = [];
      build(s).obj.group.traverse((o) => {
        if (typeof o.userData['logoPanel'] === 'string') found.push(o.position.clone());
      });
      return found;
    };
    const split = plates(
      dc({ dispensers: [0, 2.6, 5.2], cables: [1, 1, 1], evseConnectors: undefined }),
    );
    expect(split.map((p) => p.x)).toEqual([0, 2.6, 5.2]);
    // On its 0.30 m deep body, not at the back of a full dispenser.
    for (const p of split) expect(Math.abs(p.z + SPLIT_SATELLITE.depthM / 2)).toBeLessThan(0.02);
    expect(plates(dc()).map((p) => p.z)).toEqual([CHARGER_LOGO_PANELS.dc.z]);
  });

  it('shows an Eichrecht display and public key label per EVSE in Germany only', () => {
    const two = tagged(build(dc(), {}, 'de').obj.group, 'eichrecht');
    expect(two.map((o) => o.userData['eichrecht'])).toEqual([0, 1]);
    const mounts = dcEichrechtAt(2);
    two.forEach((g, i) => {
      const [display, label] = g.children;
      expect(display?.position.toArray()).toEqual([...(mounts[i]?.display ?? [])]);
      expect(label?.position.toArray()).toEqual([...(mounts[i]?.label ?? [])]);
    });
    const one = dc({ evseConnectors: [2], connectorKinds: [['ccs2', 'chademo']] });
    expect(tagged(build(one, {}, 'de').obj.group, 'eichrecht')).toHaveLength(1);
    expect(tagged(build(dc(), {}, 'eu').obj.group, 'eichrecht')).toHaveLength(0);
    expect(tagged(build(dc()).obj.group, 'eichrecht')).toHaveLength(0);
    // A German socket pedestal: one per port on its side wall.
    const socket = station({
      evseConnectors: [1, 1],
      cables: [2],
      connectorKinds: [['type2'], ['type2']],
    });
    const sides = tagged(build(socket, {}, 'de').obj.group, 'eichrecht');
    expect(sides).toHaveLength(2);
    expect(sides[0]?.children[0]?.rotation.y).toBeCloseTo(-Math.PI / 2);
    expect(sides[1]?.children[0]?.rotation.y).toBeCloseTo(Math.PI / 2);
  });

  it('turns a socket pedestal reader onto its side wall', () => {
    const socket = station({
      evseConnectors: [1, 1],
      cables: [2],
      connectorKinds: [['type2'], ['type2']],
      terminals: [{ id: 'trm_r', side: 1, hasDisplay: true, online: true }],
    });
    const readers = tagged(build(socket, {}, 'de').obj.group, 'terminalId');
    const at = readerMount(
      'ac-socket',
      false,
      1,
      0,
      wallBoxOffset(),
      1,
      0,
      DE_PROFILE.readerReachM,
    );
    expect(readers[0]?.position.x).toBeCloseTo(at.x);
    expect(readers[0]?.position.y).toBeCloseTo(at.y);
    expect(readers[0]?.rotation.y).toBeCloseTo(Math.PI / 2);
  });
});

describe('supply equipment by region', () => {
  it('draws the walk-in compact substation in Germany and the EU, the pad-mounted transformer in the US', () => {
    for (const [region, model] of [
      ['us', 'transformer'],
      ['de', 'compact-substation'],
      ['eu', 'compact-substation'],
    ] as const) {
      const scn = sceneCtx(lotOf(), region);
      const t = scn.templates(SCENE_COLORS.light);
      expect(t.transformer().userData['model'], region).toBe(model);
    }
  });
});
