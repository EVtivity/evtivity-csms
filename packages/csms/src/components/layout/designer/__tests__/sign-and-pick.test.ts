// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Designed elements as the scene builds them: road signs in the form of the
// site's country with their legend on the drawn face, and what a ray finds on a
// fence, a gate and a tree, whose models have gaps.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { BUILDING_STYLES, type DesignElement } from '@evtivity/lib/site-layout-design';
import { roadSignSet, type RoadSignSet } from '@evtivity/lib/site-region';
import { SCENE_COLORS } from '../../site-layout-colors';
import { installKit } from '../../site-layout-scene-kit';
import { TREE_FAR_M } from '../../site-layout-model-tree';
import { ENGLISH_SIGN_TEXTS } from '../../regions/us/site-layout-sign-faces';
import { ROAD_SIGNS, defaultSignText, type RoadSignFace } from '../../regions/road-signs';
import { buildElement, type BuilderScene } from '../builders';
import { createPlanSymbols } from '../plan-symbols';
import { signLines } from '../sign-text';
import { pictured, screenPixels } from '../scene-api';
import { paintRoadSign } from '../road-sign-faces';
import { PALETTE, paletteElement } from '../palette-defaults';
import { textsOf, withText } from '../shape-ops';

/** The texts written on canvases since the last sign was built. */
let written: { text: string; canvas: HTMLCanvasElement }[] = [];

/** A 2D context that keeps the texts written on its canvas. */
function contextOf(this: HTMLCanvasElement): unknown {
  const keep = (text: string): void => {
    written.push({ text, canvas: this });
  };
  return new Proxy(
    {},
    {
      get: (_t, name) =>
        name === 'fillText' ? keep : () => ({ addColorStop: () => undefined, width: 1 }),
      set: () => true,
    },
  );
}

