// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The AC wall box of German and other EU sites: the generic wall box body
// (`addWallBoxBody`) with a Type 2 socket-outlet per port where the tethered
// box docks its handle, no cable, gland or hook. The driver brings the cable
// (Mode 3) and plugs it into the socket (AFIR Annex II 1.1: "socket-outlets
// or vehicle connectors of Type 2"). Derived: the
// socket takes the dock's place low on the front, under the status ring. Its
// body kit; the scene adds the plug and cable of a charging car, the ring
// readers, the plates, the labels and the glow.

import { ModelParts, type Vec3 } from '../../site-layout-model-kit';
import {
  AC_WALL_BOX,
  addWallBoxBody,
  wallBoxFrontTilt,
  wallBoxFrontZ,
  wallBoxPortX,
  wallBoxWidth,
  type WallBoxKit,
  type WallBoxPorts,
  type WallBoxSlot,
} from '../generic/site-layout-model-wall-box';
import { TYPE2_SOCKET, addType2Socket, type2SocketMount } from './site-layout-model-type2-socket';

/** The height of each port's socket and status ring from the box bottom: the tethered box's dock and ring. */
function heights(ports: WallBoxPorts): { socket: number; ring: number } {
  const w = AC_WALL_BOX;
  return ports === 2
    ? { socket: w.dual.dockFromBottomM, ring: w.dual.ringFromBottomM }
    : { socket: w.dock.centerFromBottomM, ring: w.ring.centerFromBottomM };
}

/**
 * The box bottom above grade that puts the socket and the ring reader of
 * each port inside the region's reach range above the walking surface
 * `floorM` (Germany: 0.85 to 1.05 m at the element centre, CIAG 1.0
 * 5.1.1.1, the socket included): the middle between the socket and the ring
 * at the middle of the range. Derived: on the 0.12 m sidewalk 0.885 m (one
 * port: the socket 0.885 m, the ring 1.015 m above the walk), 0.8975 m (two
 * ports: 0.89 m and 1.015 m).
 */
export function socketWallBoxBottomM(
  ports: WallBoxPorts,
  reach: { min: number; max: number },
  floorM: number,
): number {
  const h = heights(ports);
  return floorM + (reach.min + reach.max) / 2 - (h.socket + h.ring) / 2;
}

/**
 * Where the socket of port `evse` sits (EVSE 1 on the left of a two-port
 * box): its center and the plane its 7 mm face panel stands on, so its
 * flange lies on the front plate at that height.
 */
export function socketWallBoxSocketAt(
  bottomM: number,
  ports: WallBoxPorts,
  evse: number,
): { x: number; y: number; baseZ: number } {
  const t = heights(ports).socket;
  const side: -1 | 1 = evse === 0 ? -1 : 1;
  return {
    x: ports === 2 ? wallBoxPortX(2, side) : 0,
    y: bottomM + t,
    baseZ: wallBoxFrontZ(t) + AC_WALL_BOX.frontPlate.thicknessM - TYPE2_SOCKET.panelM,
  };
}

/** The mounting point of port `evse`'s socket for `holsterPose` (`type2SocketMount`), in the box frame. */
export function socketWallBoxMount(bottomM: number, ports: WallBoxPorts, evse: number): Vec3 {
  const at = socketWallBoxSocketAt(bottomM, ports, evse);
  return type2SocketMount(at.x, at.y, at.baseZ);
}

/**
 * Where port `evse`'s EN 17186 label sits: on the front plate beside its
 * socket's flange on the box's outer side (a one-port box's on the left),
 * at the socket's height ("adjacent to the socket-outlet", AFIR Annex II
 * 10.2): the ring and its tap line fill the front above the flange. Derived:
 * 4 mm clear of the flange, inside the body's width.
 */
export function socketWallBoxLabelAt(
  bottomM: number,
  ports: WallBoxPorts,
  evse: number,
  labelWidthM: number,
): { at: Vec3; tiltX: number } {
  const t = heights(ports).socket;
  const at = socketWallBoxSocketAt(bottomM, ports, evse);
  const out: -1 | 1 = ports === 2 && evse === 1 ? 1 : -1;
  return {
    at: [
      at.x + out * (TYPE2_SOCKET.flangeRM + 0.004 + labelWidthM / 2),
      bottomM + t,
      wallBoxFrontZ(t) + AC_WALL_BOX.frontPlate.thicknessM,
    ],
    tiltX: wallBoxFrontTilt(t),
  };
}

/** The half width of a box of `ports` (the labels stay inside it). */
export function socketWallBoxHalfWidth(ports: WallBoxPorts): number {
  return wallBoxWidth(ports) / 2;
}

/** The socket wall box with its bottom `bottomM` above grade and `ports` sockets. */
export function createSocketWallBoxKit(bottomM: number, ports: WallBoxPorts = 1): WallBoxKit {
  const p = new ModelParts<WallBoxSlot>();
  addWallBoxBody(p, bottomM, ports);
  for (let evse = 0; evse < ports; evse += 1) {
    const at = socketWallBoxSocketAt(bottomM, ports, evse);
    addType2Socket(p, { trim: 'bezel', rubber: 'rubber', metal: 'metal' }, at.x, at.y, at.baseZ);
  }
  return p.kit();
}
