// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The AC socket pedestal of German and other EU sites: a slim cabinet with
// one or two Type 2 socket-outlets with shutters on its front, no holstered
// cable. The driver brings the cable (Mode 3) and plugs it into the socket.
// Its body kit; the scene adds the plug and cable of a charging car, the
// readers, the plates, the labels, the logo and the glow.

import * as THREE from 'three';
import {
  ModelParts,
  boxG,
  cylG,
  frontProfileG,
  planPrismG,
  sideProfileG,
  torusG,
} from '../../site-layout-model-kit';
import type { Vec3 } from '../../site-layout-model-kit';
import { TYPE2_SOCKET, addType2Socket, type2SocketMount } from './site-layout-model-type2-socket';
import {
  arc,
  roundedRect,
  type ChargerKit,
  type ChargerSlot,
} from '../generic/site-layout-model-charger-parts';
import type { EvsePlateMount } from '../generic/site-layout-model-evse-plate';
import { RFID_PAD } from '../generic/site-layout-model-rfid-pad';
import { UNIT_PLATE } from '../generic/site-layout-model-unit-plate';

/**
 * A generic AC pedestal with two Type 2 socket-outlets (AFIR Annex II 1.1:
 * "socket-outlets or vehicle connectors of Type 2 (EN 62196-2:2017)"). Its
 * envelope is the median of three published socket pedestals, derived (H x
 * W x D, mm): Mennekes AMEDIO Twin 1362 x 353.4 x 253.4 (data sheet via SWM,
 * "Ladebuchse 2x Steckertyp 2"), Hager witty park 2 XVG222SQD 1480 x 320 x
 * 210 (catalogue page, 2 Type 2 socket points) and ABL eMC2 1460 x 440 x 200
 * (secondary, two internal Type 2 sockets), so 1460 high, 353 wide and 210
 * deep. One cabinet from a cast foot to its rounded top (the class has no
 * head on a column). The heights on its front are derived from the reach
 * range of German charging points, 0.85 to 1.05 m measured at the centre of
 * each control, the sockets included (CIAG Leitfaden barrierefreie
 * Ladeinfrastruktur 1.0, 5.1.1.1; DIN SPEC 91504 850 to 1050 mm in the 2025
 * Commission guideline, Table 3): the socket centres at 0.88 m, their labels
 * just above them and the RFID pads above those at 1.03 m; a status lens per port over its pad, the 5.7
 * in screen of the AC class above the lenses.
 */
export const AC_SOCKET_PEDESTAL = {
  heightM: 1.46,
  widthM: 0.353,
  depthM: 0.21,
  /** The front plane (the body centered on the station origin). */
  frontZ: 0.105,
  foot: { widthM: 0.39, depthM: 0.25, heightM: 0.04 },
  /** The socket centres: inside the 0.85 to 1.05 m reach range. */
  socketY: 0.88,
  /** Each socket of a two-port front this far out from the middle; one port stands in the middle. */
  portX: 0.085,
  /** The socket collar stands this far proud of the front; the plug seats in it as in a holster. */
  collarM: TYPE2_SOCKET.collarM,
  /** The RFID pad centres, inside the reach range, over the sockets. */
  padY: 1.03,
  lensY: 1.135,
  lensR: 0.025,
  screen: { y: 1.32, widthM: 0.116, heightM: 0.087 },
} as const;

/** The x of each port's socket (EVSE order: left, right; one port in the middle). */
export function socketPortXs(ports: 1 | 2): number[] {
  return ports === 2 ? [-AC_SOCKET_PEDESTAL.portX, AC_SOCKET_PEDESTAL.portX] : [0];
}

/**
 * The mounting point of a port's socket, in the frame of `holsterPose`: the
 * collar mouth stands `HOLSTER_DEPTH_M` in front of it, so a plug seats in
 * the socket exactly as a handle seats in a holster (facing +z, level).
 */
export function socketMount(ports: 1 | 2, evse: number): Vec3 {
  const a = AC_SOCKET_PEDESTAL;
  return type2SocketMount(socketPortXs(ports)[evse] ?? 0, a.socketY, a.frontZ);
}

/** Where each port's RFID pad mounts, on the face panel (7 mm proud of the front). */
export function socketRfidPads(ports: 1 | 2): Vec3[] {
  const a = AC_SOCKET_PEDESTAL;
  return socketPortXs(ports).map((x) => [x, a.padY, a.frontZ + 0.007] as const);
}

/** The centre of each port's status lens. */
export function socketLensAt(ports: 1 | 2): Vec3[] {
  const a = AC_SOCKET_PEDESTAL;
  return socketPortXs(ports).map((x) => [x, a.lensY, a.frontZ + 0.006] as const);
}

/** A status lens dome, facing +z, centered on its own origin (the light the scene colors). */
export function socketLensGeometry(): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(
    AC_SOCKET_PEDESTAL.lensR - 0.004,
    16,
    4,
    0,
    Math.PI * 2,
    0,
    Math.PI / 2,
  );
  g.rotateX(Math.PI / 2);
  g.scale(1, 1, 0.35);
  return g;
}

/** The outer radius of a socket's flange on the face panel. */
export const SOCKET_FLANGE_R_M = TYPE2_SOCKET.flangeRM;

/**
 * The EN 17186 label of a port's socket: on the face panel just above the
 * socket's flange (clear of the charging glow on it), centered over it, where a plug hanging in the socket
 * leaves it in view ("adjacent to the socket-outlet", AFIR Annex II 10.2;
 * DCP, EV labelling for operators).
 */
