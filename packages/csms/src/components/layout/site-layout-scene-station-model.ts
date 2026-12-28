// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One station's model in the 3D site scene: charger, holsters, cables, readers, props.

import { hasOwnBody } from './site-layout-charger-styles';
import { satelliteReaderMount } from './site-layout-satellite-reader';
import { freeSpotRects, freeSpotTypeOf } from '@evtivity/lib/site-layout';
import * as THREE from 'three';
import { sceneCar, type SceneCar } from './site-layout-car';
import { SCENE_COLORS } from './site-layout-colors';
import { stateLight } from './site-layout-daylight';
import { holsterSlots } from './site-layout-connectors';
import { curbPairPortOf, curbPortOf, type CurbSpot } from './site-layout-curb-cable';
import {
  CURB_POST_BACK_M,
  FACADE_BASE_PROUD_M,
  FACADE_SIGN_STANDOFF_M,
  isSpot,
  readerMount,
  type ReaderMountPoint,
  stallHeadMount,
  wallBoxOffset,
  wheelStopCenterZ,
  wheelStopMount,
  type Point,
} from './site-layout-grid';
import {
  chargerPadRects,
  chargerPadSize,
  freeStationRaisedRects,
  stationGround,
} from './site-layout-ground';
import { acGlandX } from './regions/generic/site-layout-model-ac-pedestal';
import { READER_SCENE_SCALE } from './regions/generic/site-layout-model-reader-parts';
import { stationSignMount } from './site-layout-signs';
import { chargerGroundObstacles, pierInStation, stationSignPostXs } from './site-layout-sign-posts';
import { dcGuardParts } from './site-layout-dc-guards';
import { regionProfile } from './regions';
import { SURFACE_M } from './site-layout-cable-surface';
import { withNearestHolster, withNearestSatelliteHolsters } from './site-layout-nearest-holster';

import type { SceneSlice } from './site-layout-scene-context';
import {
  carFrontInStall,
  carFrontWithoutStop,
  carLookPort,
  dcDispenserCableOf,
  pluggedHolster,
  satelliteHolsters,
  slotKind,
  socketPorts,
  withAcGland,
  withVehicleInlet,
} from './site-layout-scene-station-slots';
import {
  AVATAR_ABOVE_ROOF_M,
  VIRTUAL_SIGN_Y_M,
  type Palette,
  type SceneStation,
  type StationObject,
  type Templates,
} from './site-layout-scene-types';

type StationModelCtx = SceneSlice<
  | 'M'
  | 'addFreeSpots'
  | 'box'
  | 'chargerBody'
  | 'layout'
  | 'logoPanel'
  | 'lotPoint'
  | 'placeLargeSpotProp'
  | 'poseOf'
  | 'theme'
  | 'track'
  | 'virtualSignSprite',
  'buildModel' | 'cableGround' | 'sharedSignPosts' | 'signPosts' | 'siteRaisedRects' | 'solarPiers'
>;

/** The ring round the selected station draws after the plan symbols (`plan-symbols.ts`). */
const RING_ORDER = 8;