beforeEach(() => {
  written = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(contextOf as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function scene(set: RoadSignSet = 'us'): BuilderScene {
  const scn = {
    theme: { dark: false, signs: { ...ENGLISH_SIGN_TEXTS, roadEntrance: 'ENTRADA' } },
    layout: {
      region: set === 'de' ? 'de' : set === 'us' || set === 'uk' ? 'us' : 'eu',
      roadSigns: set,
    },
    renderer: { capabilities: { getMaxAnisotropy: () => 1 } },
  } as unknown as BuilderScene & Parameters<typeof installKit>[0];
  installKit(scn);
  return scn;
}

const at = { type: 'point', at: { x: 0, z: 0 }, angleDeg: 0 } as const;

function build(e: unknown, set?: RoadSignSet): THREE.Group {
  const g = buildElement(scene(set), e as DesignElement, SCENE_COLORS.light);
  if (g == null) throw new Error('drew nothing');
  g.updateMatrixWorld(true);
  return g;
}

const sign = (face: RoadSignFace, set: RoadSignSet, text?: string): THREE.Mesh => {
  written = [];
  const g = build({ id: 's', kind: 'road_sign', geometry: at, face, ...(text && { text }) }, set);
  return g.getObjectByName('sign-face') as THREE.Mesh;
};

const SETS = Object.keys(ROAD_SIGNS) as RoadSignSet[];
const FACES = Object.keys(ROAD_SIGNS.us) as RoadSignFace[];

describe('labels', () => {
  const label = { id: 'l', kind: 'label', geometry: at, text: 'Solar Roof Phase 2' };

  it('show their text on the drawing without being selected, and are found by a click', () => {
    const g = build(label);
    const mesh = g.children[0] as THREE.Mesh;
    const material = mesh.material as THREE.MeshBasicMaterial;
    expect(written.map((w) => w.text)).toEqual(['Solar Roof Phase 2']);
    expect(written[0]?.canvas).toBe(material.map?.image);
    // Flat on the ground, and drawn over a building it names.
    const box = new THREE.Box3().setFromObject(g);
    expect(box.max.y - box.min.y).toBeLessThan(0.01);
    expect(material.depthTest).toBe(false);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 10, 0), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(g, true)[0]?.object.parent?.userData['designElementId']).toBe('l');
  });
});

describe('road signs', () => {
  it.each(SETS.flatMap((s) => FACES.map((f) => [s, f] as const)))(
    '%s %s shows its legend on the face it draws',
    (set, face) => {
      const front = sign(face, set);
      const map = (front.material as THREE.MeshBasicMaterial).map;
      // The whole picture lies on the plane: without texture coordinates the face stands blank.
      const uv = front.geometry.getAttribute('uv');
      const us = Array.from({ length: uv.count }, (_, i) => uv.getX(i));
      const vs = Array.from({ length: uv.count }, (_, i) => uv.getY(i));
      expect([Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)]).toEqual(
        [0, 1, 0, 1].map((v) => expect.closeTo(v, 5) as number),
      );
      const onFace = written.filter((w) => w.canvas === map?.image).map((w) => w.text);
      const legend = defaultSignText(face, set, {
        ...ENGLISH_SIGN_TEXTS,
        roadEntrance: 'ENTRADA',
      });
      expect(onFace.join('').replaceAll(' ', '')).toBe(legend.replaceAll(' ', ''));
      // Its picture has the proportions of its plate, in front of the blank.
      const { plate } = ROAD_SIGNS[set][face];
      const image = map?.image as HTMLCanvasElement;
      expect(image.width / image.height).toBeCloseTo(plate.widthM / plate.heightM, 1);
      const back = front.parent?.getObjectByName('back');
      const blank = new THREE.Box3().setFromObject(back ?? new THREE.Object3D());
      expect(front.position.y).toBeCloseTo((blank.min.y + blank.max.y) / 2, 4);
      expect(front.position.z).toBeGreaterThan(blank.max.z);
      expect(front.position.z - blank.max.z).toBeLessThan(0.005);
    },
  );

  it('writes the height of each country, never more than there is', () => {
    const height = (set: RoadSignSet): string =>
      defaultSignText('height_limit', set, ENGLISH_SIGN_TEXTS);
    expect(height('us')).toBe(`7'-0"`);
    for (const set of ['de', 'fr', 'nl', 'eu'] as const) expect(height(set)).toBe('2,1 m');
    // TSRGD 2016 diagram 629.2A shows both units.
    expect(height('uk')).toBe(`2.1 m 7'-0"`);
  });

  it('draws the ring, the arrows and the blue signs outside the US only', () => {
    for (const set of SETS) {
      const us = set === 'us';
      expect(ROAD_SIGNS[set].height_limit.plate.shape).toBe(us ? 'diamond' : 'round');
      expect(ROAD_SIGNS[set].one_way.style.startsWith('us')).toBe(us);
    }
  });

  it('leaves the text the operator typed as it is, in every country', () => {
    for (const set of SETS) {
      sign('height_limit', set, '3.50');
      expect(written.map((w) => w.text)).toEqual(['3.50']);
    }
    const typed = { id: 's', kind: 'road_sign', geometry: at, face: 'height_limit' } as const;
    const german = (face: RoadSignFace): string => defaultSignText(face, 'de', ENGLISH_SIGN_TEXTS);
    expect(textsOf(typed as DesignElement, german)[0]?.value).toBe('2,1 m');
    expect(withText(typed as DesignElement, 'signText', `7'-0"`, german)).toMatchObject({
      text: `7'-0"`,
    });
    // The standard legend typed again is no text of its own.
    expect(withText({ ...typed, text: 'x' } as DesignElement, 'signText', '2,1 m', german)).toEqual(
      typed,
    );
  });

  it('refuses a text too long for the sign and never cuts it', () => {
    const typed = { id: 's', kind: 'road_sign', geometry: at, face: 'exit' } as DesignElement;
    const standard = (): string => 'EXIT';
    const longest = 'x'.repeat(textsOf(typed, standard)[0]?.max ?? 0);
    expect(longest).toHaveLength(40);
    expect(withText(typed, 'signText', longest, standard)).toMatchObject({ text: longest });
    expect(withText(typed, 'signText', `${longest}x`, standard)).toBeNull();
  });

  it('breaks a long text into three lines of about the same length', () => {
    expect(signLines('Deliveries Monday to Friday until 5 p.m.')).toEqual([
      'Deliveries',
      'Monday to Friday',
      'until 5 p.m.',
    ]);
    expect(signLines('RESERVED PARKING')).toEqual(['RESERVED', 'PARKING']);
  });

  it('picks the signs by country', () => {
    const of = (country: string | null): RoadSignSet => roadSignSet({ country });
    expect([of('Germany'), of('FR'), of('Nederland'), of('United Kingdom'), of('GB')]).toEqual([
      'de',
      'fr',
      'nl',
      'uk',
      'uk',
    ]);
    expect([of('Spain'), of('US'), of(null)]).toEqual(['eu', 'us', 'us']);
  });
});

