// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The chargers of the styles an operator picks in the site layout designer
// that have a body of their own (`site-layout-charger-styles.ts`): wall box
// class units on a post, the socket outlet box on a facade, the lamppost
// charger and the generic DC bodies. Each draws its station's own connector
// types, EVSE plates, RFID pads, screen and glow the way the standard
// charger of its class does. The other styles draw through the standard
// chargers (`site-layout-scene-charger-model.ts`).

import * as THREE from 'three';
import { SURFACE_M } from './site-layout-cable-surface';
import {
  DC_CABLE_M,
  DC_HOLSTER,
  dcCoilPlace,
  dcHolsterCable,
  dcHookSpec,
} from './site-layout-charger-cables';
import { SCENE_COLORS } from './site-layout-colors';
import { CONNECTOR_SPECS, chargerCableDiameterM, holsterSlots } from './site-layout-connectors';
import { dcGuardParts } from './site-layout-dc-guards';
import { regionProfile } from './regions';
import { wallBoxOffset, type LogoPanelSpec } from './site-layout-grid';
import { WALL_BOX_BOTTOM_M, chargerModelTopM, markerY } from './site-layout-marker';
import { dcEvsePlate } from './regions/generic/site-layout-model-evse-plate';
import {
  AC_WALL_BOX,
  createAcWallBoxKit,
  wallBoxDisplay,
  wallBoxFrontZ,
  wallBoxHolsterMount,
  wallBoxRingReaders,
  wallBoxRings,
  type WallBoxSlot,
} from './regions/generic/site-layout-model-wall-box';
import { UNIT_PLATE } from './regions/generic/site-layout-model-unit-plate';
import { wallBoxCoilPlace, wallBoxHookSpec, wallBoxIdleCable } from './site-layout-wall-box-cable';
import {
  CHARGER_POST,
  chargerPostTopM,
  chargerPostWallZ,
  createChargerPostKit,
} from './site-layout-model-charger-post';
import { SOCKET_OUTLET, createSocketOutletKit } from './site-layout-model-socket-outlet';
import {
  LAMPPOST_CHARGER,
  createLamppostChargerKit,
  lamppostRfidAt,
  lamppostSocketAt,
} from './site-layout-model-lamppost-charger';
import { DC_DISPENSER_SLIM, createDcDispenserSlimKit } from './site-layout-model-dc-dispenser-slim';
import { DC_MULTI_STANDARD, createDcMultiStandardKit } from './site-layout-model-dc-multi-standard';
import { DC_HPC, createDcHpcKit } from './site-layout-model-dc-hpc';
import { DC_WALLBOX, createDcWallboxKit, dcWallboxTopM } from './site-layout-model-dc-wallbox';
import type { ChargerStyleId } from './site-layout-charger-styles';
import type { ChargerKit } from './regions/generic/site-layout-model-charger-parts';
import type { SceneSlice } from './site-layout-scene-context';
import {
  DC_HOLSTER_X,
  dcDispenserCableOf,
  slotInUse,
  slotKind,
} from './site-layout-scene-station-slots';
import type {
  Palette,
  SceneStation,
  StationMaterials,
  StationObject,
} from './site-layout-scene-types';

type StyledCtx = SceneSlice<
  | 'M'
  | 'addGlow'
  | 'addScreenMessage'
  | 'addRfidPad'
  | 'addRingReader'
  | 'addEvsePlate'
  | 'cable'
  | 'cableGround'
  | 'cableHook'
  | 'chargerKit'
  | 'chargerMaterials'
  | 'holsteredConnector'
  | 'layout'
  | 'logoPanel'
  | 'modelKit'
  | 'modelOf'
  | 'pipeBollard'
  | 'bowGuard'
  | 'socketRing',
  'styledChargerBody'
>;

type Body = { top: number; labelZ: number; glow: StationObject['glow'] };

