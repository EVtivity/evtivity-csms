// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The charger itself in the 3D site scene: the body of its model, every
// holster with its handle, the J cable hooks and each idle cable from its
// gland over its hook into the handle. The station model adds the pad,
// signs, props and readers around it; the 2D card pictures build it alone
// (`buildIdleChargerModel`).

import { createCaneRailKit } from './regions/de/site-layout-model-cane-rail';
import {
  acPedestalUnitPlate,
  dcDispenserUnitPlate,
  wallBoxUnitPlate,
} from './regions/generic/site-layout-model-unit-plate';
import { SPLIT_SYSTEM } from '@evtivity/lib/site-layout';
import * as THREE from 'three';
import { SURFACE_M } from './site-layout-cable-surface';
import {
  DC_HOLSTER,
  acCoilPlace,
  acHookSpec,
  acHolsterCable,
  dcCoilPlace,
  dcHookSpec,
  dcHolsterCable,
  DC_CABLE_M,
} from './site-layout-charger-cables';
import { SCENE_COLORS } from './site-layout-colors';
import { stateLight } from './site-layout-daylight';
import { CONNECTOR_SPECS, chargerCableDiameterM, holsterSlots } from './site-layout-connectors';
import { dcGuardParts } from './site-layout-dc-guards';
import { lotDimensions, regionProfile } from './regions';
import type { SiteRegion } from '@evtivity/lib/site-region';
import { wallBoxOffset } from './site-layout-grid';
import { WALL_BOX_BOTTOM_M, chargerModelTopM, markerY } from './site-layout-marker';
import {
  AC_PEDESTAL,
  acGlandX,
  acLensAt,
  acLensGeometry,
  acRfidPads,
  createAcPedestalKit,
} from './regions/generic/site-layout-model-ac-pedestal';
import { createCurbPostKit } from './regions/generic/site-layout-model-curb-post';
import {
  PEDESTAL_RETRACTOR,
  createPedestalRetractorKit,
} from './site-layout-model-pedestal-retractor';
import {
  AC_SOCKET_PEDESTAL,
  SOCKET_FLANGE_R_M,
  createAcSocketPedestalKit,
  socketEvsePlate,
  socketLabelAt,
  socketLensAt,
  socketLensGeometry,
  socketMount,
  socketPedestalUnitPlate,
  socketRfidPads,
} from './regions/eu/site-layout-model-ac-socket-pedestal';
import { EN17186_LABEL, holsterLabelMount } from './regions/eu/site-layout-model-en17186-label';
import { socketPlug, socketPlugAt } from './site-layout-socket-cable';
import {
  createSocketWallBoxKit,
  socketWallBoxBottomM,
  socketWallBoxLabelAt,
  socketWallBoxMount,
} from './regions/eu/site-layout-model-socket-wall-box';
import {
  DC_DISPENSER,
  dcRfidPad,
  DC_SIDE_X,
  createDcDispenserKit,
} from './regions/generic/site-layout-model-dc-dispenser';
import {
  SATELLITE_RFID_PAD,
  createSplitSatelliteKit,
} from './regions/generic/site-layout-model-split-satellite';
import {
  SATELLITE_SIDE_X,
  satelliteCoilPlace,
  satelliteGland,
  satelliteHookSpec,
  satelliteHolster,
  satelliteHolsterCable,
  satelliteSurface,
} from './site-layout-satellite-cables';
import {
  AC_WALL_BOX,
  createAcWallBoxKit,
  wallBoxDisplay,
  wallBoxHolsterMount,
  wallBoxLabelAt,
  wallBoxRingReaders,
  wallBoxRingGeometry,
  wallBoxRings,
  wallBoxWidth,
  type WallBoxPorts,
} from './regions/generic/site-layout-model-wall-box';
import { wallBoxCoilPlace, wallBoxHookSpec, wallBoxIdleCable } from './site-layout-wall-box-cable';

import type { SceneCtx, SceneSlice } from './site-layout-scene-context';
import {
  AC_HOLSTER_X,
  AC_HOLSTER_Y,
  DC_HOLSTER_X,
  dcDispenserCableOf,
  slotInUse,
  satelliteHolsters,
  slotKind,
  socketPorts,
} from './site-layout-scene-station-slots';
import { type Palette, type SceneStation, type StationObject } from './site-layout-scene-types';

import { STATUS_COLORS } from '@/lib/chart-theme';
import type { ConnectorKind } from './site-layout-connectors';
import { installCables } from './site-layout-scene-cables';
import { installConnectors } from './site-layout-scene-connectors';
import { installDressing } from './site-layout-scene-dressing';
import { installKit } from './site-layout-scene-kit';
import { installLargeChargers } from './site-layout-scene-large-chargers';
import { installRfidPads } from './site-layout-scene-rfid';
import { installConnectorLabels } from './site-layout-scene-connector-labels';
import { installBillingDisplays } from './site-layout-scene-billing-displays';
import {
  dcEichrechtAt,
  satelliteEichrechtAt,
  socketEichrechtAt,
  wallBoxEichrechtAt,
} from './regions/de/site-layout-model-eichrecht-display';
import {
  dcPriceDisplayAt,
  satellitePriceDisplayAt,
  showsPriceDisplay,
} from './regions/eu/site-layout-model-price-display';
import { installEvsePlates } from './site-layout-scene-evse-plates';
import { installStyledChargers } from './site-layout-scene-styled-chargers';
import {
  SATELLITE_EVSE_PLATE,
  acEvsePlate,
  dcEvsePlate,
  wallBoxEvsePlate,
  type EvsePlateMount,
} from './regions/generic/site-layout-model-evse-plate';
import type { StationMaterials } from './site-layout-scene-types';
import { ENGLISH_SIGN_TEXTS } from './regions/us/site-layout-sign-faces';
import {
  chargerStyle,
  parseStyleThumbnail,
  type StyleThumbnailModel,
} from './site-layout-charger-styles';

