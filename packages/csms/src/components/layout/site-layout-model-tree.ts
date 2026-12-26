// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A parking lot shade tree for the site layout designer: a trunk with its root
// flare, forking scaffold branches and a crown of many leaf masses, each a
// ragged shell of leaves over a darker inside. Generic deciduous form. Frame:
// y up, the trunk on y = 0.

import * as THREE from 'three';
import { ModelParts, latheG, type ModelKit, type Vec3 } from './site-layout-model-kit';

/** Its leaves over the dark inside of the crown. */
export const TREE_SLOTS = ['bark', 'leaves', 'shade'] as const;
export type TreeSlot = (typeof TREE_SLOTS)[number];
/** What throws the shadow of a crown at every distance. */
export type TreeShadowSlot = 'crown';

/** From this far off a tree is drawn as its simple form (by eye). */
export const TREE_FAR_M = 22;

const FT = 0.3048;

/**
 * City of Sacramento, Parking Lot Tree Shading Design and Maintenance
 * Guidelines (draft 2002-11-21), Appendix A: a 30 ft crown class (706 sq ft of
 * shade) for a tree grown to about 40 ft (Celtis sinensis), in a tree well at
 * least 6 by 6 ft. Branches at least 6 ft above the pavement (Village of
 * Waterman, IL parking lot landscaping code). Trunk diameter: no source, derived
 * as one thirtieth of the crown spread; flagged in the standards table.
 */
export const TREE = {
  crownM: 30 * FT,
  heightM: 40 * FT,
  clearTrunkM: 6 * FT,
  wellM: 6 * FT,
  trunkM: (30 * FT) / 30,
} as const;

/** A repeatable value in [0, 1) (no random: a rebuild draws the same tree). */
export function rand01(i: number, k: number): number {
  const s = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * A leaf mass of radius 1: a ball with its surface pushed in and out, smooth
 * normals, so many of them read as one crown and none as a ball.
 */
export function leafMass(seed: number, detail: number, rough: number): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const normal = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 1) {
    v.fromBufferAttribute(pos, i).normalize();
    normal.set([v.x, v.y, v.z], i * 3);
    // The same point of two triangles gets the same push: from its direction alone.
    const push =
      Math.sin(v.x * 5.1 + seed) * Math.sin(v.y * 4.3 + seed * 1.7) +
      0.6 * Math.sin(v.z * 7.7 + seed * 2.3 + v.x * 3.1);
    v.multiplyScalar(1 + rough * push * 0.62);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  return g;
}

/**
 * Sprays of leaves standing off a leaf mass of radius 1: small ragged discs of
 * `corners` corners, tilted at random by `tilt` and shaded like the mass (its normals), `from` to `to` of its
 * radius out, so its outline breaks up and never reads as a ball.
 */
