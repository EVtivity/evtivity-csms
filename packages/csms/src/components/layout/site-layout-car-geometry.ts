// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The cars of the 3D site layout, built in code from the side profiles of
// site-layout-car.ts: a smooth painted lower body with rounded edges and wheel
// arches, a tinted greenhouse with a painted roof and pillars, tires with
// spoked rims, head and tail lights, mirrors, a grille and the charge inlet.
//
// A kit holds the geometries of one body type; every car of that type (any
// color) shares them, so a site of 150 stations builds five kits at most. The
// car's frame: the nose at z = 0 facing -z, the body along +z, centered on
// x = 0, standing on y = 0. Only the materials passed in differ per car.

import * as THREE from 'three';
import { carPortLocal, type CarPort } from './site-layout-cable';
import { CAR_PROFILES, type CarBodyType, type CarProfile } from './site-layout-car';
import { plugYaw, type ConnectorKind } from './site-layout-connectors';
import { createCarBody } from './regions/generic/site-layout-model-car-body';
import {
  bPillarAt,
  carBodyDetails,
  carGreenhouse,
} from './regions/generic/site-layout-model-car-doors';
import { createVehicleInletKit } from './regions/generic/site-layout-model-vehicle-inlet';
import { defaultPlugOf, type VehicleInletKind } from './site-layout-vehicle-inlet';
import type { Vec3 } from './site-layout-model-kit';
import { softNormals } from './site-layout-soft-normals';
import { carMirrorStalk } from './regions/generic/site-layout-model-vehicle-mirror';
import type { VehicleBodyType } from '@evtivity/lib/vehicle-appearance';

export interface CarMaterials {
  /** The body paint, tinted to the vehicle color. */
  paint: THREE.Material;
  /** Dark opaque glass of a large vehicle. */
  glass: THREE.Material;
  /** The see-through windows of a car, its cabin behind them. */
  window: THREE.Material;
  tire: THREE.Material;
  rim: THREE.Material;
  /** Grille, B pillars, bumper trim, mirror caps' arms, bed liner. */
  trim: THREE.Material;
  headlight: THREE.Material;
  taillight: THREE.Material;
  chargePort: THREE.Material;
  /**
   * Unpainted white panels of a large vehicle: a semi trailer's van body and
   * the roof equipment pods of a bus. Cars have none.
   */
  panel: THREE.Material;
}

/** The material slots of a car, one merged geometry each. */
export const CAR_MATERIAL_SLOTS = [
  'paint',
  'glass',
  'window',
  'tire',
  'rim',
  'trim',
  'headlight',
  'taillight',
  'chargePort',
  'panel',
] as const satisfies readonly (keyof CarMaterials)[];

export interface CarKit {
  bodyType: VehicleBodyType;
  /** A new car of this type: one mesh per material slot, geometries shared by every car of the type. */
  build: (materials: CarMaterials) => THREE.Group;
  /** Where the charge port is, in the car's frame (the cable ends there). */
  port: THREE.Vector3;
  /** A bus: the middle of the contact rails on its roof, where a pantograph comes down. */
  roofContact?: THREE.Vector3 | undefined;
  /** Every geometry of the kit, to dispose with the scene. */
  geometries: readonly THREE.BufferGeometry[];
}

export const TIRE_WIDTH_M = 0.24;

/**
 * An extruded side profile across the car's width: the profile's u runs along
 * +z, v up, and the extrusion spans x from -width/2 to width/2, its edges
 * rounded by the bevel.
 */
export function extrudeProfile(
  shape: THREE.Shape,
  width: number,
  bevel: number,
  curveSegments = 6,
  bevelSegments = 3,
): THREE.BufferGeometry {
  const depth = Math.max(0.01, width - 2 * bevel);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments,
    curveSegments,
  });
  // Shape (u, v) and extrusion w to (x, y, z) = (depth/2 - w, v, u): a rotation,
  // so the faces keep their winding.
  g.applyMatrix4(new THREE.Matrix4().set(0, 0, -1, depth / 2, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1));
  return g;
}

