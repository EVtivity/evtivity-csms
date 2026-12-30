// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The site's Local Controllers in the 3D scene (site layout designer): each in the style picked
// for it, by default the
// wall enclosure beside the first switchboard (on a strut frame on the
// equipment pad, or on the facade beside a wall panelboard), else beside
// the first transformer, else on free ground near the first DC charger
// (`controllerPlace`). The other
// styles: an enclosure on its own post, a small outdoor cabinet, a window
// in the switchboard door with the modules behind it, or only the antenna
// on the host charger's roof.

import * as THREE from 'three';
import { STATUS_COLORS } from '@evtivity/lib/charger-status';
import type { Point } from '@evtivity/lib/site-layout-design';
import { EQUIPMENT_HALF_M } from './designer/footprints';
import { controllerPlace } from './site-layout-controller-place';
import { SCENE_COLORS } from './site-layout-colors';
import { stateLight } from './site-layout-daylight';
import type { ControllerStyleId } from './site-layout-charger-styles';
import {
  CONTROLLER_ENCLOSURE,
  createControllerEnclosureKit,
  createControllerPostKit,
  createControllerStrutFrameKit,
  type ControllerSlot,
} from './site-layout-model-controller-enclosure';
import { createControllerCabinetKit } from './site-layout-model-controller-cabinet';
import {
  createControllerAntennaKit,
  createControllerWindowKit,
} from './site-layout-model-controller-din';
import { OUTDOOR_SWITCHBOARD } from './regions/us/site-layout-model-switchboard';
import type { ModelKit } from './site-layout-model-kit';
import type { SceneSlice } from './site-layout-scene-context';
import type { Palette, ScenePanel, SceneStation } from './site-layout-scene-types';

type ControllersCtx = SceneSlice<
  'layout' | 'M' | 'modelKit' | 'modelOf' | 'objects' | 'poseOf' | 'site' | 'track',
  'buildControllers'
>;

/** Where a controller stands beside its host, in the host's frame (derived spacing). */
const BESIDE_SWITCHBOARD_M = OUTDOOR_SWITCHBOARD.pad.widthM / 2 + 0.4;
const BESIDE_WALL_PANEL_M = 0.6;
/** A wall box keeps this much wall on each side of its middle: its cable hangs there on a hook. */
const WALL_BOX_CABLE_M = 1.2;
const BESIDE_TRANSFORMER_M = 2.2;
const BESIDE_CHARGER_M = 1.6;
/** Half the ground of a charger: a DC pad's 1.6 m (`CHARGER_PAD`). */
const CHARGER_HALF_M = 0.8;
/** A second controller stands this much further along (derived: a frame pad and a gap). */
const NEXT_CONTROLLER_M = 0.9;
/** The post and the cabinet stand this much further out than the frame. */
const POST_OUT_M = 0.5;

interface Spot {
  x: number;
  z: number;
  turn: number;
  wall: boolean;
  /** How far the post and the cabinet stand out from it (`POST_OUT_M` beside other equipment). */
  outM: number;
}

/** A point `along` meters along a host's own x, turned with it. */
function along(x: number, z: number, turn: number, d: number): { x: number; z: number } {
  return { x: x + d * Math.cos(turn), z: z - d * Math.sin(turn) };
}

/** The station frame's site position and turn (a free station's own, else its group's). */
function stationSpot(group: THREE.Object3D): { x: number; z: number; turn: number } {
  return { x: group.position.x, z: group.position.z, turn: group.rotation.y };
}

export function controllerMaterials(
  scn: Pick<ControllersCtx, 'M' | 'track'>,
  palette: Palette,
): Record<ControllerSlot, THREE.Material> {
  return {
    body: scn.M(palette.battery, { roughness: 0.55 }),
    door: scn.M(palette.battery, { roughness: 0.5 }),
    trim: scn.M(SCENE_COLORS.dark1, { roughness: 0.6 }),
    metal: scn.M(SCENE_COLORS.signPost, { roughness: 0.45, metalness: 0.25 }),
    rubber: scn.M(SCENE_COLORS.rubber, { roughness: 0.9 }),
    light: scn.track(stateLight(STATUS_COLORS.available)),
    concrete: scn.M(palette.concrete, { roughness: 0.95, surface: 'concrete' }),
  };
}