type ChargerModelCtx = SceneSlice<
  | 'M'
  | 'addGlow'
  | 'addScreenMessage'
  | 'addRfidPad'
  | 'addRingReader'
  | 'addEvsePlate'
  | 'addUnitPlate'
  | 'addEvsePortLight'
  | 'addConnectorLabel'
  | 'addPriceDisplay'
  | 'addEichrechtDisplays'
  | 'connectorHandle'
  | 'buildLargeCharger'
  | 'cable'
  | 'cableGround'
  | 'cableHook'
  | 'chargerKit'
  | 'chargerMaterials'
  | 'holsteredConnector'
  | 'layout'
  | 'marker'
  | 'modelKit'
  | 'modelOf'
  | 'pipeBollard'
  | 'bowGuard'
  | 'socketRing'
  | 'styledChargerBody',
  'chargerBody'
>;

/** A plate mount of the wall box frame moved out to the facade face `wallZ`. */
function withWallZ(mount: EvsePlateMount, wallZ: number): EvsePlateMount {
  return { at: [mount.at[0], mount.at[1], wallZ + mount.at[2]], turnY: mount.turnY };
}

export function installChargerModel(scn: ChargerModelCtx): void {
  // The guards of a DC charger: pipe bollards in its stall head (US), or the
  // region's guard beside it behind the stall head (dcGuardParts).
  function addDcGuards(g: THREE.Group, dispensers: readonly number[] | null): void {
    const behind = scn.layout.lot.dims.dcBehindStallHead
      ? regionProfile(scn.layout.region).guard
      : null;
    for (const p of dcGuardParts(dispensers, behind)) {
      g.add(p.kind === 'bow' ? scn.bowGuard(p.x, p.z, Math.PI / 2) : scn.pipeBollard(p.x, p.z));
    }
  }
  // The socket pedestal (regions/eu/site-layout-model-ac-socket-pedestal.ts): its
  // body, a socket-outlet per port with its EN 17186 label, the plug of a car's
  // cable in its socket; no holster, hook or cable of its own.
  function socketPedestalBody(
    g: THREE.Group,
    s: SceneStation,
    ports: 1 | 2,
    m: StationMaterials,
  ): { top: number; glow: StationObject['glow'] } {
    const a = AC_SOCKET_PEDESTAL;
    g.add(
      scn.modelOf(
        scn.chargerKit(`ac-socket:${String(ports)}`, () => createAcSocketPedestalKit(ports)),
        'ac-socket-pedestal',
        scn.chargerMaterials(m.shell, m.dark, m.accent, m.glass, m.light),
      ),
    );
    scn.addScreenMessage(g, s, 'ac57in', [0, a.screen.y, a.frontZ + 0.0145]);
    if (s.unitPlate != null) scn.addUnitPlate(g, s, socketPedestalUnitPlate());
    for (const at of socketRfidPads(ports)) scn.addRfidPad(g, at);
    scn.addEichrechtDisplays(g, socketEichrechtAt(ports));
    if (ports === 2) {
      const lenses = socketLensAt(2);
      for (const evse of [0, 1]) {
        const { light: lamp } = scn.addEvsePlate(g, s, evse, socketEvsePlate(evse === 0 ? -1 : 1));
        const at = lenses[evse];
        if (at != null) scn.addEvsePortLight(g, lamp, socketLensGeometry(), at);
      }
    }
    for (let evse = 0; evse < ports; evse += 1) {
      scn.addConnectorLabel(
        g,
        'type2',
        'socket',
        socketLabelAt(ports, evse, EN17186_LABEL.heightM),
      );
      // The plug of the driver's cable in the socket while the EVSE's car is plugged in.
      if (slotInUse(s, evse, 0)) {
        const plug = socketPlug(ports, evse);
        const h = scn.connectorHandle('type2');
        h.position.set(plug.at.x, plug.at.y, plug.at.z);
        h.rotation.set(plug.tilt, plug.yaw, 0, 'YXZ');
        g.add(h);
      }
    }
    // The charging glow: a ring on the rim of the first port's socket flange.
    const first = socketMount(ports, 0);
    const glow = scn.addGlow(
      g,
      s,
      [
        {
          geometry: scn.socketRing(SOCKET_FLANGE_R_M - 0.006),
          position: [first[0], a.socketY, a.frontZ + 0.012],
        },
      ],
      { size: 0.55, position: [first[0], a.socketY, a.frontZ + 0.03] },
    );
    return { top: markerY(a.heightM), glow };
  }
  function chargerBody(
    g: THREE.Group,
    s: SceneStation,
    palette: Palette,
    m: StationMaterials,
  ): { top: number; labelZ: number; glow: StationObject['glow'] } {
    // A designer style with a body of its own draws itself.
    const styled = scn.styledChargerBody(g, s, palette, m);
    if (styled != null) return styled;
    const { shell, dark, rubber, glass, light, accent } = m;
    const dc = s.kind === 'dc';
    const wall = s.wall && !dc;
    const large = s.charger != null && s.charger !== 'standard' ? s.charger : null;
    let top: number;
    let labelZ = 0;
    let glow: StationObject['glow'] = null;
    // The wall box hangs on the facade behind its spot.
    const w = wallBoxOffset();
    // A German or EU AC charger with Type 2 socket-outlets (`socketPorts`).
    const sockets = large == null ? socketPorts(s, scn.layout.region) : null;
    if (large != null) {
      const built = scn.buildLargeCharger(g, s, large, palette, {
        shell,
        dark,
        rubber,
        glass,
        light,
        accent,
      });
      top = built.top;
      glow = built.glow;
    } else if (wall) {
      // The wall box on the facade (site-layout-model-wall-box.ts), its back on the wall:
      // one port, or two side by side (CHARGER_PORT_LIMITS.ac: at most two).
      const wallPorts: WallBoxPorts = Math.min(2, s.evseConnectors?.length ?? 1) === 2 ? 2 : 1;
      const wallCable = chargerCableDiameterM(slotKind(s, 0, 0), true);
      const wb = AC_WALL_BOX;
      // A German or EU socket wall box hangs higher, its socket and ring reader in the
      // region's reach range above the sidewalk (`socketWallBoxBottomM`).
      const bottom =
        sockets != null
          ? socketWallBoxBottomM(
              wallPorts,
              regionProfile(scn.layout.region).readerReachM,
              SURFACE_M.sidewalk,
            )
          : WALL_BOX_BOTTOM_M;
      const box3 = new THREE.Group();
      box3.position.z = w;
      box3.add(
        scn.modelOf(
          sockets != null
            ? scn.modelKit(`socket-wall-box:${String(wallPorts)}:${String(bottom)}`, () =>
                createSocketWallBoxKit(bottom, wallPorts),
              )
            : scn.modelKit(`wall-box:${String(wallPorts)}:${String(wallCable)}`, () =>
                createAcWallBoxKit(WALL_BOX_BOTTOM_M, wallCable, wallPorts),
              ),
          sockets != null ? 'ac-socket-wall-box' : 'ac-wall-box',
          {
            body: shell,
            plate: accent,
            bezel: dark,
            screen: glass,
            light,
            metal: scn.M(SCENE_COLORS.chargerMetal, { roughness: 0.4, metalness: 0.45 }),
            rubber,
          },
        ),
      );
      g.add(box3);
      // A German wall box: the cane rail under it (DIN 18040-1 4.5.4, `RegionProfile.caneRailUnderWallBox`).
      if (regionProfile(scn.layout.region).caneRailUnderWallBox) {
        const length = wallBoxWidth(wallPorts) + 2 * wb.plate.marginM;
        const rail = scn.modelOf(
          scn.modelKit(`cane-rail:${String(length)}`, () => createCaneRailKit(length)),
          'cane-rail',
          {
            coat: scn.M(SCENE_COLORS.bollard, { roughness: 0.45, metalness: 0.1 }),
            stripe: scn.M(SCENE_COLORS.warningInk, { roughness: 0.5 }),
          },
        );
        rail.position.set(0, SURFACE_M.sidewalk, w);
        g.add(rail);
      }
      const display = wallBoxDisplay(bottom);
      scn.addScreenMessage(g, s, 'wallbox', [
        display.center[0],
        display.center[1],
        w + display.center[2],
      ]);
      // The ring is the reader: each port's status ring holds its RFID reader,
      // the tap pictogram inside it and the tap line under it (no separate pad).
      for (const reader of wallBoxRingReaders(bottom, wallPorts)) {
        scn.addRingReader(g, reader, w);
      }
      // Each port: its dock on the front, its connector seated unless plugged into the car;
      // two ports also get their number plate and their own status ring in their EVSE's state.
      const rings = wallBoxRings(bottom, wallPorts);
      for (const evse of wallPorts === 2 ? [0, 1] : [0]) {
        const side: -1 | 1 = wallPorts === 2 ? (evse === 0 ? -1 : 1) : 1;
        const port = { ports: wallPorts, side };
        const kind = slotKind(s, evse, 0);
        const cableD = chargerCableDiameterM(kind, true);
        const plugged = slotInUse(s, evse, 0);
        if (wallPorts === 2) {
          const { light: lamp } = scn.addEvsePlate(
            g,
            s,
            evse,
            withWallZ(wallBoxEvsePlate(bottom, side), w),
          );
          const ring = rings[evse];
          if (ring != null) {
            scn.addEvsePortLight(
              g,
              lamp,
              wallBoxRingGeometry(),
              [ring.at[0], ring.at[1], w + ring.at[2]],
              ring.tiltX,
            );
          }
        }
        if (sockets != null) {
          // A socket per port, its EN 17186 label beside it, the plug of the driver's
          // cable in it while the EVSE's car is plugged in (no dock, hook or cable).
          const label = socketWallBoxLabelAt(bottom, wallPorts, evse, EN17186_LABEL.widthM);
          scn.addConnectorLabel(
            g,
            'type2',
            'socket',
            [label.at[0], label.at[1], w + label.at[2]],
            0,
            label.tiltX,
          );
          if (plugged) {
            const [mx, my, mz] = socketWallBoxMount(bottom, wallPorts, evse);
            const plug = socketPlugAt([mx, my, w + mz]);
            const h = scn.connectorHandle('type2');
            h.position.set(plug.at.x, plug.at.y, plug.at.z);
            h.rotation.set(plug.tilt, plug.yaw, 0, 'YXZ');
            g.add(h);
          }
          continue;
        }
        // The handle docks angled down along the face (`wallBoxHolsterMount`).
        const dock = wallBoxHolsterMount(bottom, wallPorts, side);
        const entry = scn.holsteredConnector(
          g,
          kind,
          { x: dock.mount.x, y: dock.mount.y, z: w + dock.mount.z },
          dock.facing,
          plugged,
          dock.noseUp,
        );
        // Its EN 17186 label on the fascia over the dock (German and EU sites).
        const label = wallBoxLabelAt(bottom, wallPorts, side);
        scn.addConnectorLabel(
          g,
          kind,
          'vehicle-connector',
          [label.at[0], label.at[1], w + label.at[2]],
          0,
          label.tiltX,
        );
        // The port's J hook beside the box on its side (site-layout-model-cable-hook.ts).
        g.add(scn.cableHook(wallBoxHookSpec(cableD), wallBoxCoilPlace(w, cableD, port).mount, 0));
        // Its cable out of its gland under the box, coiled over its hook, into its docked handle.
        if (!plugged) {
          const idle = wallBoxIdleCable({
            wallZ: w,
            boxBottomM: bottom,
            cableDiameterM: cableD,
            dock: { lead: entry.lead, end: entry.end },
            sidewalkY: SURFACE_M.sidewalk,
            port,
          });
          g.add(
            scn.cable(
              idle.points.map((p) => [p[0], p[1], p[2]] as [number, number, number]),
              rubber,
              cableD / 2,
            ),
          );
        }
      }
      // The charging glow: a ring around the (first port's) status light ring.
      const glowRing = rings[0];
      const ringAt: [number, number, number] =
        glowRing != null
          ? [glowRing.at[0], glowRing.at[1], w + glowRing.at[2]]
          : [0, bottom + wb.ring.centerFromBottomM, w];
      glow = scn.addGlow(
        g,
        s,
        [
          {
            geometry: scn.socketRing(wb.ring.radiusM + 0.012),
            position: [ringAt[0], ringAt[1], ringAt[2] + 0.002],
          },
        ],
        { size: 0.45, position: [ringAt[0], ringAt[1], ringAt[2] + 0.014] },
      );
      // A unit charger's box number on the facade above the box.
      if (s.unitPlate != null) scn.addUnitPlate(g, s, wallBoxUnitPlate(bottom, w));
      // Each port's Eichrecht display and public key label on the facade beside the box (DE).
      scn.addEichrechtDisplays(g, wallBoxEichrechtAt(wallPorts, SURFACE_M.sidewalk, w));
      // The status marker floats just above the wall box, in front of the facade.
      top = markerY(bottom + wb.heightM);
      labelZ = w + 0.2;
    } else if (dc && s.dispensers != null && s.dispensers.length > 0) {
      // A DC split system: a slim satellite dispenser in the head of each of
      // its stalls (Kempower Satellite Version 2: 300 x 1738 x 300 mm), one holstered
      // cable per connector of its EVSE; the power cabinet that feeds them
      // stands on the equipment pad. The screen message and the glow are on
      // the first; status and power are the station's.
      const sat = SPLIT_SYSTEM.dispenser;
      const satProfile = regionProfile(scn.layout.region);
      s.dispensers.forEach((dx, i) => {
        const unit = new THREE.Group();
        unit.position.x = dx;
        // At most two holsters, one on each side (`CHARGER_PORT_LIMITS.dc.satelliteConnectors`).
        const holsters = satelliteHolsters(s, i).map((h, k) => ({
          ...h,
          k,
          kind: slotKind(s, i, k),
        }));
        const glands = holsters.map((h) => ({
          ...satelliteGland(h.side),
          cableDiameterM: CONNECTOR_SPECS[h.kind].cableDiameterM,
        }));
        const kit = scn.modelKit(
          `split-satellite:${glands.map((gl) => `${gl.at.join(':')}:${String(gl.cableDiameterM)}`).join(',')}`,
          () => createSplitSatelliteKit(glands),
        );
        unit.add(
          scn.modelOf(kit, 'split-satellite', {
            body: shell,
            door: shell,
            plate: accent,
            trim: dark,
            metal: scn.M(SCENE_COLORS.chargerMetal, { roughness: 0.4, metalness: 0.45 }),
            concrete: scn.M(palette.concrete, { roughness: 0.95, surface: 'concrete' }),
            glass,
            light,
            label: scn.M(palette.signPlate, { roughness: 0.4 }),
            conduit: scn.M(SCENE_COLORS.signPost, { roughness: 0.5, metalness: 0.25 }),
          }),
        );
        if (i === 0) scn.addScreenMessage(unit, s, 'ac', [0, 1.3, sat.depthM / 2 + 0.017]);
        // Every satellite has its own RFID pad under its screen, and its EVSE's number plate.
        scn.addRfidPad(unit, SATELLITE_RFID_PAD);
        scn.addEvsePlate(unit, s, i, SATELLITE_EVSE_PLATE);
        // Its EVSE's Eichrecht display (DE) and the AFIR Art. 5(4) price display (DE, EU).
        scn.addEichrechtDisplays(unit, satelliteEichrechtAt());
        if (showsPriceDisplay(satProfile.payment.priceDisplayFromKw, 'dc', s.maxPowerKw)) {
          scn.addPriceDisplay(unit, satellitePriceDisplayAt(), s.priceTexts);
        }
        // The ground under this satellite, in its own frame.
        const ground = scn.cableGround;
        const surface =
          ground != null ? (x: number, z: number) => ground(x + dx, z) : satelliteSurface;
        // One J hook on each side wall that holds a cable (empty while its cables are plugged in).
        for (const { side, kind } of holsters) {
          unit.add(
            scn.cableHook(
              satelliteHookSpec(kind),
              satelliteCoilPlace(side, kind).mount,
              (side * Math.PI) / 2,
            ),
          );
        }
        for (const { side, backM, k, kind } of holsters) {
          // The holster on the satellite's side wall, the plug's nose in it and its grip out to the side.
          const [hx, hy, hz] = satelliteHolster(side, backM, satProfile.satelliteHolsterYM);
          // Satellite i is EVSE i; a handle plugged into its stall's car leaves the holster empty.
          const plugged = slotInUse(s, i, k);
          scn.holsteredConnector(unit, kind, { x: hx, y: hy, z: hz }, { x: side, z: 0 }, plugged);
          const label = holsterLabelMount(side * SATELLITE_SIDE_X, side, hy, hz);
          scn.addConnectorLabel(unit, kind, 'vehicle-connector', label.at, label.turnY);
          // Out of its gland, looped over the hook, up into the handle.
          if (!plugged) {
            unit.add(
              scn.cable(
                satelliteHolsterCable(
                  side,
                  kind,
                  backM,
                  surface,
                  satProfile.satelliteHolsterYM,
                ).map((p) => [p[0], p[1], p[2]] as [number, number, number]),
                rubber,
                CONNECTOR_SPECS[kind].cableDiameterM / 2,
              ),
            );
          }
        }
        g.add(unit);
      });
      addDcGuards(g, s.dispensers);
      const first = s.dispensers[0] ?? 0;
      glow = scn.addGlow(
        g,
        s,
        [
          {
            geometry: new THREE.BoxGeometry(0.26, 0.02, 0.012),
            position: [first, 1.39, sat.depthM / 2 + 0.012],
          },
          {
            geometry: new THREE.BoxGeometry(0.26, 0.02, 0.012),
            position: [first, 1.21, sat.depthM / 2 + 0.012],
          },
        ],
        { size: 0.7, position: [first, 1.3, sat.depthM / 2 + 0.03] },
      );
      top = markerY(chargerModelTopM('satellite'));
    } else if (dc) {
      const slots = holsterSlots(s.evseConnectors ?? [s.cables?.[0] ?? 2]);
      const glands = slots.map((h) => ({
        side: h.side,
        backM: h.backM,
        cableDiameterM: CONNECTOR_SPECS[slotKind(s, h.evse, h.connector)].cableDiameterM,
      }));
      const kit = scn.chargerKit(
        `dc:${glands.map((h) => `${String(h.side)}${String(h.backM)}:${String(h.cableDiameterM)}`).join(',')}`,
        () => createDcDispenserKit(glands),
      );
      g.add(
        scn.modelOf(kit, 'dc-dispenser', scn.chargerMaterials(shell, dark, accent, glass, light)),
      );
      const sc = DC_DISPENSER.screen;
      const front = DC_DISPENSER.frontZ;
      scn.addScreenMessage(g, s, 'dc7in', [0, sc.y, front + 0.0225]);
      const profile = regionProfile(scn.layout.region);
      // Every holster at the region's height (`RegionProfile.dcHolsterYM`).
      const holsterY = profile.dcHolsterYM;
      scn.addRfidPad(g, dcRfidPad(profile.readerReachM));
      // AFIR Art. 5(4) price display (DE, EU) and each EVSE's Eichrecht display (DE).
      if (showsPriceDisplay(profile.payment.priceDisplayFromKw, 'dc', s.maxPowerKw)) {
        scn.addPriceDisplay(g, dcPriceDisplayAt(), s.priceTexts);
      }
      scn.addEichrechtDisplays(g, dcEichrechtAt(Math.min(2, s.evseConnectors?.length ?? 1)));
      // A unit charger's box number on the front above the screen.
      if (s.unitPlate != null) scn.addUnitPlate(g, s, dcDispenserUnitPlate());
      // Two EVSEs: each one's number plate and light over its holsters, EVSE 1 on the left.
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
              holsterY,
            ),
          );
        }
      }
      // The charging glow: a frame around the screen bezel.
      const fw = sc.widthM + 0.1;
      const fh = sc.heightM + 0.1;
      glow = scn.addGlow(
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
          {
            geometry: new THREE.BoxGeometry(0.02, fh, 0.01),
            position: [fw / 2, sc.y, front + 0.02],
          },
        ],
        { size: 0.8, position: [0, sc.y, front + 0.03] },
      );
      // One holstered cable per connector (`dispenserHolsters`): a CCS and
      // CHAdeMO dispenser two, a one-EVSE triple-outlet one three.
      // Two EVSEs: the first on the left, the second on the right (`holsterSlots`).
      for (const slot of holsterSlots(s.evseConnectors ?? [s.cables?.[0] ?? 2])) {
        const { side, backM } = slot;
        // The holster on the cabinet's side wall, the plug's nose in it and its grip out to the side.
        const x = side * DC_HOLSTER_X;
        const kind = slotKind(s, slot.evse, slot.connector);
        const plugged = slotInUse(s, slot.evse, slot.connector);
        scn.holsteredConnector(
          g,
          kind,
          { x, y: holsterY, z: DC_HOLSTER.z - backM },
          { x: side, z: 0 },
          plugged,
        );
        // Its EN 17186 label on the side wall over the holster (German and EU sites).
        const label = holsterLabelMount(side * DC_SIDE_X, side, holsterY, DC_HOLSTER.z - backM);
        scn.addConnectorLabel(g, kind, 'vehicle-connector', label.at, label.turnY);
        // Its J hook low on the side wall (empty while the cable is plugged in).
        g.add(
          scn.cableHook(
            dcHookSpec(kind),
            dcCoilPlace(side, backM, kind).mount,
            (side * Math.PI) / 2,
          ),
        );
        // Out of its gland, looped over the hook, up into the handle (site-layout-charger-cables.ts).
        if (!plugged) {
          g.add(
            scn.cable(
              dcHolsterCable(
                side,
                backM,
                kind,
                scn.cableGround ?? undefined,
                dcDispenserCableOf(s) ?? DC_CABLE_M,
                holsterY,
              ).map((p) => [p[0], p[1], p[2]] as [number, number, number]),
              rubber,
              CONNECTOR_SPECS[kind].cableDiameterM / 2,
            ),
          );
        }
      }
      addDcGuards(g, null);
      top = markerY(chargerModelTopM('dc'));
    } else if (sockets != null) {
      ({ top, glow } = socketPedestalBody(g, s, sockets, m));
    } else {
      // Ports per EVSE (CHARGER_PORT_LIMITS.ac: at most two).
      const ports = Math.min(2, s.evseConnectors?.length ?? 1) === 2 ? 2 : 1;
      // The curb post at a street, or wherever the designer picked it (`ac_pedestal` keeps the pedestal).
      const curbPost =
        s.style === 'curb_post' ||
        (s.style == null && scn.layout.lot.siteType === 'curbside' && ports === 1);
      const acCable = chargerCableDiameterM(slotKind(s, 0, 0), true);
      const kit = curbPost
        ? scn.chargerKit(`curb-post:${String(acCable)}`, () => createCurbPostKit(acCable))
        : scn.chargerKit(`ac:${String(ports)}:${String(acCable)}`, () =>
            createAcPedestalKit(ports, acCable),
          );
      g.add(
        scn.modelOf(
          kit,
          curbPost ? 'curb-post' : 'ac-pedestal',
          scn.chargerMaterials(shell, dark, accent, glass, light),
        ),
      );
      // The tall pedestal: the overhead cable management on the pedestal head.
      const tall = s.style === 'ac_pedestal_tall';
      if (tall) {
        g.add(
          scn.modelOf(
            scn.chargerKit('pedestal-retractor', createPedestalRetractorKit),
            'ac-pedestal',
            scn.chargerMaterials(shell, dark, accent, glass, light),
          ),
        );
      }
      const coilAt = acCoilPlace(-1, acCable).center;
      g.add(scn.marker('coil', [coilAt[0], coilAt[1] - 0.14, coilAt[2]]));
      const ap = AC_PEDESTAL;
      scn.addScreenMessage(g, s, 'ac57in', [0, ap.screen.y, ap.frontZ + 0.0145]);
      // A unit charger's box number on the head front above the screen (a curb post has none).
      // A curb post is the one-port pedestal: the same place on its head.
      if (s.unitPlate != null) scn.addUnitPlate(g, s, acPedestalUnitPlate());
      // One RFID pad per port, under its status lens.
      for (const at of acRfidPads(ports)) scn.addRfidPad(g, at);
      // Two ports: each one's number plate and light over its holster, port 1 on the
      // left, and its status lens on the head front in that EVSE's own state.
      if (ports === 2) {
        const lenses = acLensAt(2);
        for (const evse of [0, 1]) {
          const { light: lamp } = scn.addEvsePlate(g, s, evse, acEvsePlate(evse === 0 ? -1 : 1));
          const at = lenses[evse];
          if (at != null) scn.addEvsePortLight(g, lamp, acLensGeometry(), at);
        }
      }
      // The charging glow: a ring around the first port's status lens.
      const lensX = ports === 2 ? -0.075 : 0;
      glow = scn.addGlow(
        g,
        s,
        [
          {
            geometry: scn.socketRing(ap.lensR + 0.018),
            position: [lensX, ap.lensY, ap.frontZ + 0.016],
          },
        ],
        { size: 0.55, position: [0, ap.lensY + 0.06, ap.frontZ + 0.03] },
      );
      // A holster and its connector on each side of the head, one per port, each
      // with a J hook on the column under it (empty while plugged in).
      for (const slot of holsterSlots(ports === 2 ? [1, 1] : [1])) {
        const kind = slotKind(s, slot.evse, 0);
        const plugged = slotInUse(s, slot.evse, 0);
        const d = chargerCableDiameterM(kind, true);
        const end = scn.holsteredConnector(
          g,
          kind,
          { x: slot.side * AC_HOLSTER_X, y: AC_HOLSTER_Y, z: 0 },
          { x: slot.side, z: 0 },
          plugged,
        );
        // Its EN 17186 label on the head's side wall over the holster (German and EU sites).
        const label = holsterLabelMount(
          slot.side * (AC_PEDESTAL.head.widthM / 2),
          slot.side,
          AC_HOLSTER_Y,
          0,
          0.11,
        );
        scn.addConnectorLabel(g, kind, 'vehicle-connector', label.at, label.turnY);
        g.add(
          scn.cableHook(acHookSpec(d), acCoilPlace(slot.side, d).mount, (slot.side * Math.PI) / 2),
        );
        // Out of its gland, looped over the hook, up into the handle (site-layout-charger-cables.ts).
        if (!plugged) {
          g.add(
            scn.cable(
              acHolsterCable(
                acGlandX(ports, slot.side),
                slot.side,
                d,
                end,
                scn.cableGround ?? undefined,
              ).map((p) => [p[0], p[1], p[2]] as [number, number, number]),
              rubber,
              d / 2,
            ),
          );
        }
      }
      top = markerY(tall ? PEDESTAL_RETRACTOR.topM : chargerModelTopM('ac'));
    }
    return { top, labelZ, glow };
  }
  scn.chargerBody = chargerBody;
}