/** A DC body of its own: its kit and where the screen, pad and top are. */
interface DcBody {
  key: string;
  model: string;
  kit: (
    glands: ReadonlyArray<{ side: -1 | 1; backM: number; cableDiameterM: number }>,
  ) => ChargerKit;
  frontZ: number;
  screen: { y: number; widthM: number; heightM: number };
  rfidY: number;
  topM: number;
}

const DC_BODIES: Readonly<Record<string, DcBody>> = {
  dc_dispenser_slim: {
    key: 'dc-slim',
    model: 'dc-dispenser',
    kit: createDcDispenserSlimKit,
    frontZ: DC_DISPENSER_SLIM.frontZ,
    screen: DC_DISPENSER_SLIM.screen,
    rfidY: DC_DISPENSER_SLIM.rfid.y,
    topM: DC_DISPENSER_SLIM.heightM,
  },
  dc_multi_standard: {
    key: 'dc-multi',
    model: 'dc-dispenser',
    kit: createDcMultiStandardKit,
    frontZ: DC_MULTI_STANDARD.frontZ,
    screen: DC_MULTI_STANDARD.screen,
    rfidY: DC_MULTI_STANDARD.rfid.y,
    topM: DC_MULTI_STANDARD.heightM,
  },
  dc_hpc: {
    key: 'dc-hpc',
    model: 'dc-dispenser',
    kit: createDcHpcKit,
    frontZ: DC_HPC.frontZ,
    screen: DC_HPC.screen,
    rfidY: DC_HPC.rfid.y,
    topM: DC_HPC.arm.tipYM,
  },
  dc_compact_wall: {
    key: 'dc-wallbox',
    model: 'dc-dispenser',
    kit: createDcWallboxKit,
    frontZ: DC_WALLBOX.frontZ,
    screen: DC_WALLBOX.screen,
    rfidY: DC_WALLBOX.rfid.y,
    topM: dcWallboxTopM(),
  },
};

/**
 * The company logo panel of each style with a body of its own, in the station frame, as
 * `CHARGER_LOGO_PANELS` puts
 * it on the standard chargers: on the back, the face without the screen,
 * connectors or card reader, its plate on the flat part with 2 cm or more
 * left on each side. Derived from each model's own size:
 * - DC bodies: the upper back inside the back door seam (slim, multi-standard)
 *   or the flat back under the crown (high power); the compact DC wall
 *   charger on the back of its stand's cross plate (the unit's back is on it).
 * - The slim and shared posts: the post's free back face (160 mm wide, 144 mm
 *   flat) at box height; the boxes hang on the front or the side faces.
 * - The lamppost charger: on the column above the charging unit, facing the
 *   kerb, where lamp column chargers carry the operator's column label (the
 *   unit front is full with the socket, light and pad).
 * The facade wall box with a socket keeps the wall box rule: no logo.
 */
const STYLE_LOGO_PANELS: Readonly<Partial<Record<ChargerStyleId, LogoPanelSpec>>> = (() => {
  const postBack = -CHARGER_POST.depthM / 2 - 0.008;
  const post: LogoPanelSpec = { width: 0.1, height: 0.26, x: 0, y: 1.1, z: postBack, facing: -1 };
  const lampY = 1.45;
  const lampR =
    LAMPPOST_CHARGER.baseRadiusM +
    (LAMPPOST_CHARGER.topRadiusM - LAMPPOST_CHARGER.baseRadiusM) *
      (lampY / LAMPPOST_CHARGER.heightM);
  const back = (frontZ: number, depthM: number): number => frontZ - depthM - 0.008;
  return {
    ac_slim_post: post,
    ac_slim_post_socket: post,
    ac_twin_post: post,
    ac_lamppost: { width: 0.09, height: 0.24, x: 0, y: lampY, z: lampR + 0.006, facing: 1 },
    dc_dispenser_slim: {
      width: 0.44,
      height: 0.34,
      x: 0,
      y: 1.5,
      z: back(DC_DISPENSER_SLIM.frontZ, DC_DISPENSER_SLIM.depthM),
      facing: -1,
    },
    dc_multi_standard: {
      width: 0.48,
      height: 0.36,
      x: 0,
      y: 1.42,
      z: back(DC_MULTI_STANDARD.frontZ, DC_MULTI_STANDARD.depthM),
      facing: -1,
    },
    dc_hpc: {
      width: 0.52,
      height: 0.4,
      x: 0,
      y: 1.75,
      z: back(DC_HPC.frontZ, DC_HPC.depthM),
      facing: -1,
    },
    dc_compact_wall: {
      width: 0.44,
      height: 0.34,
      x: 0,
      y: 1.2,
      z: back(DC_WALLBOX.frontZ, DC_WALLBOX.unit.depthM + 0.022),
      facing: -1,
    },
  };
})();