/** The share of rays that find the group, over a grid of `box` seen from `dir`. */
function found(g: THREE.Group, box: THREE.Box3, dir: 'front' | 'above'): number {
  const ray = new THREE.Raycaster();
  const n = 25;
  let hits = 0;
  for (let i = 0; i < n; i += 1) {
    for (let k = 0; k < n; k += 1) {
      const x = THREE.MathUtils.lerp(box.min.x, box.max.x, (i + 0.5) / n);
      const s = (k + 0.5) / n;
      if (dir === 'front') {
        const y = THREE.MathUtils.lerp(box.min.y, box.max.y, s);
        ray.set(new THREE.Vector3(x, y, 50), new THREE.Vector3(0, 0, -1));
      } else {
        const z = THREE.MathUtils.lerp(box.min.z, box.max.z, s);
        ray.set(new THREE.Vector3(x, 50, z), new THREE.Vector3(0, -1, 0));
      }
      if (ray.intersectObject(g, true).some((h) => h.object.visible)) hits += 1;
    }
  }
  return hits / n ** 2;
}

describe('picking a model with gaps', () => {
  const line = {
    type: 'polyline',
    points: [
      { x: -3, z: 0 },
      { x: 3, z: 0 },
    ],
    widthM: 0.2,
  };
  const strip = new THREE.Box3(new THREE.Vector3(-3, 0, -0.1), new THREE.Vector3(3, 1.8, 0.1));

  it.each([
    ['a picket fence', { kind: 'fence', geometry: line, heightM: 1.8 }],
    ['a chain link fence', { kind: 'fence', geometry: line, heightM: 1.8, style: 'chain_link' }],
  ])('finds %s between its parts and across its whole width', (_name, e) => {
    const g = build({ id: 'f', ...e });
    expect(found(g, strip, 'front')).toBe(1);
    expect(found(g, strip, 'above')).toBe(1);
  });

  it('finds a sliding gate anywhere on its opening', () => {
    const g = build({ id: 'g', kind: 'sliding_gate', geometry: at, openingM: 6 });
    const opening = new THREE.Box3(new THREE.Vector3(-2.8, 0.1, 0), new THREE.Vector3(2.8, 1.8, 0));
    expect(found(g, opening, 'front')).toBe(1);
  });

  it('finds a tree by its crown as one shape', () => {
    const g = build({ id: 't', kind: 'tree', geometry: at });
    const crown = new THREE.Box3(
      new THREE.Vector3(-4.5, 1.9, -4.5),
      new THREE.Vector3(4.5, 12, 4.5),
    );
    // A round shape fills 79 percent of its box; the plain tree of old was found on 49 and 62.
    expect(found(g, crown, 'front')).toBeGreaterThan(0.7);
    expect(found(g, crown, 'above')).toBeGreaterThan(0.7);
  });

  it('keeps the strip of a picket fence on the 2D plan as wide as the fence', () => {
    const parent = new THREE.Scene();
    const site = new THREE.Group();
    parent.add(site);
    site.add(build({ id: 'f', kind: 'fence', geometry: line, heightM: 1.8 }));
    const symbols = createPlanSymbols(parent, site, () => false);
    symbols.setOn(true);
    const box = new THREE.Box3();
    for (const o of parent.children) if (o !== site) box.expandByObject(o);
    expect(box.max.z - box.min.z).toBeGreaterThan(0.19);
    symbols.dispose();
  });
});