export function installControllers(scn: ControllersCtx): void {
  // The controllers of this build that found their own ground (`controllerPlace`).
  let placed: Array<Point & { halfM: number }> = [];
  /** The default spot of the `i`-th controller beside the site's power equipment. */
  function spotOf(i: number): Spot | null {
    const panels: readonly ScenePanel[] = scn.layout.panels;
    const board = panels.find((p) => p.model === 'switchboard');
    if (board != null) {
      const at = along(board.x, board.z, board.turn, BESIDE_SWITCHBOARD_M + i * NEXT_CONTROLLER_M);
      return { ...at, turn: board.turn, wall: false, outM: POST_OUT_M };
    }
    const wall = panels.find((p) => p.model === 'wall');
    if (wall != null) {
      const beside = (side: 1 | -1): Point =>
        along(wall.x, wall.z, wall.turn, side * (BESIDE_WALL_PANEL_M + i * NEXT_CONTROLLER_M));
      // The first wall box hangs right of the panelboard: its cable would lie over the enclosure.
      const at =
        byWallBox(beside(1), wall.turn) && !byWallBox(beside(-1), wall.turn)
          ? beside(-1)
          : beside(1);
      return { ...at, turn: wall.turn, wall: true, outM: POST_OUT_M };
    }
    const tr = scn.layout.transformers[0];
    if (tr != null) {
      return {
        x: tr.x + BESIDE_TRANSFORMER_M + i * NEXT_CONTROLLER_M,
        z: tr.z,
        turn: 0,
        wall: false,
        outM: POST_OUT_M,
      };
    }
    const host = hostStation();
    const group = host != null ? scn.objects.get(host.id)?.group : undefined;
    if (group == null) return null;
    const s = stationSpot(group);
    const { batteries, designed } = scn.layout;
    const at = controllerPlace(
      s,
      s.turn,
      BESIDE_CHARGER_M,
      designed?.allElements ?? designed?.elements ?? [],
      [
        ...scn.layout.stations.map((c) => ({ ...scn.poseOf(c).point, halfM: CHARGER_HALF_M })),
        ...batteries.map((battery) => ({ x: battery.x, z: battery.z, halfM: EQUIPMENT_HALF_M })),
        ...placed,
      ],
    );
    placed.push({ ...at, halfM: NEXT_CONTROLLER_M / 2 });
    return { ...at, turn: s.turn, wall: false, outM: 0 };
  }

  /** Whether a wall box and its hanging cables take this place on a wall turned by `turn`. */
  function byWallBox(at: Point, turn: number): boolean {
    return scn.layout.stations.some((c) => {
      if (!c.wall) return false;
      // The point of a wall box is its spot in front of the wall: only the way along the wall counts.
      const { point } = scn.poseOf(c);
      const alongM = (point.x - at.x) * Math.cos(turn) - (point.z - at.z) * Math.sin(turn);
      return Math.abs(alongM) < WALL_BOX_CABLE_M;
    });
  }

  /** The charger a built-in controller sits in: the first DC charger, else the first one. */
  function hostStation(): SceneStation | undefined {
    return scn.layout.stations.find((s) => s.kind === 'dc') ?? scn.layout.stations[0];
  }

  function kit(key: string, make: () => ModelKit<ControllerSlot>): ModelKit<ControllerSlot> {
    return scn.modelKit(key, make);
  }

  function buildControllers(palette: Palette): void {
    placed = [];
    const list = scn.layout.controllers ?? [];
    const m = controllerMaterials(scn, palette);
    list.forEach((c, i) => {
      const g = buildOne(c.style, i, palette, m);
      if (g == null) return;
      g.traverse((o) => {
        o.userData['controllerId'] = c.id;
      });
      scn.site.add(g);
    });
  }

  function buildOne(
    style: ControllerStyleId,
    i: number,
    palette: Palette,
    m: Record<ControllerSlot, THREE.Material>,
  ): THREE.Group | null {
    if (style === 'in_charger') {
      const host = hostStation();
      const group = host != null ? scn.objects.get(host.id)?.group : undefined;
      if (group == null) return null;
      group.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(group);
      if (box.isEmpty()) return null;
      // On the top of the charger, at its middle (the parts are inside).
      const local = scn.site.worldToLocal(box.getCenter(new THREE.Vector3()));
      const top = scn.site.worldToLocal(new THREE.Vector3(0, box.max.y, 0)).y;
      const g = scn.modelOf(kit('controller-antenna', createControllerAntennaKit), 'controller', m);
      g.position.set(local.x, Math.min(top, 3), local.z);
      return g;
    }
    const spot = spotOf(i);
    if (spot == null) return null;
    const g = new THREE.Group();
    g.position.set(spot.x, 0, spot.z);
    g.rotation.y = spot.turn;
    const e = CONTROLLER_ENCLOSURE;
    switch (style) {
      case 'wall_enclosure': {
        const bottom = spot.wall ? e.bottomOnFacadeM : e.bottomOnFrameM;
        if (!spot.wall) {
          g.add(
            scn.modelOf(kit('controller-strut', createControllerStrutFrameKit), 'controller', m),
          );
        }
        const box = scn.modelOf(
          kit(`controller-enclosure:${String(bottom)}`, () => createControllerEnclosureKit(bottom)),
          'controller',
          m,
        );
        box.position.z = spot.wall ? 0 : 0.01;
        g.add(box);
        return g;
      }
      case 'post_enclosure': {
        const out = new THREE.Group();
        out.position.z = spot.outM;
        out.add(scn.modelOf(kit('controller-post', createControllerPostKit), 'controller', m));
        out.add(
          scn.modelOf(
            kit(`controller-enclosure:${String(e.bottomOnFrameM)}`, () =>
              createControllerEnclosureKit(e.bottomOnFrameM),
            ),
            'controller',
            m,
          ),
        );
        g.add(out);
        return g;
      }
      case 'outdoor_cabinet': {
        const cab = scn.modelOf(
          kit('controller-cabinet', createControllerCabinetKit),
          'controller',
          m,
        );
        cab.position.z = spot.outM;
        g.add(cab);
        return g;
      }
      case 'in_switchboard': {
        // In the switchboard itself: back at its middle, the window on its right door.
        const board = scn.layout.panels.find((p) => p.model === 'switchboard');
        if (board == null) {
          // No switchboard on this site: the module stands in the outdoor cabinet instead.
          return buildOne('outdoor_cabinet', i, palette, m);
        }
        const s = OUTDOOR_SWITCHBOARD;
        const w = new THREE.Group();
        w.position.set(board.x, 0, board.z);
        w.rotation.y = board.turn;
        const win = scn.modelOf(
          kit('controller-window', createControllerWindowKit),
          'controller',
          m,
        );
        win.position.set(
          s.widthM / 3,
          s.pad.heightM + s.baseM + s.bodyHeightM * 0.7,
          s.depthM / 2 + 0.018,
        );
        w.add(win);
        const ant = scn.modelOf(
          kit('controller-antenna', createControllerAntennaKit),
          'controller',
          m,
        );
        ant.position.set(
          s.widthM / 3,
          s.pad.heightM + s.baseM + s.bodyHeightM + s.roof.riseM + 0.02,
          0,
        );
        w.add(ant);
        return w;
      }
      default:
        return null;
    }
  }
  scn.buildControllers = buildControllers;
}