export function leafSprays(
  seed: number,
  count: number,
  size: number,
  from = 0.86,
  to = 1.1,
  corners = 6,
  tilt = 1.7,
): THREE.BufferGeometry {
  const position: number[] = [];
  const normal: number[] = [];
  const up = new THREE.Vector3();
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i < count; i += 1) {
    // Spread evenly over the ball (a golden angle spiral).
    const y = 1 - (2 * (i + 0.5)) / count;
    const turn = i * 2.39996 + seed;
    const flat = Math.sqrt(1 - y * y);
    const d = new THREE.Vector3(Math.cos(turn) * flat, y, Math.sin(turn) * flat);
    const at = d.clone().multiplyScalar(from + (to - from) * rand01(i, seed + 1));
    up.set(rand01(i, seed + 2) - 0.5, rand01(i, seed + 3) - 0.5, rand01(i, seed + 4) - 0.5);
    const n = d.clone().addScaledVector(up, tilt).normalize();
    a.crossVectors(n, Math.abs(n.y) < 0.9 ? up.set(0, 1, 0) : up.set(1, 0, 0)).normalize();
    b.crossVectors(n, a);
    const rim = Array.from({ length: corners }, (_, k) => {
      const w = (k / corners) * Math.PI * 2;
      const r = size * (0.55 + 0.6 * rand01(i * 7 + k, seed + 5));
      return c
        .copy(at)
        .addScaledVector(a, Math.cos(w) * r)
        .addScaledVector(b, Math.sin(w) * r)
        .clone();
    });
    for (let k = 1; k < corners - 1; k += 1) {
      for (const q of [rim[0], rim[k], rim[k + 1]]) {
        if (q == null) continue;
        position.push(q.x, q.y, q.z);
        const m = q.clone().addScaledVector(d, 0.6).normalize();
        normal.push(m.x, m.y, m.z);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  return g;
}

/** A branch: a cone between two points, thinner at its end. */
function limb(p: ModelParts<'bark'>, a: Vec3, b: Vec3, r0: number, r1: number, n: number): void {
  const from = new THREE.Vector3(...a);
  const dir = new THREE.Vector3(...b).sub(from);
  const g = new THREE.CylinderGeometry(r1, r0, dir.length(), n, 1, true);
  g.translate(0, dir.length() / 2, 0);
  g.applyQuaternion(
    new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize()),
  );
  p.add('bark', g, { at: a });
}

/** The tree shapes a site mixes, so a row does not look cloned. */
export const TREE_VARIANTS = 3;

/** The shape of a tree from its element id: the same one on every build. */
export function treeVariantOf(id: string): number {
  let h = 7;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % TREE_VARIANTS;
}

interface LeafMass {
  at: Vec3;
  scale: Vec3;
  seed: number;
}

interface TreeShape {
  /** Its trunk and branches; `sides` of the trunk, fewer on the branches. */
  wood: (sides: number) => ModelParts<'bark'>;
  masses: LeafMass[];
}

/**
 * The branches and the leaf masses of a tree of the cited height and spread.
 * `variant` changes where its branches leave, how its crown is built up and how
 * open it is, never its size. Every form of a tree is made from the same shape.
 */
function treeShape(variant: number): TreeShape {
  const t = TREE;
  const k0 = variant * 17;
  const hash = (i: number, k: number): number => rand01(i + k0, k);
  const r = t.trunkM / 2;
  const fork = t.clearTrunkM + 0.6;
  const R = t.crownM / 2;
  const crownH = t.heightM - fork;
  // The leader and six scaffold branches, each forking once into the crown.
  const limbs: Array<{ a: Vec3; b: Vec3; r0: number; r1: number; twig: boolean }> = [
    {
      a: [0, fork - 0.05, 0],
      b: [0.12, fork + crownH * 0.5, -0.08],
      r0: r * 0.8,
      r1: r * 0.25,
      twig: false,
    },
  ];
  const tips: Vec3[] = [[0.1, t.heightM - R * 0.36, -0.05]];
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2 + hash(i, 1) * 0.5;
    const y0 = fork - 0.1 + hash(i, 2) * 0.9;
    const reach = R * (0.42 + 0.1 * hash(i, 3));
    const y1 = y0 + crownH * (0.2 + 0.08 * hash(i, 4));
    const mid: Vec3 = [Math.cos(a) * reach, y1, Math.sin(a) * reach];
    limbs.push({ a: [0, y0, 0], b: mid, r0: r * 0.46, r1: r * 0.26, twig: false });
    for (const side of [-1, 1]) {
      const b = a + side * (0.38 + 0.2 * hash(i, 5 + side));
      const out = R * (0.68 + 0.08 * hash(i, 8 + side));
      const tip: Vec3 = [
        Math.cos(b) * out,
        y1 + crownH * (0.05 + 0.22 * hash(i, 11 + side)),
        Math.sin(b) * out,
      ];
      limbs.push({ a: mid, b: tip, r0: r * 0.26, r1: r * 0.1, twig: true });
      tips.push(tip);
    }
  }
  // The leaf masses: one on each branch end, a ring higher up and the top, so the crown
  // reaches its spread at a third of its height and rounds over to the top.
  const balls: Array<{ at: Vec3; r: number }> = tips.map((at, i) => ({
    at,
    r: R * (i === 0 ? 0.3 : 0.24 + 0.12 * hash(i, 20)),
  }));
  const ring = 6 + variant;
  for (let i = 0; i < ring; i += 1) {
    const a = ((i + 0.5) / ring) * Math.PI * 2 + hash(i, 30) * 0.7;
    const out = R * (0.34 + 0.22 * hash(i, 33));
    balls.push({
      at: [Math.cos(a) * out, fork + crownH * (0.5 + 0.28 * hash(i, 31)), Math.sin(a) * out],
      r: R * (0.27 + 0.13 * hash(i, 32)),
    });
  }
  balls.push({ at: [0, fork + crownH * 0.45, 0], r: R * 0.42 });
  // Kept inside the spread and the height.
  const masses = balls.map(({ at, r: rad }, i): LeafMass => {
    const flat = Math.hypot(at[0], at[2]);
    const size = Math.min(rad, (t.heightM - at[1]) / 0.98);
    const inset = flat > 0 ? Math.min(1, Math.max(0, R - size * 1.12) / flat) : 1;
    return {
      at: [at[0] * inset, at[1], at[2] * inset],
      scale: [size, size * (0.74 + 0.16 * hash(i, 40)), size],
      seed: i * 1.31 + variant,
    };
  });
  const wood = (sides: number): ModelParts<'bark'> => {
    const p = new ModelParts<'bark'>();
    // The trunk with its root flare, narrowing to the fork.
    p.add(
      'bark',
      latheG(
        [
          [r * 1.75, 0],
          [r * 1.3, 0.12],
          [r * 1.08, 0.4],
          [r, 1.1],
          [r * 0.86, fork],
        ],
        sides,
      ),
    );
    for (const l of limbs) {
      limb(p, l.a, l.b, l.r0, l.r1, Math.max(3, Math.round(sides / (l.twig ? 2.4 : 1.8))));
    }
    return p;
  };
  return { wood, masses };
}

