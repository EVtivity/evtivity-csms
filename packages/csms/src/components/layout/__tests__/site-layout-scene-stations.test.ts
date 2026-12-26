// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { installKit } from '../site-layout-scene-kit';
import { MAX_UNMERGED_STATIONS, installMerge } from '../site-layout-scene-merge';
import { BUILD_ANEW_AFTER, installStations } from '../site-layout-scene-stations';
import type { SceneCtx } from '../site-layout-scene-context';
import type { SceneStation, StationObject, Templates } from '../site-layout-scene-types';
import { SCENE_COLORS } from '../site-layout-colors';

const palette = SCENE_COLORS.light;

interface Made {
  id: string;
  item: { dispose: ReturnType<typeof vi.fn> };
}

/** A scene whose stations are one box each, 3 m apart, in the color of their state. */
function scene(count: number) {
  const scn = {} as SceneCtx;
  scn.theme = { dark: false } as SceneCtx['theme'];
  scn.logo = null;
  scn.objects = new Map();
  scn.site = new THREE.Group();
  scn.signPosts = [];
  scn.sharedSignPosts = [];
  scn.screenScrolls = [];
  scn.chargeFlowTextures = [];
  scn.virtualSprites = new Map();
  scn.handleTemplates = new Map();
  installKit(scn);
  installMerge(scn);
  scn.templates = vi.fn(() => ({}) as Templates);
  const made: Made[] = [];
  let paint: THREE.Material | null = null;
  const sharedDispose = vi.fn();
  scn.buildModel = vi.fn((s: SceneStation): StationObject => {
    const item = { dispose: vi.fn() };
    scn.track(item);
    made.push({ id: s.id, item });
    paint ??= scn.shared(() => {
      const m = scn.track(new THREE.MeshStandardMaterial({ color: '#ffffff' }));
      m.addEventListener('dispose', sharedDispose);
      return m;
    });
    const group = new THREE.Group();
    group.position.x = s.bay.col * 3;
    const body = new THREE.Mesh(scn.track(new THREE.BoxGeometry(1, 1, 1)), paint);
    const lamp = new THREE.Mesh(
      scn.track(new THREE.BoxGeometry(0.1, 0.1, 0.1)),
      scn.M(s.lightColor),
    );
    const ring = new THREE.Mesh(
      scn.track(new THREE.RingGeometry(1, 1.1)),
      scn.track(new THREE.MeshBasicMaterial()),
    );
    group.add(body, lamp, ring);
    // Two stations side by side (0 and 1) share the post between them.
    const post = { x: Math.floor(s.bay.col / 2), z: 0 };
    const other = scn.signPosts.find((p) => p.x === post.x);
    if (other == null) scn.signPosts.push(post);
    else scn.sharedSignPosts.push(other);
    return {
      group,
      ring,
      station: s,
      light: lamp.material,
      glow: null,
    } as unknown as StationObject;
  });
  installStations(scn);
  let stations = Array.from({ length: count }, (_, i) => ({
    id: `sta_${String(i)}`,
    bay: { col: i, row: 0 },
    lightColor: '#22c55e',
  })) as unknown as SceneStation[];
  const draw = (): void => {
    scn.layout = { lot: {}, stations, region: 'us', solar: [] } as unknown as SceneCtx['layout'];
    scn.screenScrolls.length = 0;
    scn.site.clear();
    const t = scn.beginBuild(palette);
    scn.placeStations(palette, t);
  };
  const change = (index: number, over: Partial<SceneStation>): void => {
    // Every update brings new objects with the same content, as a refetch does.
    stations = stations.map((s, i) => (i === index ? { ...s, ...over } : { ...s }));
  };
  return {
    scn,
    draw,
    change,
    made,
    sharedDispose,
    builds: () => vi.mocked(scn.buildModel).mock.calls.length,
    remove: (index: number) => {
      stations = stations.filter((_, i) => i !== index);
    },
  };
}

/** The triangles a merged scene draws, dropping the ones shrunk to nothing. */
function drawnVertices(site: THREE.Group): number {
  let n = 0;
  site.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || o.parent !== site) return;
    const p = (o.geometry as THREE.BufferGeometry).getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      if (p.getX(i) !== 0 || p.getY(i) !== 0 || p.getZ(i) !== 0) n++;
    }
  });
  return n;
}