export function installStationModel(scn: StationModelCtx): void {
  // Sign posts placed so far in this build, in lot meters: two dual-port
  // pedestals side by side share the post on the line between their pairs
  // (its sign stands adjacent to both stalls).
  const signPosts: Point[] = [];
  scn.signPosts = signPosts;
  const sharedSignPosts: Point[] = [];
  scn.sharedSignPosts = sharedSignPosts;
  // The carport piers the sign posts keep clear of (the rebuild sets them before the stations).
  scn.solarPiers = [];

  // The ground under the station being built (site-layout-ground.ts): every
  // cable built for it rests on it (`cable`), none sunk into a pad, curb or island.
  scn.cableGround = null;
  scn.siteRaisedRects = [];
  function buildModel(s: SceneStation, palette: Palette, t: Templates): StationObject {
    const pose = scn.poseOf(s);
    const dc = s.kind === 'dc';
    const wall = s.wall && !dc;
    const large = s.charger != null && s.charger !== 'standard';
    const local = [
      ...(s.free != null && scn.layout.lot.depot == null
        ? freeStationRaisedRects(s.spots ?? 1, freeSpotTypeOf(s.free))
        : []),
      ...(large
        ? []
        : chargerPadRects(wall ? 'wall' : dc ? 'dc' : 'ac', scn.layout.lot.dims.dcBehindStallHead)),
    ];
    scn.cableGround = stationGround(
      scn.layout.lot,
      { x: pose.point.x, z: pose.point.z, turn: pose.turn },
      local,
      scn.siteRaisedRects,
    );
    try {
      return buildStationModel(s, palette, t);
    } finally {
      scn.cableGround = null;
    }
  }
  scn.buildModel = buildModel;
  // Where a driver avatar floats over a car: above the middle of its roof.
  function roofAnchor(car: THREE.Object3D): THREE.Vector3 | null {
    car.updateMatrixWorld(true);
    const roof = new THREE.Box3().setFromObject(car);
    if (roof.isEmpty()) return null;
    const c = roof.getCenter(new THREE.Vector3());
    return new THREE.Vector3(c.x, roof.max.y + AVATAR_ABOVE_ROOF_M, c.z);
  }
  // The stall head and the wheel stop of a station's spots, by its region.
  function stallMountsOf(s: SceneStation): {
    stopMount: ReturnType<typeof wheelStopMount>;
    headMount: ReturnType<typeof stallHeadMount> | null;
    largeSpot: boolean;
  } {
    const dims = scn.layout.lot.dims;
    const largeSpot = s.free != null && freeSpotTypeOf(s.free) !== 'car';
    const stallInput = {
      siteType: scn.layout.lot.siteType,
      kind: s.kind,
      wall: s.wall && s.kind !== 'dc',
      onSpot: isSpot(s.bay, scn.layout.lot),
      largeSpot,
      dcBehindStallHead: dims.dcBehindStallHead,
    };
    return {
      stopMount: wheelStopMount({ ...stallInput, wheelStops: dims.wheelStops }),
      headMount: dims.wheelStops ? null : stallHeadMount(stallInput),
      largeSpot,
    };
  }
  // A DC charger behind the stall head: the region's guard beside it (dcGuardParts).
  function behindGuardsOf(s: SceneStation): ReturnType<typeof dcGuardParts> | null {
    const large = s.charger != null && s.charger !== 'standard';
    return s.kind === 'dc' && !large && scn.layout.lot.dims.dcBehindStallHead
      ? dcGuardParts(s.dispensers, regionProfile(scn.layout.region).guard)
      : null;
  }
  function buildStationModel(station: SceneStation, palette: Palette, t: Templates): StationObject {
    // A one-EVSE DC dispenser plugs through the holster nearest the car's port, so its cable
    // never runs past its length.
    const { stopMount, headMount, largeSpot } = stallMountsOf(station);
    const behindGuards = behindGuardsOf(station);
    const ground = scn.cableGround;
    const dispenserCableM = dcDispenserCableOf(station);
    const frontZ = (look: SceneCar): number =>
      carFrontInStall(look, stopMount, headMount) ?? carFrontWithoutStop(station, look) ?? 0;
    const surface = ground ?? ((): number => SURFACE_M.paving);
    const s =
      scn.layout.lot.siteType === 'curbside'
        ? station
        : withNearestSatelliteHolsters(
            withNearestHolster(station, {
              car: station.car ?? sceneCar(null),
              frontZ,
              surface,
              ...(dispenserCableM != null ? { lengthM: dispenserCableM } : {}),
              guards: behindGuards,
            }),
            { frontZ, surface, guards: behindGuards },
          );
    const g = new THREE.Group();
    // A designed floor draws its own spaces: no custom site apron under the station.
    if (s.free != null && scn.layout.designed == null) scn.addFreeSpots(g, s, palette);
    const shell = scn.M(palette.shell, { roughness: 0.35, metalness: 0.25 });
    const dark = scn.M(SCENE_COLORS.dark1, { roughness: 0.6 });
    const rubber = scn.M(SCENE_COLORS.rubber, { roughness: 0.9 });
    const glass = scn.M(SCENE_COLORS.glass, {
      roughness: 0.08,
      metalness: 0.3,
      emissive: s.lit ? SCENE_COLORS.screenGlow : '#000000',
      emissiveIntensity: s.lit ? 0.55 : 0,
    });
    const light = scn.track(stateLight(s.lightColor, s.lit ? 1 : 0));
    // The front plate in the company's AC or DC charger color.
    const accent = scn.M(scn.theme.plateColors[s.kind === 'dc' ? 'dc' : 'ac'], { roughness: 0.4 });
    const dc = s.kind === 'dc';
    const wall = s.wall && !dc;
    const large = s.charger != null && s.charger !== 'standard' ? s.charger : null;
    // A German or EU AC charger with Type 2 socket-outlets (`socketPorts`).
    const sockets = socketPorts(s, scn.layout.region);
    if (!wall && large == null) {
      const size = chargerPadSize(dc ? 'dc' : 'ac', scn.layout.lot.dims.dcBehindStallHead);
      const pad = scn.box(
        size.w,
        0.08,
        size.d,
        scn.M(palette.concrete, { roughness: 0.95, surface: 'concrete' }),
      );
      pad.position.y = 0.04;
      g.add(pad);
    }
    // The charger body, its holsters, hangers and idle cables (site-layout-scene-charger-model.ts).
    const { top, labelZ, glow } = scn.chargerBody(g, s, palette, {
      shell,
      dark,
      rubber,
      glass,
      light,
      accent,
    });
    // The wall box hangs on the facade behind its spot (its card readers beside it).
    const w = wallBoxOffset();
    // The logo on the back of a dispenser or pedestal; none on a wall box; the large models
    // carry theirs on their cabinet.
    if (!wall && large == null && !hasOwnBody(s.style)) {
      const satellites = dc ? (s.dispensers ?? []) : [];
      if (satellites.length > 0) {
        // A split system: on the back of each slim satellite.
        for (const x of satellites) g.add(scn.logoPanel('satellite', palette, { x, z: 0 }));
      } else {
        g.add(scn.logoPanel(sockets != null ? 'ac_socket' : dc ? 'dc' : 'ac', palette));
      }
    }
    // A split system's readers: on the front of the satellite of their EVSE, below its screen (`satelliteReaderMount`).
    const dispensers = s.dispensers;
    const split =
      dc && dispensers != null && dispensers.length > 0
        ? (terminal: SceneStation['terminals'][number]): ReaderMountPoint => {
            const i = Math.min(dispensers.length - 1, Math.max(0, (terminal.evse ?? 1) - 1));
            const at = satelliteReaderMount();
            return { ...at, x: at.x + (dispensers[i] ?? 0) };
          }
        : null;
    // Payment terminals on the front: on the side of their connector, or centered for the station.
    s.terminals.forEach((terminal, i) => {
      const reader = t.terminal(terminal.hasDisplay, terminal.online);
      // Where real installs mount it, its card interface within reach (`readerMount`);
      // on a split system, on its EVSE's satellite (the first for the whole station).
      const at =
        split != null
          ? split(terminal)
          : readerMount(
              dc ? 'dc' : sockets != null && !wall ? 'ac-socket' : 'ac',
              wall,
              terminal.side,
              i,
              w,
              wall && (s.evseConnectors?.length ?? 1) >= 2 ? 2 : 1,
              s.terminals.filter((o) => o.side === 0).length,
              regionProfile(scn.layout.region).readerReachM,
              wall ? SURFACE_M.sidewalk : 0,
            );
      reader.position.set(at.x, at.y, at.z);
      reader.rotation.y = at.turnY;
      // A little larger than life, so the reader reads at site scale.
      reader.scale.setScalar(READER_SCENE_SCALE);
      reader.userData['terminalId'] = terminal.id;
      g.add(reader);
    });
    const ringMaterial = scn.track(
      new THREE.MeshBasicMaterial({
        color: scn.theme.primary,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        toneMapped: false,
        depthTest: false,
        depthWrite: false,
      }),
    );
    const ring = new THREE.Mesh(scn.track(new THREE.RingGeometry(1.0, 1.15, 48)), ringMaterial);
    // Over the island it stands on and, in the 2D plan view, over the charger's symbol.
    ring.renderOrder = RING_ORDER;
    ring.rotation.x = -Math.PI / 2;
    // Under a wall box, on the sidewalk in front of it.
    ring.position.set(0, wall ? 0.14 : 0.09, wall ? w + 0.7 : 0);
    ring.userData['ring'] = true;
    g.add(ring);
    // Where a driver avatar floats: above the middle of the car roof, measured
    // on the model in the station's own frame (before the group moves or merges).
    let avatarAnchor: THREE.Vector3 | null = null;
    // Each stall's vehicle of a charger serving two or more stalls, by stall.
    const stallAvatarAnchors: (THREE.Vector3 | null)[] = [];
    const curbside = scn.layout.lot.siteType === 'curbside' && isSpot(s.bay, scn.layout.lot);
    // A DC dispenser's cable length (a two-EVSE dispenser's 6 m, `dcDispenserCableOf`).
    const cableM = dcDispenserCableOf(s);
    const dims = scn.layout.lot.dims;
    const ownObstacles = chargerGroundObstacles({
      kind: s.kind,
      wall,
      large: large != null,
      dispensers: s.dispensers,
      dcBehindStallHead: dims.dcBehindStallHead,
      guard: regionProfile(scn.layout.region).guard,
    });
    // The EV charging signs of the stall (site-layout-signs.ts).
    const signMount = stationSignMount({
      siteType: scn.layout.lot.siteType,
      onSpot: isSpot(s.bay, scn.layout.lot),
      wall,
      freeSpots: s.free != null ? (s.spots ?? 1) : null,
      largeSpot,
      california: scn.layout.california === true,
      // The sign's back on the facade (the sign standoff counts from FACADE_Z).
      wallZ: wallBoxOffset() - FACADE_BASE_PROUD_M + FACADE_SIGN_STANDOFF_M,
      wallPorts: wall && (s.evseConnectors?.length ?? 1) >= 2 ? 2 : 1,
      curbPorts: s.curbPair === true ? 2 : 1,
      spotWidthM: scn.layout.lot.spotW,
      signs: regionProfile(scn.layout.region).signs,
    });
    if (signMount != null) {
      // One R7-113 per stall: a pedestal's two stalls put their posts at the
      // outer side lines (clear of the pedestal on the line between them),
      // the accessible space at the side line of its vehicle space.
      const pose = scn.poseOf(s);
      // Clear of the charger's pad and guards and the carport piers (stationSignPostXs).
      const postXs = stationSignPostXs({
        mount: signMount,
        siteType: scn.layout.lot.siteType,
        spotWidthM: scn.layout.lot.spotW,
        freeSpots: s.free != null ? (s.spots ?? 1) : null,
        stalls: s.free == null && !wall ? s.stalls : undefined,
        dispenserPerStall: s.dispensers != null && s.dispensers.length > 1,
        obstacles: [...ownObstacles, ...scn.solarPiers.map((p) => pierInStation(p, pose))],
      });
      for (const x of postXs) {
        // The post in lot meters (the station turns by 0 or a half turn on a grid site).
        const at = {
          x: pose.point.x + x * Math.cos(pose.turn),
          z: pose.point.z - x * Math.sin(pose.turn),
        };
        const other =
          s.free == null
            ? signPosts.find((o) => Math.abs(o.x - at.x) < 0.5 && Math.abs(o.z - at.z) < 0.5)
            : undefined;
        if (other != null) {
          sharedSignPosts.push(other);
          continue;
        }
        signPosts.push(at);
        const signs = t.evSigns(signMount);
        signs.position.set(x, 0, signMount.z);
        g.add(signs);
      }
    }
    if (stopMount != null) {
      const spotXs =
        s.free != null
          ? freeSpotRects(s.spots ?? 1, 'car').map((r) => (r.minX + r.maxX) / 2)
          : (s.stalls?.map((st) => st.x) ?? [0]);
      for (const x of spotXs) {
        const stop = t.wheelStop();
        stop.position.x = x;
        stop.position.z = wheelStopCenterZ(stopMount);
        g.add(stop);
      }
    }
    if (largeSpot && s.free != null) {
      const rects = freeSpotRects(s.spots ?? 1, freeSpotTypeOf(s.free));
      if (s.stallCars != null) {
        // A dual-outlet bus charger: a bus in the bay of each outlet with a plug in, each
        // on its own outlet's cable; the avatar over the station session's bus.
        s.stallCars.forEach((car, i) => {
          const rect = rects[i];
          if (car == null || rect == null) return;
          const own = {
            ...s,
            prop: 'car' as const,
            car,
            propSpot: i,
            cableFlow: s.stallFlows?.[i] ?? true,
          };
          const anchor = scn.placeLargeSpotProp(g, own, t, rect, s.charger ?? 'standard', palette);
          stallAvatarAnchors[i] = anchor ?? null;
          if (anchor != null && (avatarAnchor == null || i === s.pluggedSlot?.evse)) {
            avatarAnchor = anchor;
          }
        });
      } else {
        const rect = rects[Math.min(rects.length - 1, s.propSpot ?? 0)] ?? rects[0];
        if (rect != null) {
          const anchor = scn.placeLargeSpotProp(g, s, t, rect, s.charger ?? 'standard', palette);
          if (anchor != null) avatarAnchor = anchor;
        }
      }
    } else if (s.stallCars != null && s.stalls != null && !curbside) {
      // A dual-port pedestal, a dual-outlet DC dispenser or a two-port wall box on the
      // line between its stalls: a vehicle in each stall with a session, each on its
      // own EVSE's cable (a wall box: from its own port's gland, EVSE 1 on the left).
      const stationKinds = s.connectorKinds?.flat() ?? [];
      s.stallCars.forEach((stallLook, i) => {
        const stall = s.stalls?.[i];
        if (stallLook == null || stall == null) return;
        // The car's inlet for the plug of its EVSE (`withVehicleInlet`).
        const look = withVehicleInlet(
          stallLook,
          slotKind(s, i, s.stallPlugged?.[i] ?? 0),
          stationKinds,
        );
        const noseZ =
          carFrontInStall(look, stopMount, headMount) ??
          (wall ? undefined : carFrontWithoutStop(s, look));
        const car = t.car(look, noseZ);
        car.position.x += stall.x;
        if (wall) {
          g.add(
            car,
            t.cable('wall', look, stall.x, noseZ, s.stallFlows?.[i] ?? true, {
              connector: slotKind(s, i, s.stallPlugged?.[i] ?? 0),
              side: i === 0 ? -1 : 1,
              wallPorts: 2,
              // A socket wall box: the driver's cable from this EVSE's socket.
              ...(sockets === 2 ? { socket: { ports: 2 as const, evse: i } } : {}),
            }),
          );
          // The driver avatar floats over the station session's car (`pluggedSlot`).
          const anchor = roofAnchor(car);
          stallAvatarAnchors[i] = anchor;
          if (avatarAnchor == null || i === s.pluggedSlot?.evse) avatarAnchor = anchor;
          return;
        }
        const connector = s.stallPlugged?.[i] ?? 0;
        // EVSE i hangs in its own holster: the first left, the second right; a
        // split system's on the side wall of the satellite in that stall.
        const satellite =
          s.dispensers != null && s.dispensers.length > 1 ? s.dispensers[i] : undefined;
        const slot = satelliteHolsters(s, i)[connector];
        // A dual-outlet DC dispenser on the line between its stalls: EVSE i's own holster.
        const dcSlot =
          satellite == null && s.kind === 'dc'
            ? holsterSlots(s.evseConnectors ?? [1, 1]).find(
                (h) => h.evse === i && h.connector === connector,
              )
            : undefined;
        g.add(
          car,
          t.cable(s.kind, look, stall.x, noseZ, s.stallFlows?.[i] ?? true, {
            connector: slotKind(s, i, connector),
            side:
              dcSlot?.side ?? (satellite != null ? slot?.side : undefined) ?? (i === 0 ? -1 : 1),
            ...(dcSlot != null ? { backM: dcSlot.backM } : {}),
            // A two-EVSE dispenser's 6 m cable reaches every port in either stall.
            ...(dcSlot != null && cableM != null ? { lengthM: cableM } : {}),
            ...(behindGuards != null ? { guards: behindGuards } : {}),
            glandX: acGlandX(2, i === 0 ? -1 : 1),
            // Each stall's cable keeps to its own stall, clear of the other stall and its car.
            bounds: { minX: stall.x - stall.width / 2, maxX: stall.x + stall.width / 2 },
            // A socket pedestal: the driver's cable from this EVSE's socket.
            ...(sockets === 2 ? { socket: { ports: 2 as const, evse: i } } : {}),
            // A split system's cable from its own satellite's gland and hook.
            ...(satellite != null && slot != null ? { satelliteX: satellite } : {}),
          }),
        );
        const anchor = roofAnchor(car);
        stallAvatarAnchors[i] = anchor;
        if (avatarAnchor == null || i === s.pluggedSlot?.evse) avatarAnchor = anchor;
      });
    } else if (s.stallCars != null && curbside && s.curbPair === true) {
      // A two-port curb post on the line between its two parallel spots: EVSE 1's car in the
      // left spot, EVSE 2's in the right, each on its
      // own port's cable over the sidewalk and the curb top, its port at the post end
      // of its spot (`curbPairPortOf`).
      s.stallCars.forEach((stallLook, i) => {
        if (stallLook == null) return;
        const spot: CurbSpot = i === 0 ? 'left' : 'right';
        const connector = s.stallPlugged?.[i] ?? 0;
        const kind = slotKind(s, i, connector);
        const own = withVehicleInlet(stallLook, kind, s.connectorKinds?.flat() ?? []);
        const look = { ...own, port: curbPairPortOf(carLookPort(own), spot) };
        const car = t.carParallel(look, spot);
        g.add(
          car,
          t.cable(`curb-${s.kind}`, look, 0, undefined, s.stallFlows?.[i] ?? true, {
            connector: kind,
            glandX: acGlandX(2, i === 0 ? -1 : 1),
            curbSpot: spot,
            // A socket pedestal: the driver's cable from this EVSE's socket.
            ...(sockets === 2 ? { socket: { ports: 2 as const, evse: i } } : {}),
          }),
        );
        const anchor = roofAnchor(car);
        stallAvatarAnchors[i] = anchor;
        if (avatarAnchor == null || i === s.pluggedSlot?.evse) avatarAnchor = anchor;
      });
    } else if (s.prop === 'car') {
      // The car's own port decides: a car with a rear port backs in (at a wall
      // box its tail to the building). A curb car parks parallel, never backed in,
      // its port mirrored to the curb side (`curbPortOf`).
      const own0 = withAcGland(s, pluggedHolster(s));
      const sized = !curbside && cableM != null ? { ...own0, lengthM: cableM } : own0;
      const guarded = behindGuards != null ? { ...sized, guards: behindGuards } : sized;
      // A socket charger: the driver's cable from the socket of the plugged EVSE.
      const plugged =
        sockets != null
          ? {
              ...guarded,
              socket: {
                ports: sockets,
                evse: Math.min(sockets - 1, s.pluggedSlot?.evse ?? 0),
              },
            }
          : guarded;
      const own = withVehicleInlet(
        s.car ?? sceneCar(null),
        plugged.connector,
        s.connectorKinds?.flat() ?? [],
      );
      const look = curbside ? { ...own, port: curbPortOf(carLookPort(own)) } : own;
      // Against the wheel stop where the spot has one (AC spots), else nose (or tail) to the charger.
      const noseZ =
        carFrontInStall(look, stopMount, headMount) ??
        (curbside || wall ? undefined : carFrontWithoutStop(s, look));
      const car = curbside ? t.carParallel(look) : t.car(look, noseZ);
      const offsetX = curbside || wall ? 0 : (s.carOffsetX ?? 0);
      car.position.x += offsetX;
      g.add(
        car,
        t.cable(
          curbside ? `curb-${s.kind}` : wall ? 'wall' : s.kind,
          look,
          offsetX,
          noseZ,
          s.cableFlow ?? true,
          wall && (s.evseConnectors?.length ?? 1) >= 2 ? { ...plugged, wallPorts: 2 } : plugged,
        ),
      );
      car.updateMatrixWorld(true);
      const roof = new THREE.Box3().setFromObject(car);
      if (!roof.isEmpty()) {
        const c = roof.getCenter(new THREE.Vector3());
        avatarAnchor = new THREE.Vector3(c.x, roof.max.y + AVATAR_ABOVE_ROOF_M, c.z);
      }
    }
    if (largeSpot) {
      // Placed with the vehicle above.
    } else if (s.prop === 'cone') {
      const cone = t.cone();
      // At a curb the cone stands in the parking lane in front of the post.
      if (curbside) cone.position.set(2.2, 0, CURB_POST_BACK_M + 1.2);
      else cone.position.x += s.carOffsetX ?? 0;
      g.add(cone);
    }
    // The virtual status sign floats over the spot (a large spot: over its
    // middle; at a curb: over the parking lane), clear of the charger and a car.
    let virtualSign: THREE.Sprite | null = null;
    if (s.virtualSign != null) {
      virtualSign = scn.virtualSignSprite(s.virtualSign, s.id);
      if (largeSpot && s.free != null) {
        const rects = freeSpotRects(s.spots ?? 1, freeSpotTypeOf(s.free));
        const rect = rects[Math.min(rects.length - 1, s.propSpot ?? 0)] ?? rects[0];
        virtualSign.position.set(
          rect != null ? (rect.minX + rect.maxX) / 2 : 0,
          VIRTUAL_SIGN_Y_M + 1.5,
          rect != null ? (rect.minZ + rect.maxZ) / 2 : 2.6,
        );
      } else if (curbside) {
        virtualSign.position.set(2.2, VIRTUAL_SIGN_Y_M, CURB_POST_BACK_M + 1.2);
      } else {
        virtualSign.position.set(
          // A custom site keeps it in the spot of its reserved or in-use EVSE (`carOffsetX`).
          s.stallCars != null && s.free == null ? 0 : (s.carOffsetX ?? 0),
          VIRTUAL_SIGN_Y_M,
          2.6,
        );
      }
      g.add(virtualSign);
    }
    g.traverse((o) => {
      o.userData['stationId'] = s.id;
    });
    // The 2D plan symbol draws the station in its state color (`designer/plan-symbols.ts`).
    g.userData['stateColor'] = s.lightColor;
    // A turned row faces the lane before it, a free station turns by its own
    // turn: the charger, its props, card readers and back panel all turn with the group.
    const pose = scn.poseOf(s);
    g.position.copy(scn.lotPoint(pose.point));
    g.rotation.y = pose.turn;
    return {
      group: g,
      ring,
      light,
      glow,
      top,
      labelZ,
      avatarAnchor,
      stallAvatarAnchors,
      virtualSign,
      station: s,
    };
  }
}