/** A tire: a lathed tread with rounded shoulders around the x axis. */
export function tireGeometry(r: number, width = TIRE_WIDTH_M, segments = 20): THREE.BufferGeometry {
  const w = width / 2;
  const inner = r * 0.66;
  const c = 0.04;
  const profile = [
    new THREE.Vector2(inner, -w),
    new THREE.Vector2(r - c, -w),
    new THREE.Vector2(r - c * 0.3, -w + c * 0.3),
    new THREE.Vector2(r, -w + c),
    new THREE.Vector2(r, w - c),
    new THREE.Vector2(r - c * 0.3, w - c * 0.3),
    new THREE.Vector2(r - c, w),
    new THREE.Vector2(inner, w),
  ];
  const g = new THREE.LatheGeometry(profile, segments);
  g.rotateZ(Math.PI / 2);
  return g;
}

/** A box w (x) by h (y) by d (z) with rounded edges, centered on the origin. */
export function roundedBox(w: number, h: number, d: number, r: number): THREE.BufferGeometry {
  const c = Math.min(r, h / 2, d / 2) * 0.9;
  const shape = new THREE.Shape();
  shape.moveTo(-d / 2 + c, -h / 2);
  shape.lineTo(d / 2 - c, -h / 2);
  shape.quadraticCurveTo(d / 2, -h / 2, d / 2, -h / 2 + c);
  shape.lineTo(d / 2, h / 2 - c);
  shape.quadraticCurveTo(d / 2, h / 2, d / 2 - c, h / 2);
  shape.lineTo(-d / 2 + c, h / 2);
  shape.quadraticCurveTo(-d / 2, h / 2, -d / 2, h / 2 - c);
  shape.lineTo(-d / 2, -h / 2 + c);
  shape.quadraticCurveTo(-d / 2, -h / 2, -d / 2 + c, -h / 2);
  return softNormals(extrudeProfile(shape, w, c * 0.6, 2, 1));
}

/** Non-indexed position and normal geometries joined into one. */
export function concat(parts: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  let count = 0;
  for (const p of parts) count += p.getAttribute('position').count;
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  let offset = 0;
  for (const p of parts) {
    position.set(p.getAttribute('position').array, offset * 3);
    normal.set(p.getAttribute('normal').array, offset * 3);
    offset += p.getAttribute('position').count;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  return g;
}

/**
 * The meshes of an assembled vehicle merged into one geometry per material
 * slot (the parts never move against each other), and a builder that gives
 * a new vehicle of those geometries with the materials passed. Disposes the
 * part geometries given.
 */
export function mergeAssembly(
  assemble: (materials: CarMaterials) => THREE.Group,
  parts: readonly THREE.BufferGeometry[],
  /** Bends each merged geometry once (the bowed front of a large vehicle). */
  bend?: (geometry: THREE.BufferGeometry) => THREE.BufferGeometry,
): { build: (materials: CarMaterials) => THREE.Group; geometries: THREE.BufferGeometry[] } {
  const placeholders = Object.fromEntries(
    CAR_MATERIAL_SLOTS.map((slot) => [slot, new THREE.MeshBasicMaterial({ name: slot })]),
  ) as unknown as CarMaterials;
  const detailed = assemble(placeholders);
  detailed.updateMatrixWorld(true);
  const bySlot = new Map<string, THREE.BufferGeometry[]>();
  detailed.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const source = o.geometry as THREE.BufferGeometry;
    const flat = source.index != null ? source.toNonIndexed() : source.clone();
    for (const name of Object.keys(flat.attributes)) {
      if (name !== 'position' && name !== 'normal') flat.deleteAttribute(name);
    }
    flat.applyMatrix4(o.matrixWorld);
    const slot = (o.material as THREE.Material).name;
    bySlot.set(slot, [...(bySlot.get(slot) ?? []), flat]);
  });
  const merged = new Map<keyof CarMaterials, THREE.BufferGeometry>();
  for (const slot of CAR_MATERIAL_SLOTS) {
    const list = bySlot.get(slot) ?? [];
    if (list.length === 0) continue;
    const whole = concat(list);
    merged.set(slot, bend == null ? whole : bend(whole));
    for (const part of list) part.dispose();
  }
  for (const part of parts) part.dispose();
  for (const m of Object.values(placeholders) as THREE.Material[]) m.dispose();

  function build(m: CarMaterials): THREE.Group {
    const g = new THREE.Group();
    for (const [slot, geometry] of merged) {
      const mesh = new THREE.Mesh(geometry, m[slot]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = slot;
      g.add(mesh);
    }
    return g;
  }
  return { build, geometries: [...merged.values()] };
}