/** The charger models a 2D card pictures. */
export type IdleChargerModel =
  | 'dc-dispenser'
  | 'dc-dispenser-dual'
  | 'dc-dispenser-dual-four'
  | 'ac-pedestal'
  | 'ac-pedestal-dual'
  | 'curb-post'
  | 'wall-box'
  | 'wall-box-dual'
  | 'split-satellite'
  | 'bus-dispenser'
  | 'bus-dispenser-dual'
  | 'mcs-dispenser'
  | 'pantograph';

/** The idle, lit station of a designer style for its configuration (Type 2 for a socket outlet). */
function idleStyledStation(
  model: StyleThumbnailModel,
  base: Omit<SceneStation, 'kind'>,
): SceneStation {
  const parsed = parseStyleThumbnail(model);
  const id = parsed?.id ?? 'dc_dispenser';
  const style = chargerStyle(id);
  const connectors = parsed?.connectors ?? [1];
  const kinds: ConnectorKind[] =
    style.kind === 'dc'
      ? ['ccs1', 'chademo', 'type2']
      : [parsed?.socket === true ? 'type2' : 'type1'];
  const connectorKinds = connectors.map((n) => kinds.slice(0, n));
  return {
    ...base,
    kind: style.kind,
    style: id,
    wall: style.facadeOnly,
    ...(id === 'dc_slim_post'
      ? { dispensers: [0], cables: [connectors[0] ?? 1] }
      : { cables: [connectors.reduce((a, b) => a + b, 0)], evseConnectors: connectors }),
    connectorKinds,
  };
}