describe('the plan symbol of an element', () => {
  const outlines = (e: unknown): THREE.LineSegments => {
    const parent = new THREE.Scene();
    const site = new THREE.Group();
    parent.add(site);
    site.add(build(e));
    const symbols = createPlanSymbols(parent, site, () => false);
    symbols.setOn(true);
    const [lines] = parent.children
      .flatMap((o) => o.children)
      .filter((o) => o instanceof THREE.LineSegments);
    if (lines == null) throw new Error('no lines');
    return lines;
  };
  const points = (e: unknown): THREE.Vector3[] => {
    const at = outlines(e).geometry.getAttribute('position');
    return Array.from({ length: at.count }, (_, i) =>
      new THREE.Vector3().fromBufferAttribute(at, i),
    );
  };

  it('draws a tree as a round crown', () => {
    const far = points({ id: 't', kind: 'tree', geometry: at }).map((p) => Math.hypot(p.x, p.z));
    expect(far.length).toBeGreaterThan(20);
    expect(Math.max(...far) - Math.min(...far)).toBeLessThan(0.01);
  });

  it('draws a sign on a wall, in front of it and as wide as its plate', () => {
    const sign = { id: 'w', kind: 'wall_sign', text: 'EV', mountM: 2.1, geometry: at };
    const box = new THREE.Box3().setFromPoints(points(sign));
    expect(box.max.x - box.min.x).toBeCloseTo(0.457, 2);
    expect(box.min.z).toBeCloseTo(0, 3);
    expect(box.max.z).toBeCloseTo(0.2, 3);
    // Turned to face +x (a wall sign faces its own +z).
    const turned = points({ ...sign, geometry: { ...at, angleDeg: -90 } });
    expect(Math.max(...turned.map((p) => p.x))).toBeCloseTo(0.2, 3);
  });

  it('draws a slanted fence along its line, not as the box round it', () => {
    const line = {
      type: 'polyline',
      widthM: 0.2,
      points: [
        { x: 0, z: 0 },
        { x: 10, z: 10 },
      ],
    };
    for (const p of points({ id: 'f', kind: 'fence', geometry: line, heightM: 2 })) {
      expect(Math.abs(p.x - p.z)).toBeLessThan(0.2);
    }
  });
});

describe('the forms of a tree', () => {
  const levels = (): THREE.LOD => {
    const found: THREE.LOD[] = [];
    build({ id: 't', kind: 'tree', geometry: at }).traverse((o) => {
      if (o instanceof THREE.LOD) found.push(o);
    });
    const [lod] = found;
    if (lod == null) throw new Error('no levels');
    return lod;
  };

  it('draws the simple form from a distance, and only it on a phone', () => {
    expect(levels().levels.map((l) => l.distance)).toEqual([0, TREE_FAR_M]);
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    expect(levels().levels.map((l) => l.distance)).toEqual([0]);
  });

  it('works out the depth of the simple form at its corners and throws one shadow', () => {
    const lod = levels();
    const far = lod.levels[1]?.object as THREE.Group;
    const leaves = far.getObjectByName('leaves') as THREE.Mesh<
      THREE.BufferGeometry,
      THREE.Material
    >;
    const shader = {
      uniforms: {},
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    };
    leaves.material.onBeforeCompile(
      shader as never,
      { capabilities: { logarithmicDepthBuffer: true } } as never,
    );
    // A depth or a gap per pixel would shade every leaf behind another one.
    expect(shader.fragmentShader).not.toContain('<logdepthbuf_fragment>');
    expect(shader.fragmentShader).not.toContain('surfMap');
    const casting: string[] = [];
    lod.parent?.traverse((o) => {
      if (o instanceof THREE.Mesh && o.castShadow) casting.push(o.name);
    });
    expect(casting.filter((n) => n !== 'bark')).toEqual(['crown']);
  });
});