/** The kit of one car body type (large vehicles: site-layout-large-vehicle-geometry.ts). */
/** The top of a body side outline at `z` (the highest crossing of its segments). */
export function bodyTopAt(profile: CarProfile, z: number): number {
  const pts = profile.body;
  let top = -Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (a == null || b == null) continue;
    const [z0, y0] = a;
    const [z1, y1] = b;
    if ((z - z0) * (z - z1) > 0 || z0 === z1) continue;
    top = Math.max(top, y0 + ((z - z0) / (z1 - z0)) * (y1 - y0));
  }
  return Number.isFinite(top) ? top : profile.height * 0.6;
}

/** Each mirror head (0.2 by 0.11 by 0.09 m) and its stalk, left then right, in the car's own frame. */
export function carMirrorParts(
  profile: CarProfile,
): Array<{ head: { center: Vec3; size: Vec3 }; stalk: { center: Vec3; size: Vec3 } }> {
  const base = profile.glass[0] ?? [1.5, 1];
  const z = base[0] + 0.18;
  return ([-1, 1] as const).map((side) => {
    const head = {
      center: [side * (profile.width / 2 + 0.02), base[1] + 0.06, z] as Vec3,
      size: [0.2, 0.11, 0.09] as Vec3,
    };
    return { head, stalk: carMirrorStalk(side, profile.width, bodyTopAt(profile, z), head) };
  });
}

/**
 * The x side, in the inlet frame of a port (`plugYaw`), toward the middle of
 * the car: a front port's middle is behind it, a rear port's ahead of it.
 */
export function inletMiddleSide(port: CarPort): -1 | 1 {
  if (port === 'front_center') return 1;
  // Left ports turn the inlet frame's +x toward the nose, right ports toward the tail.
  const towardNose = port.endsWith('left') ? 1 : -1;
  return (port.startsWith('front') ? -towardNose : towardNose) as -1 | 1;
}

/** The rim: a dished barrel, a bright lip, ten spokes in pairs and the hub, for a wheel on the +x side. */
function rimParts(rimR: number): THREE.BufferGeometry[] {
  const ring = (points: ReadonlyArray<readonly [number, number]>, segments: number) =>
    new THREE.LatheGeometry(
      points.map(([r, x]) => new THREE.Vector2(r, x)),
      segments,
    ).rotateZ(-Math.PI / 2);
  // Radius and distance out from the wheel's middle.
  const lip = ring(
    [
      [rimR * 0.9, 0.055],
      [rimR * 0.93, 0.088],
      [rimR * 1.02, 0.096],
      [rimR * 1.02, 0.07],
    ],
    28,
  );
  const hub = ring(
    [
      [rimR * 0.27, 0.045],
      [rimR * 0.24, 0.074],
      [rimR * 0.13, 0.08],
      [0, 0.082],
    ],
    14,
  );
  const spokes: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 10; i += 1) {
    // Pairs: each spoke leans toward its partner at the rim.
    const lean = (i % 2 === 0 ? 1 : -1) * 0.15;
    const s = new THREE.BoxGeometry(0.03, rimR * 0.76, rimR * 0.16);
    const pos = s.getAttribute('position') as THREE.BufferAttribute;
    for (let k = 0; k < pos.count; k += 1) {
      const out = pos.getY(k) > 0;
      // Narrow at the rim, dished: the hub end stands further out than the rim end is deep.
      pos.setZ(k, pos.getZ(k) * (out ? 1.15 : 0.8) + (out ? lean * rimR : 0));
      pos.setX(k, pos.getX(k) + (out ? 0.074 : 0.056));
    }
    s.computeVertexNormals();
    s.translate(0, rimR * 0.56, 0);
    s.rotateX((Math.floor(i / 2) / 5) * Math.PI * 2 + (i % 2 === 0 ? -0.2 : 0.2));
    spokes.push(s);
  }
  return [lip, hub, ...spokes];
}