/**
 * The idle, lit station of each model with the connectors of its region: in
 * the US the scene's defaults (CCS1 and CHAdeMO for DC, J1772 for AC), in
 * Germany and the EU CCS2 and CHAdeMO for DC and Type 2 for AC (AFIR Annex
 * II 1.1 and 1.2), so an AC charger there draws its Type 2 sockets.
 */
function idleStation(
  model: IdleChargerModel | StyleThumbnailModel,
  lightColor: string,
  region: SiteRegion,
): SceneStation {
  const base: Omit<SceneStation, 'kind'> = {
    id: `idle:${model}`,
    bay: { col: 0, row: 0 },
    lightColor,
    lit: true,
    pulsing: false,
    glow: false,
    wall: false,
    prop: null,
    terminals: [],
    blinking: false,
  };
  if (model.startsWith('style:')) return idleStyledStation(model as StyleThumbnailModel, base);
  const ccs: ConnectorKind = region === 'us' ? 'ccs1' : 'ccs2';
  const ac: ConnectorKind = regionProfile(region).acChargerForm === 'socket' ? 'type2' : 'type1';
  const dcKinds: ConnectorKind[] = [ccs, 'chademo'];
  switch (model as IdleChargerModel) {
    case 'dc-dispenser':
      return { ...base, kind: 'dc', cables: [2], evseConnectors: [2], connectorKinds: [dcKinds] };
    case 'dc-dispenser-dual':
      // Two EVSEs, a CCS1 cable each.
      return {
        ...base,
        kind: 'dc',
        cables: [2],
        evseConnectors: [1, 1],
        connectorKinds: [[ccs], [ccs]],
      };
    case 'dc-dispenser-dual-four':
      // Two EVSEs, a CCS1 and a CHAdeMO cable each (4 cables, `CHARGER_PORT_LIMITS.dc`).
      return {
        ...base,
        kind: 'dc',
        cables: [4],
        evseConnectors: [2, 2],
        connectorKinds: [dcKinds, dcKinds],
      };
    case 'split-satellite':
      return { ...base, kind: 'dc', dispensers: [0], cables: [2], connectorKinds: [dcKinds] };
    case 'ac-pedestal':
    case 'curb-post':
      return { ...base, kind: 'ac', cables: [1], evseConnectors: [1], connectorKinds: [[ac]] };
    case 'ac-pedestal-dual':
      return {
        ...base,
        kind: 'ac',
        cables: [2],
        evseConnectors: [1, 1],
        connectorKinds: [[ac], [ac]],
      };
    case 'wall-box':
      return {
        ...base,
        kind: 'ac',
        wall: true,
        cables: [1],
        evseConnectors: [1],
        connectorKinds: [[ac]],
      };
    case 'wall-box-dual':
      return {
        ...base,
        kind: 'ac',
        wall: true,
        cables: [2],
        evseConnectors: [1, 1],
        connectorKinds: [[ac], [ac]],
      };
    case 'bus-dispenser':
      return {
        ...base,
        kind: 'dc',
        charger: 'bus_dispenser',
        free: { x: 0, z: 0, rotationDeg: 0, spotType: 'bus_bay' },
        connectorKinds: [[ccs]],
      };
    case 'bus-dispenser-dual':
      // A dual-outlet plug-in bus charger: two bays, an outlet (EVSE) each.
      return {
        ...base,
        kind: 'dc',
        charger: 'bus_dispenser',
        free: { x: 0, z: 0, rotationDeg: 0, spotType: 'bus_bay' },
        spots: 2,
        connectorKinds: [[ccs], [ccs]],
      };
    case 'pantograph':
      return {
        ...base,
        kind: 'dc',
        charger: 'pantograph_down',
        free: { x: 0, z: 0, rotationDeg: 0, spotType: 'bus_bay' },
        connectorKinds: [[ccs]],
      };
    case 'mcs-dispenser':
      return {
        ...base,
        kind: 'dc',
        charger: 'truck_mcs',
        free: { x: 0, z: 0, rotationDeg: 0, spotType: 'truck_pull_through' },
        connectorKinds: [['mcs']],
      };
  }
}