describe('the stations from one build to the next', () => {
  it('builds only the station that changed and frees only what it owned', () => {
    const { scn, draw, change, made, sharedDispose, builds } = scene(6);
    draw();
    expect(builds()).toBe(6);
    const before = new Map([...scn.objects].map(([id, o]) => [id, o.group]));
    change(5, { lightColor: '#ef4444' });
    draw();
    expect(builds()).toBe(7);
    for (const [id, o] of scn.objects) {
      expect(o.group === before.get(id)).toBe(id !== 'sta_5');
      expect(o.group.parent).toBe(scn.site);
    }
    expect(made.map((m) => m.item.dispose.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 1, 0]);
    // What all stations share stays, also when the station that made it goes.
    change(0, { lightColor: '#ef4444' });
    draw();
    expect(sharedDispose).not.toHaveBeenCalled();
    scn.disposeBuild();
    expect(sharedDispose).toHaveBeenCalledTimes(1);
    expect(made.every((m) => m.item.dispose.mock.calls.length === 1)).toBe(true);
  });

  it('builds the station that used the sign post of a changed one too', () => {
    const { draw, change, made } = scene(4);
    draw();
    made.length = 0;
    change(0, { lightColor: '#ef4444' });
    draw();
    expect(made.map((m) => m.id)).toEqual(['sta_0', 'sta_1']);
    made.length = 0;
    // The one without a post of its own changes alone.
    change(3, { lightColor: '#ef4444' });
    draw();
    expect(made.map((m) => m.id)).toEqual(['sta_3']);
  });

  it('takes a removed station off the site and frees it', () => {
    const { scn, draw, remove, made, builds } = scene(3);
    draw();
    remove(2);
    draw();
    expect([...scn.objects.keys()]).toEqual(['sta_0', 'sta_1']);
    expect(scn.site.children).toHaveLength(2);
    expect(made[2]?.item.dispose).toHaveBeenCalledTimes(1);
    expect(builds()).toBe(3);
  });

  it('builds all of them for a new theme, logo or lot, and now and then to free old textures', () => {
    const { scn, draw, builds } = scene(2);
    draw();
    draw();
    expect(builds()).toBe(2);
    scn.theme = { dark: true } as SceneCtx['theme'];
    draw();
    expect(builds()).toBe(4);
    scn.logo = { width: 1, height: 1 } as SceneCtx['logo'];
    draw();
    expect(builds()).toBe(6);
    for (let i = 0; i < BUILD_ANEW_AFTER; i++) draw();
    expect(builds()).toBe(6);
    draw();
    expect(builds()).toBe(8);
  });
});

describe('merged stations', () => {
  it('takes a changed station out of the merged meshes, and merges again after a few', () => {
    const { scn, draw, change } = scene(20);
    draw();
    scn.mergeStations();
    // One mesh for the bodies, one for the lamps: 20 boxes of 36 vertices each.
    const meshes = scn.site.children.filter((o) => o instanceof THREE.Mesh);
    expect(meshes).toHaveLength(2);
    expect(drawnVertices(scn.site)).toBe(20 * 36 * 2);
    for (let i = 0; i < MAX_UNMERGED_STATIONS; i++) {
      change(i * 2 + 1, { lightColor: '#ef4444' });
      draw();
      scn.mergeStations();
      expect(drawnVertices(scn.site)).toBe((20 - i - 1) * 36 * 2);
      // It stands on its own, with its own parts.
      const own = scn.objects.get(`sta_${String(i * 2 + 1)}`)?.group;
      expect(own?.children).toHaveLength(3);
    }
    change(17, { lightColor: '#ef4444' });
    draw();
    scn.mergeStations();
    // All merged again: the bodies, the green lamps and the red ones.
    expect(scn.site.children.filter((o) => o instanceof THREE.Mesh)).toHaveLength(3);
    expect(drawnVertices(scn.site)).toBe(20 * 36 * 2);
    const bodies = scn.site.children.find((o) => o instanceof THREE.Mesh) as THREE.Mesh;
    const box = new THREE.Box3().setFromBufferAttribute(
      bodies.geometry.getAttribute('position') as THREE.BufferAttribute,
    );
    expect([box.min.x, box.max.x]).toEqual([-0.5, 57.5]);
  });

  it('writes each part at its place with its normals turned along', () => {
    const { scn, draw } = scene(1);
    draw();
    const obj = scn.objects.get('sta_0');
    if (obj == null) throw new Error('no station');
    obj.group.rotation.y = Math.PI / 2;
    obj.group.position.set(5, 0, 2);
    scn.mergeStations();
    const bodies = scn.site.children.find((o) => o instanceof THREE.Mesh) as THREE.Mesh;
    const expected = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
    expected.applyMatrix4(obj.group.matrixWorld);
    for (const name of ['position', 'normal', 'uv']) {
      const got = [...bodies.geometry.getAttribute(name).array];
      const want = [...expected.getAttribute(name).array];
      expect(got).toHaveLength(want.length);
      got.forEach((v, i) => {
        expect(v).toBeCloseTo(want[i] ?? NaN, 5);
      });
    }
  });
});