/** An exterior mirror head: a rounded shell, broad at the glass and drawn in at the front, 0.2 by 0.11 by 0.09 m. */
function mirrorHead(): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 12, 7);
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 1) {
    const [x, y, z] = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    // A boxy oval across, cut flat behind (the mirror glass faces the driver, +z).
    const box = (v: number): number => Math.sign(v) * Math.abs(v) ** 0.72;
    pos.setXYZ(i, box(x) * 0.1, box(y) * 0.055, Math.min(z, 0.35) * 0.066 + 0.021);
  }
  g.computeVertexNormals();
  return g;
}

/** The body of a type (geometry per slot), made once: every port and plug of the type shares it. */
const carBodies = new Map<CarBodyType, ReturnType<typeof createCarBody>>();

function carBody(bodyType: CarBodyType): ReturnType<typeof createCarBody> {
  let body = carBodies.get(bodyType);
  if (body == null) {
    const p = CAR_PROFILES[bodyType];
    const glassBase = Math.min(...p.glass.map((pt) => pt[1]));
    // Where the roof starts: the lowest roof point (the glass leans in up to it).
    const roofTop = Math.min(...p.glass.slice(1, -1).map((pt) => pt[1]));
    // The greenhouse: 90 percent of the width at the beltline, leaning in 11 percent each side.
    const lean = p.width * 0.11;
    const edgeAt = (v: number): number =>
      p.width * 0.45 - lean * ((v - glassBase) / (roofTop - glassBase));
    body = createCarBody(
      p,
      bodyType,
      carGreenhouse(bodyType, p, edgeAt),
      carBodyDetails({ bodyType, profile: p, bPillarU: bPillarAt(p) }),
    );
    carBodies.set(bodyType, body);
  }
  return body;
}

