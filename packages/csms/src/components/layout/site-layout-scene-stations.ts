// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The stations of the 3D site scene from one build to the next: a station that
// did not change stays as it stands, only the others are built. A live status
// change or an edit then draws one charger again, not the whole site.

import type * as THREE from 'three';

import type { SceneSlice } from './site-layout-scene-context';
import { forgetEvsePlates } from './site-layout-scene-evse-plates';
import type { Point } from './site-layout-grid';
import type {
  Disposable,
  Palette,
  SceneStation,
  StationObject,
  Templates,
} from './site-layout-scene-types';

/**
 * After this many builds that kept stations, one build starts anew: textures
 * shared by their text (a tariff no station shows any more) are freed then.
 */
export const BUILD_ANEW_AFTER = 1000;

/** One station as it stands, with everything that belongs to it alone. */
interface PlacedStation {
  /** The station as data: any difference builds it again. */
  key: string;
  obj: StationObject;
  owned: Disposable[];
  scrolls: { texture: THREE.Texture; speed: number }[];
  chargeFlows: THREE.Texture[];
  virtualSign: THREE.Sprite | null;
  /** The sign posts it put up, and the ones of other stations it uses. */
  posts: Point[];
  sharedPosts: Point[];
}

type StationsCtx = SceneSlice<
  | 'buildModel'
  | 'disposeMerge'
  | 'handleTemplates'
  | 'layout'
  | 'logo'
  | 'objects'
  | 'screenScrolls'
  | 'chargeFlowTextures'
  | 'sharedSignPosts'
  | 'signPosts'
  | 'site'
  | 'templates'
  | 'theme'
  | 'unmergeStation'
  | 'virtualSprites',
  | 'beginBuild'
  | 'bollardMaterials'
  | 'bowGuardMaterials'
  | 'built'
  | 'chargerShared'
  | 'connectorMaterialSet'
  | 'disposeBuild'
  | 'haloTexture'
  | 'owner'
  | 'placeStations'
>;

export function installStations(scn: StationsCtx): void {
  const placed = new Map<string, PlacedStation>();
  // What every part but the stations owns: built again each time.
  let frame: Disposable[] = [];
  let common: { key: string; logo: unknown; templates: Templates } | null = null;
  let kept = 0;

  /** What every station is drawn with besides its own data: any difference builds all of them. */
  function commonKey(): string {
    const { lot, region, california, designed, solar } = scn.layout;
    return JSON.stringify([scn.theme, lot, region, california === true, designed != null, solar]);
  }

  function disposeAll(items: Disposable[]): void {
    for (const item of items) item.dispose();
    items.length = 0;
  }

  function disposeBuild(): void {
    scn.disposeMerge();
    for (const [id, p] of placed) {
      disposeAll(p.owned);
      forgetEvsePlates(scn, id);
    }
    placed.clear();
    disposeAll(frame);
    disposeAll(scn.built);
    scn.built = [];
    scn.owner = null;
    scn.haloTexture = null;
    scn.handleTemplates.clear();
    scn.connectorMaterialSet = null;
    scn.chargerShared = null;
    scn.bollardMaterials = null;
    scn.bowGuardMaterials = null;
    common = null;
    kept = 0;
  }
  scn.disposeBuild = disposeBuild;

  function beginBuild(palette: Palette): Templates {
    const key = commonKey();
    if (
      common == null ||
      common.key !== key ||
      common.logo !== scn.logo ||
      kept >= BUILD_ANEW_AFTER
    ) {
      disposeBuild();
      common = { key, logo: scn.logo, templates: scn.templates(palette) };
    } else {
      kept++;
      disposeAll(frame);
    }
    frame = [];
    scn.owner = frame;
    return common.templates;
  }
  scn.beginBuild = beginBuild;

  function drop(id: string, p: PlacedStation): void {
    scn.unmergeStation(id);
    forgetEvsePlates(scn, id);
    disposeAll(p.owned);
    placed.delete(id);
  }

  function build(s: SceneStation, key: string, palette: Palette, t: Templates): PlacedStation {
    const owned: Disposable[] = [];
    const at = [
      scn.screenScrolls.length,
      scn.chargeFlowTextures.length,
      scn.signPosts.length,
    ] as const;
    scn.sharedSignPosts.length = 0;
    const owner = scn.owner;
    scn.owner = owned;
    try {
      const obj = scn.buildModel(s, palette, t);
      return {
        key,
        obj,
        owned,
        scrolls: scn.screenScrolls.slice(at[0]),
        chargeFlows: scn.chargeFlowTextures.slice(at[1]),
        virtualSign: scn.virtualSprites.get(s.id) ?? null,
        posts: scn.signPosts.slice(at[2]),
        sharedPosts: [...scn.sharedSignPosts],
      };
    } finally {
      scn.owner = owner;
    }
  }

  function placeStations(palette: Palette, t: Templates): void {
    const { stations } = scn.layout;
    const keys = new Map(stations.map((s) => [s.id, JSON.stringify(s)]));
    const gonePosts = new Set<Point>();
    for (const [id, p] of [...placed]) {
      if (keys.get(id) === p.key) continue;
      for (const post of p.posts) gonePosts.add(post);
      drop(id, p);
    }
    // A station that used the sign post of one built again puts up its own, or finds the new one.
    for (const [id, p] of [...placed]) {
      if (p.sharedPosts.some((post) => gonePosts.has(post))) drop(id, p);
    }
    scn.objects.clear();
    scn.signPosts.length = 0;
    for (const p of placed.values()) scn.signPosts.push(...p.posts);
    for (const s of stations) {
      let p = placed.get(s.id);
      if (p == null) {
        p = build(s, keys.get(s.id) ?? '', palette, t);
        placed.set(s.id, p);
      } else {
        scn.screenScrolls.push(...p.scrolls);
        scn.chargeFlowTextures.push(...p.chargeFlows);
        if (p.virtualSign != null) scn.virtualSprites.set(s.id, p.virtualSign);
      }
      scn.site.add(p.obj.group);
      scn.objects.set(s.id, p.obj);
    }
  }
  scn.placeStations = placeStations;
}