/** A tree seen from close by (within `TREE_FAR_M`). */
export function createTreeKit(variant = 0): ModelKit<TreeSlot> {
  const { wood, masses } = treeShape(variant);
  const p = new ModelParts<TreeSlot>();
  p.addAll(wood(12));
  for (const { at, scale, seed } of masses) {
    // Sprays of three sizes, the widest reaching out past the rest, over a small dark middle.
    p.add('leaves', leafSprays(seed, 30, 0.42, 0.74, 0.96), { at, scale });
    p.add('leaves', leafSprays(seed + 5, 22, 0.24, 0.92, 1.2), { at, scale });
    p.add('shade', leafMass(seed, 1, 0.22), {
      at: [at[0], at[1] - scale[0] * 0.06, at[2]],
      scale: [scale[0] * 0.5, scale[0] * 0.42, scale[0] * 0.5],
    });
  }
  return p.kit();
}

/**
 * The same tree from further away and on phones: fewer triangles, and leaves
 * without gaps, so the GPU skips every leaf that another one covers.
 */
export function createFarTreeKit(variant = 0): ModelKit<TreeSlot> {
  const { wood, masses } = treeShape(variant);
  const p = new ModelParts<TreeSlot>();
  p.addAll(wood(6));
  for (const { at, scale, seed } of masses) {
    p.add('shade', leafMass(seed, 0, 0.3), {
      at,
      scale: [scale[0] * 0.5, scale[1] * 0.5, scale[2] * 0.5],
    });
    p.add('leaves', leafSprays(seed, 42, 0.26, 0.56, 0.9, 4, 1.3), { at, scale });
    p.add('leaves', leafSprays(seed + 5, 34, 0.15, 0.82, 1.18, 4, 1.6), { at, scale });
  }
  return p.kit();
}

/** What throws a crown's shadow: its leaf masses alone, closed (`leafShadow` lets the sun through). */
export function createTreeShadowKit(variant = 0): ModelKit<TreeShadowSlot> {
  const p = new ModelParts<TreeShadowSlot>();
  for (const { at, scale, seed } of treeShape(variant).masses) {
    p.add('crown', leafMass(seed, 0, 0.3), { at, scale });
  }
  return p.kit();
}