export function socketLabelAt(ports: 1 | 2, evse: number, labelHeightM: number): Vec3 {
  const a = AC_SOCKET_PEDESTAL;
  const x = socketPortXs(ports)[evse] ?? 0;
  return [x, a.socketY + SOCKET_FLANGE_R_M + 0.012 + labelHeightM / 2, a.frontZ + 0.0075];
}

/**
 * The EVSE plate of the port on `side` of a two-port pedestal: on its side
 * wall, centered in depth, at 1.2 m, above the socket's plug, facing the
 * port's stall (derived).
 */
export function socketEvsePlate(side: -1 | 1): EvsePlateMount {
  return { at: [side * (AC_SOCKET_PEDESTAL.widthM / 2), 1.2, 0], turnY: side * (Math.PI / 2) };
}

/**
 * A unit charger's box number plate on the front: between the status lenses'
 * bezels and the screen bezel, centered (derived).
 */
export function socketPedestalUnitPlate(): EvsePlateMount {
  const a = AC_SOCKET_PEDESTAL;
  const lensTop = a.lensY + a.lensR + 0.007;
  const screenBottom = a.screen.y - a.screen.heightM / 2 - 0.02;
  return { at: [0, (lensTop + screenBottom) / 2, a.frontZ + 0.007], turnY: 0 };
}

/**
 * The socket pedestal kit with `ports` (1 or 2) socket-outlets and status
 * lenses. No cable gland and no hook: the cable is the driver's own.
 */
export function createAcSocketPedestalKit(ports: 1 | 2): ChargerKit {
  const a = AC_SOCKET_PEDESTAL;
  const p = new ModelParts<ChargerSlot>();
  const f = a.foot;
  // The cast foot and its four anchor bolts with nuts.
  p.add('trim', planPrismG(roundedRect(f.widthM, f.depthM, 0.04), f.heightM, 0.008));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      p.add('metal', cylG(0.012, 0.012, 0.01, 6), {
        at: [sx * 0.16, f.heightM + 0.005, sz * 0.095],
      });
    }
  }
  // The body: a side silhouette from the foot up, its top rounded at the front
  // and falling to the back (rain runs off behind), the vertical edges rounded.
  const front = a.frontZ;
  const back = -a.depthM / 2;
  const top = a.heightM;
  p.add(
    'shell',
    sideProfileG(
      [
        [back, f.heightM],
        [front - 0.02, f.heightM],
        ...arc(front - 0.02, f.heightM + 0.02, 0.02, -Math.PI / 2, 0, 3).slice(1),
        [front, top - 0.05],
        ...arc(front - 0.05, top - 0.05, 0.05, 0, Math.PI / 2, 5).slice(1),
        [back + 0.03, top - 0.015],
        [back, top - 0.03],
      ],
      a.widthM,
      0.03,
    ),
  );
  // A shadow groove round the body above the foot.
  p.add('trim', boxG(a.widthM - 0.05, 0.012, 0.004), { at: [0, 0.2, front + 0.001] });
  // The face panel (the AC accent) on the front, from below the sockets to over the screen.
  const panelBottom = a.socketY - 0.1;
  const panelTop = a.screen.y + 0.09;
  p.add('accent', frontProfileG(roundedRect(0.29, panelTop - panelBottom, 0.03), 0.008, 0.002), {
    at: [0, (panelTop + panelBottom) / 2, front + 0.003],
  });
  // The screen bezel, glass and rain hood.
  p.add(
    'trim',
    frontProfileG(
      roundedRect(a.screen.widthM + 0.04, a.screen.heightM + 0.04, 0.012),
      0.008,
      0.002,
    ),
    { at: [0, a.screen.y, front + 0.008] },
  );
  p.add('glass', boxG(a.screen.widthM, a.screen.heightM, 0.004), {
    at: [0, a.screen.y, front + 0.012],
  });
  p.add(
    'trim',
    sideProfileG(
      [
        [front, a.screen.y + 0.065],
        [front + 0.04, a.screen.y + 0.05],
        [front + 0.04, a.screen.y + 0.06],
        [front, a.screen.y + 0.085],
      ],
      a.screen.widthM + 0.07,
      0.003,
    ),
  );
  // A status lens per port in a chrome bezel: one port lit in the station state
  // color (the `light` slot); two ports each in its own EVSE's state, so the
  // scene adds those lenses (`socketLensAt`, `socketLensGeometry`).
  for (const at of socketLensAt(ports)) {
    p.add('metal', torusG(a.lensR, 0.006, 6, 20), { at: [at[0], at[1], front + 0.01] });
    if (ports === 1) p.add('light', socketLensGeometry(), { at });
  }
  for (const x of socketPortXs(ports)) {
    addType2Socket(p, { trim: 'trim', rubber: 'rubber', metal: 'metal' }, x, a.socketY, a.frontZ);
  }
  // Vent slots low on each side wall (a closed cabinet breathes through them).
  for (const side of [-1, 1]) {
    for (let k = 0; k < 4; k += 1) {
      p.add('trim', boxG(0.004, 0.008, 0.11), {
        at: [side * (a.widthM / 2 + 0.001), 0.32 + k * 0.025, -0.01],
      });
    }
  }
  return p.kit();
}

/** The pad and plate sizes the front layout leaves room for (checked by the model test). */
export const SOCKET_FRONT_PARTS = {
  padHalfM: RFID_PAD.windowM / 2 + RFID_PAD.bezelM,
  unitPlateHalfM: UNIT_PLATE.heightM / 2,
} as const;