describe('an element of any size', () => {
  const vertices = (e: unknown): number => {
    let n = 0;
    build(e).traverse((o) => {
      if (o instanceof THREE.Mesh)
        n += (o.geometry as THREE.BufferGeometry).attributes['position']?.count ?? 0;
    });
    return n;
  };
  const box = (w: number, d: number) => ({
    type: 'polygon',
    points: [
      { x: 0, z: 0 },
      { x: w, z: 0 },
      { x: w, z: d },
      { x: 0, z: d },
    ],
  });
  const line = (l: number) => ({
    type: 'polyline',
    points: [
      { x: 0, z: 0 },
      { x: l, z: 0 },
    ],
    widthM: 0.1,
  });

  it.each([
    ...BUILDING_STYLES.map((style) => ({
      kind: 'building',
      style,
      heightM: 8,
      geometry: box(99999, 20),
    })),
    { kind: 'pond', geometry: box(5000, 5000) },
    { kind: 'planting_bed', geometry: box(9000, 4) },
    { kind: 'fence', heightM: 2, geometry: line(9000) },
    { kind: 'speed_bump', geometry: line(9000) },
    {
      kind: 'charging_canopy',
      geometry: { type: 'rect', center: { x: 0, z: 0 }, widthM: 2000, depthM: 2000, angleDeg: 0 },
    },
  ])('$kind $style far beyond its details draws as its plain shape', (e) => {
    expect(vertices({ id: 'big', facadeEdge: 2, ...e })).toBeLessThan(500);
  });

  it('draws paint on a canvas a browser can hold, with steps that never reach zero', () => {
    build({ id: 'r', kind: 'restricted_area', geometry: box(9000, 9000) });
    const made = vi.mocked(HTMLCanvasElement.prototype.getContext).mock.contexts;
    expect(made.length).toBeGreaterThan(0);
    for (const c of made as HTMLCanvasElement[])
      expect(Math.max(c.width, c.height)).toBeLessThanOrEqual(4096);
  });
});

describe('the picture of a palette tile', () => {
  it('turns linear light into screen bytes, top row first, edges not darkened', () => {
    const h = THREE.DataUtils.toHalfFloat;
    // One column, two rows bottom up: middle grey, then a half covered white edge.
    const linear = Uint16Array.from([0.2159, 0.2159, 0.2159, 1, 0.5, 0.5, 0.5, 0.5].map(h));
    const out = Array.from(screenPixels(linear, 1, 2));
    expect(out.slice(0, 4)).toEqual([255, 255, 255, 128]);
    expect(out.slice(4)).toEqual([128, 128, 128, 255]);
  });
});

describe('the green parking legend of the US', () => {
  it('keeps the longest line inside its green frame', () => {
    const widths: number[] = [];
    let inside = 0;
    const ctx = {
      lineWidth: 0,
      fillRect: () => undefined,
      strokeRect(_x: number, _y: number, w: number) {
        inside = w - this.lineWidth;
      },
      fillText: (_s: string, _x: number, _y: number, max: number) => widths.push(max),
    };
    paintRoadSign(
      ctx as unknown as CanvasRenderingContext2D,
      'us-permissive',
      300,
      450,
      'ENTRANCE FOR EVERY CUSTOMER',
    );
    expect(widths.length).toBeGreaterThan(0);
    for (const max of widths) expect(max).toBeLessThan(inside);
  });
});

describe('tile pictures', () => {
  it('shows a short piece of a thin line, everything else whole', () => {
    const lengths = new Map(
      Object.values(PALETTE)
        .flat()
        .flatMap((t) => {
          const e = paletteElement(t, { x: 0, z: 0 }, 'p', 'Label');
          const shown = pictured(e);
          if (shown === e || shown.geometry.type !== 'polyline') return [];
          const [a, b] = shown.geometry.points;
          return a == null || b == null ? [] : [[t.key, Math.hypot(b.x - a.x, b.z - a.z)] as const];
        }),
    );
    expect(Object.fromEntries(lengths)).toEqual({
      wall: 3,
      fence: 3,
      'fence:chain_link': 3,
      curb: 1,
    });
  });
});