export function createCarKit(
  bodyType: CarBodyType,
  chargePort: CarPort = 'front_left',
  inlet: VehicleInletKind = 'ccs1',
  plug: ConnectorKind | null = defaultPlugOf(inlet),
): CarKit {
  const p = CAR_PROFILES[bodyType];
  const W = p.width;
  const r = p.wheelRadius;
  const rimR = r * 0.68;
  const body = carBody(bodyType).map(({ slot, geometry }) => ({
    slot,
    geometry: geometry.clone(),
  }));
  const tire = tireGeometry(r, TIRE_WIDTH_M, 22);
  const rim = rimParts(rimR);
  const barrel = new THREE.CylinderGeometry(rimR, rimR, 0.03, 20).rotateZ(Math.PI / 2);
  const disc = new THREE.CylinderGeometry(rimR * 0.72, rimR * 0.72, 0.02, 18).rotateZ(Math.PI / 2);
  const mirror = mirrorHead();
  const mirrorGlass = new THREE.CircleGeometry(1, 14).scale(0.082, 0.042, 1);
  const fin = new THREE.ConeGeometry(0.035, 0.055, 4).scale(0.35, 1, 1.6);
  const rail = roundedBox(
    0.028,
    0.03,
    Math.max(0.5, (p.glass.at(-2)?.[0] ?? 3) - (p.glass[1]?.[0] ?? 2) - 0.3),
    0.012,
  );
  const parts: THREE.BufferGeometry[] = [
    ...body.map((b) => b.geometry),
    tire,
    ...rim,
    barrel,
    disc,
    mirror,
    mirrorGlass,
    fin,
    rail,
  ];
  // The mirror heads at the windshield base, each on a stalk from the door top
  // (site-layout-model-vehicle-mirror.ts).
  const mirrorParts = carMirrorParts(p);
  const stalk = new THREE.BoxGeometry(...(mirrorParts[0]?.stalk.size ?? [0.05, 0.08, 0.05]));
  parts.push(stalk);

  const roofFront = p.glass[1] ?? [2.2, 1.4];
  const roofRear = p.glass[p.glass.length - 2] ?? [3.5, 1.4];
  const portAt = carPortLocal(p, chargePort);
  const port = new THREE.Vector3(portAt.x, portAt.y, portAt.z);
  // The charge inlet at the port (site-layout-model-vehicle-inlet.ts), in the
  // plugged handle's frame: turned by the handle's yaw, its door hinged toward
  // the car's middle and a CHAdeMO car's AC inlet toward the car's end.
  const nosePort = chargePort === 'front_center';
  const yaw = plugYaw(portAt, 0, nosePort);
  const inletKit = createVehicleInletKit({
    kind: inlet,
    plug,
    side: inletMiddleSide(chargePort),
    nose: nosePort,
  });
  parts.push(...inletKit.geometries);

  function assemble(m: CarMaterials): THREE.Group {
    const g = new THREE.Group();
    const add = (
      geometry: THREE.BufferGeometry,
      material: THREE.Material,
      to: THREE.Object3D = g,
    ): THREE.Mesh => {
      const mesh = new THREE.Mesh(geometry, material);
      to.add(mesh);
      return mesh;
    };
    for (const b of body) add(b.geometry, m[b.slot]);
    for (const mp of mirrorParts) {
      // Mirrors at the windshield base, each on its stalk, the glass toward the driver.
      add(mirror, m.paint).position.set(...mp.head.center);
      add(stalk, m.trim).position.set(...mp.stalk.center);
      add(mirrorGlass, m.rim).position.set(
        mp.head.center[0],
        mp.head.center[1],
        mp.head.center[2] + 0.0455,
      );
    }
    // The antenna fin at the back of the roof, and an SUV's roof rails.
    const roofY = Math.max(roofFront[1], roofRear[1]);
    if (p.bed == null) {
      add(fin, m.trim).position.set(0, roofRear[1] + 0.058, roofRear[0] - 0.22);
    }
    if (bodyType === 'suv') {
      for (const side of [-1, 1]) {
        add(rail, m.rim).position.set(
          side * (W * 0.34 - 0.07),
          roofY + 0.045,
          (roofFront[0] + roofRear[0]) / 2 + 0.05,
        );
      }
    }
    // Wheels: tire, a dark barrel, a brake disc behind the spokes, the rim.
    for (const axle of [p.frontAxle, p.rearAxle]) {
      for (const side of [-1, 1]) {
        const wheel = new THREE.Group();
        add(tire, m.tire, wheel);
        add(barrel, m.tire, wheel).position.x = -0.04;
        add(disc, m.trim, wheel).position.x = -0.005;
        for (const part of rim) add(part, m.rim, wheel);
        // The wheel is built for the +x side: a half turn faces it out on the other.
        if (side < 0) wheel.rotation.y = Math.PI;
        wheel.position.set(side * (W / 2 - TIRE_WIDTH_M / 2 - 0.02), r, axle);
        g.add(wheel);
      }
    }
    // The charge inlet at the port (`carPortLocal`).
    const inletGroup = inletKit.build(m);
    inletGroup.position.copy(port);
    inletGroup.rotation.y = yaw;
    g.add(inletGroup);
    return g;
  }

  // One geometry per material: a car draws as nine meshes at most, not dozens.
  const { build, geometries } = mergeAssembly(assemble, parts);
  return { bodyType, build, port, geometries };
}