export function installStyledChargers(scn: StyledCtx): void {
  function wallBoxMaterials(
    m: StationMaterials,
  ): Record<Exclude<WallBoxSlot, 'light'>, THREE.Material> {
    return {
      body: m.shell,
      plate: m.accent,
      bezel: m.dark,
      screen: m.glass,
      metal: scn.M(SCENE_COLORS.chargerMetal, { roughness: 0.4, metalness: 0.45 }),
      rubber: m.rubber,
    };
  }

  /** A socket outlet of the station's first connector type at `at` in `parent`. */
  function socketOutlet(
    parent: THREE.Group,
    s: SceneStation,
    m: StationMaterials,
    at: readonly [number, number, number],
  ): void {
    const kind = slotKind(s, 0, 0);
    const outlet = scn.modelOf(
      scn.chargerKit(`socket-outlet:${kind}`, () => createSocketOutletKit(kind)),
      'socket-outlet',
      scn.chargerMaterials(m.shell, m.dark, m.accent, m.glass, m.light),
    );
    outlet.position.set(at[0], at[1], at[2]);
    parent.add(outlet);
  }

  /**
   * One one-port wall box of EVSE `evse` in `parent`, its back on the plane
   * `wallZ` and its bottom `bottomM` up: the box, its ring reader, and its
   * docked handle with the cable over its J hook, or a socket outlet.
   */
  function wallBoxUnit(
    parent: THREE.Group,
    s: SceneStation,
    m: StationMaterials,
    o: { evse: number; bottomM: number; wallZ: number; socket: boolean; plate: boolean },
  ): [number, number, number] {
    const kind = slotKind(s, o.evse, 0);
    const cableD = chargerCableDiameterM(kind, true);
    const box = new THREE.Group();
    box.position.z = o.wallZ;
    // A box of a two-EVSE station: its EVSE's number plate above it, and the box lit in that
    // EVSE's state like the plate, not in the station's.
    const lamp = o.plate
      ? scn.addEvsePlate(parent, s, o.evse, {
          at: [0, o.bottomM + AC_WALL_BOX.heightM + 0.05 + UNIT_PLATE.heightM / 2, o.wallZ + 0.006],
          turnY: 0,
        }).light
      : null;
    box.add(
      scn.modelOf(
        scn.modelKit(`wall-box:1:${String(cableD)}:${String(o.bottomM)}`, () =>
          createAcWallBoxKit(o.bottomM, cableD, 1),
        ),
        'ac-wall-box',
        { ...wallBoxMaterials(m), light: lamp ?? m.light },
      ),
    );
    if (lamp != null) {
      // Out of the station merge: its light animates with the EVSE's plate light.
      box.traverse((part) => {
        if (part instanceof THREE.Mesh && part.material === lamp) part.userData['evseLight'] = true;
      });
    }
    parent.add(box);
    for (const reader of wallBoxRingReaders(o.bottomM, 1))
      scn.addRingReader(parent, reader, o.wallZ);
    const dockY = AC_WALL_BOX.dock.centerFromBottomM;
    if (o.socket) {
      socketOutlet(parent, s, m, [0, o.bottomM + dockY, o.wallZ + wallBoxFrontZ(dockY) + 0.004]);
    } else {
      const plugged = slotInUse(s, o.evse, 0);
      const dock = wallBoxHolsterMount(o.bottomM, 1, 1);
      const entry = scn.holsteredConnector(
        parent,
        kind,
        { x: dock.mount.x, y: dock.mount.y, z: o.wallZ + dock.mount.z },
        dock.facing,
        plugged,
        dock.noseUp,
      );
      parent.add(
        scn.cableHook(wallBoxHookSpec(cableD), wallBoxCoilPlace(o.wallZ, cableD).mount, 0),
      );
      if (!plugged) {
        const idle = wallBoxIdleCable({
          wallZ: o.wallZ,
          boxBottomM: o.bottomM,
          cableDiameterM: cableD,
          dock: { lead: entry.lead, end: entry.end },
          sidewalkY: SURFACE_M.sidewalk,
          port: { ports: 1, side: 1 },
        });
        parent.add(
          scn.cable(
            idle.points.map((p) => [p[0], p[1], p[2]] as [number, number, number]),
            m.rubber,
            cableD / 2,
          ),
        );
      }
    }
    const ring = wallBoxRings(o.bottomM, 1)[0];
    return ring != null
      ? [ring.at[0], ring.at[1], o.wallZ + ring.at[2]]
      : [0, o.bottomM + AC_WALL_BOX.ring.centerFromBottomM, o.wallZ];
  }

  function ringGlow(parent: THREE.Group, s: SceneStation, at: [number, number, number]) {
    return scn.addGlow(
      parent,
      s,
      [
        {
          geometry: scn.socketRing(AC_WALL_BOX.ring.radiusM + 0.012),
          position: [at[0], at[1], at[2] + 0.002],
        },
      ],
      { size: 0.45, position: [at[0], at[1], at[2] + 0.014] },
    );
  }

  function screenOf(parent: THREE.Group, s: SceneStation, bottomM: number, wallZ: number): void {
    const display = wallBoxDisplay(bottomM);
    scn.addScreenMessage(parent, s, 'wallbox', [
      display.center[0],
      display.center[1],
      wallZ + display.center[2],
    ]);
  }

  /** The slim single post: one box on the post front, tethered or with a socket outlet. */
  function slimPost(g: THREE.Group, s: SceneStation, m: StationMaterials, socket: boolean): Body {
    g.add(
      scn.modelOf(
        scn.chargerKit(`charger-post:front:${socket ? 'socket' : 'cable'}`, () =>
          createChargerPostKit([0], !socket),
        ),
        'charger-post',
        scn.chargerMaterials(m.shell, m.dark, m.accent, m.glass, m.light),
      ),
    );
    const wallZ = chargerPostWallZ(false);
    const bottomM = CHARGER_POST.boxBottomM;
    screenOf(g, s, bottomM, wallZ);
    const ring = wallBoxUnit(g, s, m, { evse: 0, bottomM, wallZ, socket, plate: false });
    return { top: markerY(chargerPostTopM()), labelZ: 0, glow: ringGlow(g, s, ring) };
  }

  /** Two one-port boxes back to back on the post's side faces, EVSE 1 facing left, EVSE 2 right. */
  function twinPost(g: THREE.Group, s: SceneStation, m: StationMaterials): Body {
    const turns = [-Math.PI / 2, Math.PI / 2];
    g.add(
      scn.modelOf(
        scn.chargerKit('charger-post:twin', () => createChargerPostKit(turns)),
        'charger-post',
        scn.chargerMaterials(m.shell, m.dark, m.accent, m.glass, m.light),
      ),
    );
    const wallZ = chargerPostWallZ(true);
    const bottomM = CHARGER_POST.boxBottomM;
    let glow: StationObject['glow'] = null;
    turns.forEach((turn, evse) => {
      const side = new THREE.Group();
      side.rotation.y = turn;
      g.add(side);
      if (evse === 0) screenOf(side, s, bottomM, wallZ);
      const ring = wallBoxUnit(side, s, m, { evse, bottomM, wallZ, socket: false, plate: true });
      if (evse === 0) glow = ringGlow(side, s, ring);
    });
    return { top: markerY(chargerPostTopM()), labelZ: 0, glow };
  }

  /** The socket outlet box on the facade, where the tethered wall box hangs. */
  function facadeSocketBox(g: THREE.Group, s: SceneStation, m: StationMaterials): Body {
    const wallZ = wallBoxOffset();
    screenOf(g, s, WALL_BOX_BOTTOM_M, wallZ);
    const ring = wallBoxUnit(g, s, m, {
      evse: 0,
      bottomM: WALL_BOX_BOTTOM_M,
      wallZ,
      socket: true,
      plate: false,
    });
    return {
      top: markerY(chargerModelTopM('wall')),
      labelZ: wallZ + 0.2,
      glow: ringGlow(g, s, ring),
    };
  }

  /** The charger on a street light column, its socket outlet facing the spot. */
  function lamppost(g: THREE.Group, s: SceneStation, m: StationMaterials): Body {
    g.add(
      scn.modelOf(
        scn.chargerKit('lamppost-charger', createLamppostChargerKit),
        'lamppost-charger',
        scn.chargerMaterials(m.shell, m.dark, m.accent, m.glass, m.light),
      ),
    );
    const socket = lamppostSocketAt();
    socketOutlet(g, s, m, socket);
    scn.addRfidPad(g, lamppostRfidAt());
    const glow = scn.addGlow(
      g,
      s,
      [
        {
          geometry: scn.socketRing(SOCKET_OUTLET.housingRadiusM + 0.01),
          position: [socket[0], socket[1], socket[2] + 0.002],
        },
      ],
      { size: 0.45, position: [socket[0], socket[1], socket[2] + 0.014] },
    );
    // The marker floats over the charging unit, not the lamp head (derived).
    return {
      top: markerY(LAMPPOST_CHARGER.unit.bottomM + LAMPPOST_CHARGER.unit.heightM + 0.6),
      labelZ: 0,
      glow,
    };
  }

  /** A DC body of its own with the standard dispenser's holsters, hooks, cables, plates and bollards. */
  function dcStyled(g: THREE.Group, s: SceneStation, m: StationMaterials, body: DcBody): Body {
    const slots = holsterSlots(s.evseConnectors ?? [s.cables?.[0] ?? 1]);
    const glands = slots.map((h) => ({
      side: h.side,
      backM: h.backM,
      cableDiameterM: CONNECTOR_SPECS[slotKind(s, h.evse, h.connector)].cableDiameterM,
    }));
    const kit = scn.chargerKit(
      `${body.key}:${glands.map((h) => `${String(h.side)}${String(h.backM)}:${String(h.cableDiameterM)}`).join(',')}`,
      () => body.kit(glands),
    );
    g.add(
      scn.modelOf(
        kit,
        body.model,
        scn.chargerMaterials(m.shell, m.dark, m.accent, m.glass, m.light),
      ),
    );
    const sc = body.screen;
    const front = body.frontZ;
    const profile = regionProfile(scn.layout.region);
    scn.addScreenMessage(g, s, 'dc7in', [0, sc.y, front + 0.0225]);
    scn.addRfidPad(g, [0, body.rfidY, front + 0.01]);
    if ((s.evseConnectors?.length ?? 1) >= 2) {
      for (const evse of [0, 1]) {
        const own = slots.filter((h) => h.evse === evse);
        const side = own[0]?.side ?? (evse === 0 ? -1 : 1);
        scn.addEvsePlate(
          g,
          s,
          evse,
          dcEvsePlate(
            side,
            own.map((h) => h.backM),
          ),
        );
      }
    }
    const fw = sc.widthM + 0.1;
    const fh = sc.heightM + 0.1;
    const glow = scn.addGlow(
      g,
      s,
      [
        {
          geometry: new THREE.BoxGeometry(fw, 0.02, 0.01),
          position: [0, sc.y + fh / 2, front + 0.02],
        },
        {
          geometry: new THREE.BoxGeometry(fw, 0.02, 0.01),
          position: [0, sc.y - fh / 2, front + 0.02],
        },
        {
          geometry: new THREE.BoxGeometry(0.02, fh, 0.01),
          position: [-fw / 2, sc.y, front + 0.02],
        },
        { geometry: new THREE.BoxGeometry(0.02, fh, 0.01), position: [fw / 2, sc.y, front + 0.02] },
      ],
      { size: 0.8, position: [0, sc.y, front + 0.03] },
    );
    for (const slot of slots) {
      const { side, backM } = slot;
      const kind = slotKind(s, slot.evse, slot.connector);
      const plugged = slotInUse(s, slot.evse, slot.connector);
      scn.holsteredConnector(
        g,
        kind,
        // At the region's DC holster height (`RegionProfile.dcHolsterYM`).
        { x: side * DC_HOLSTER_X, y: profile.dcHolsterYM, z: DC_HOLSTER.z - backM },
        { x: side, z: 0 },
        plugged,
      );
      g.add(
        scn.cableHook(dcHookSpec(kind), dcCoilPlace(side, backM, kind).mount, (side * Math.PI) / 2),
      );
      if (!plugged) {
        g.add(
          scn.cable(
            dcHolsterCable(
              side,
              backM,
              kind,
              scn.cableGround ?? undefined,
              dcDispenserCableOf(s) ?? DC_CABLE_M,
            ).map((p) => [p[0], p[1], p[2]] as [number, number, number]),
            m.rubber,
            CONNECTOR_SPECS[kind].cableDiameterM / 2,
          ),
        );
      }
    }
    // Pipe bollards in the stall head (US), or the region's guard beside the
    // cabinet behind the stall head (`dcGuardParts`), as the standard DC dispenser.
    const behind = scn.layout.lot.dims.dcBehindStallHead ? profile.guard : null;
    for (const p of dcGuardParts(null, behind)) {
      g.add(p.kind === 'bow' ? scn.bowGuard(p.x, p.z, Math.PI / 2) : scn.pipeBollard(p.x, p.z));
    }
    return { top: markerY(body.topM), labelZ: 0, glow };
  }

  function styledChargerBody(
    g: THREE.Group,
    s: SceneStation,
    palette: Palette,
    m: StationMaterials,
  ): Body | null {
    const body = styledBody(g, s, m);
    const logo = s.style != null ? STYLE_LOGO_PANELS[s.style] : undefined;
    if (body != null && logo != null) g.add(scn.logoPanel(logo, palette));
    return body;
  }

  function styledBody(g: THREE.Group, s: SceneStation, m: StationMaterials): Body | null {
    switch (s.style) {
      case 'ac_slim_post':
        return slimPost(g, s, m, false);
      case 'ac_slim_post_socket':
        return slimPost(g, s, m, true);
      case 'ac_twin_post':
        return twinPost(g, s, m);
      case 'ac_wall_box_socket':
        return facadeSocketBox(g, s, m);
      case 'ac_lamppost':
        return lamppost(g, s, m);
      case 'dc_dispenser_slim':
      case 'dc_multi_standard':
      case 'dc_hpc':
      case 'dc_compact_wall': {
        const body = DC_BODIES[s.style];
        return body != null ? dcStyled(g, s, m, body) : null;
      }
      default:
        return null;
    }
  }
  scn.styledChargerBody = styledChargerBody;
}