/**
 * The charger of `model` as the scene builds it for an idle, lit station:
 * its body, every holster with its handle seated, the J cable hooks and each
 * idle cable looped over its hook into the handle (the MCS dispenser with
 * its cable management arm stowed). No pad, signs, wheel stops, bollards,
 * vehicles, glow, logo, payment card readers or screen text (the RFID pads are part of the charger). Station frame at the
 * origin, facing +z. `dispose` frees every geometry, material and texture it made.
 */
export function buildIdleChargerModel(
  model: IdleChargerModel | StyleThumbnailModel,
  options: {
    plateColor: string;
    dark: boolean;
    /** Each EVSE's own status color (its plate light and port light), EVSE order. */
    evseColors?: readonly string[];
    /** The site's region (`siteRegion`): its charger forms, labels, displays and holster height; us by default. */
    region?: SiteRegion;
  },
): { group: THREE.Group; dispose: () => void } {
  // The status light in the available color, as an idle station shows it.
  const lightColor = STATUS_COLORS['available'] ?? options.plateColor;
  const region = options.region ?? 'us';
  const scn = {} as SceneCtx;
  // No sign, ring or overlay is drawn here: the theme colors are never read.
  scn.theme = {
    dark: options.dark,
    signs: ENGLISH_SIGN_TEXTS,
    virtualColors: { reserved: lightColor, maintenance: lightColor },
    plateColors: { ac: options.plateColor, dc: options.plateColor },
    primary: lightColor,
    destructive: lightColor,
  };
  scn.layout = {
    lot: {
      siteType: model === 'curb-post' ? 'curbside' : 'parking_lot',
      dims: lotDimensions(region),
      rowLengths: [1],
      cols: 1,
      rows: 1,
      spotW: 2.6,
      spotD: 5.5,
      lane: 7,
      pitch: 12.5,
      width: 2.6,
      depth: 5.5,
      facing: 0,
      mounting: 'wall',
      depot: null,
    },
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
  installKit(scn);
  installCables(scn);
  installConnectors(scn);
  installDressing(scn);
  installLargeChargers(scn);
  installRfidPads(scn);
  installConnectorLabels(scn);
  installBillingDisplays(scn);
  installEvsePlates(scn);
  installStyledChargers(scn);
  installChargerModel(scn);
  scn.cableGround = null;
  // Only the charger: no screen text, glow, logo or bollards.
  scn.addScreenMessage = () => undefined;
  scn.addGlow = () => null;
  scn.cabinetGlow = () => null;
  scn.logoPanel = () => new THREE.Group();
  scn.pipeBollard = () => new THREE.Group();
  scn.bowGuard = () => new THREE.Group();
  const palette = options.dark ? SCENE_COLORS.dark : SCENE_COLORS.light;
  const idle = idleStation(model, lightColor, region);
  const s: SceneStation =
    options.evseColors != null
      ? {
          ...idle,
          evseLamps: options.evseColors.map((color, i) => ({
            number: i + 1,
            color,
            pulsing: false,
            blinking: false,
          })),
        }
      : idle;
  const g = new THREE.Group();
  scn.chargerBody(g, s, palette, {
    shell: scn.M(palette.shell, { roughness: 0.35, metalness: 0.25 }),
    dark: scn.M(SCENE_COLORS.dark1, { roughness: 0.6 }),
    rubber: scn.M(SCENE_COLORS.rubber, { roughness: 0.9 }),
    glass: scn.M(SCENE_COLORS.glass, {
      roughness: 0.08,
      metalness: 0.3,
      emissive: SCENE_COLORS.screenGlow,
      emissiveIntensity: 0.55,
    }),
    light: scn.track(stateLight(s.lightColor)),
    accent: scn.M(options.plateColor, { roughness: 0.4 }),
  });
  return {
    group: g,
    dispose: () => {
      for (const item of scn.built) item.dispose();
      for (const t of scn.surfaceTextures.values()) t.dispose();
      for (const kit of scn.carKits.values()) for (const geo of kit.geometries) geo.dispose();
      for (const kit of scn.connectorKits.values()) for (const geo of kit.geometries) geo.dispose();
      for (const kit of scn.modelKits.values()) for (const geo of kit.geometries) geo.dispose();
      for (const t of scn.chargeFlowTextures) t.dispose();
      scn.built = [];
    },
  };
}
