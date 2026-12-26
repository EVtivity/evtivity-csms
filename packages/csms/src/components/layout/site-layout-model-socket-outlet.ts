// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A charging socket outlet, generic: the round housing, the recessed insert
// in the face outline of its connector type with every contact opening, and
// the hinged lid flipped up over it. A charger without a tethered cable
// shows this where the driver plugs in their own cable. Frame: the face
// center on the origin, facing +z.

import {
  ModelParts,
  cylG,
  frontProfileG,
  latheG,
  type ModelKit,
  type Pt,
} from './site-layout-model-kit';
import type { ChargerSlot } from './regions/generic/site-layout-model-charger-parts';
import type { ConnectorContact } from '@evtivity/lib/connector-faces';
import { CONNECTOR_SPECS, type ConnectorKind } from './site-layout-connectors';

/**
 * IEC 62196-2 Type 2 socket outlet: the 63 mm insert face with a flat top
 * and its seven contacts (the Type 2 face of `TYPE2_CONTACTS`, measured off
 * the Phoenix Contact EV-T2G3C drawing). Derived: the housing 10 mm beyond
 * the face on every side (a 83 mm ring), 30 mm deep; the lid the housing's
 * size, hinged at its top and open 110 degrees so it stands over the socket.
 */
export const SOCKET_OUTLET = {
  faceRadiusM: 0.0315,
  flatTopM: 0.025,
  housingRadiusM: 0.0415,
  depthM: 0.03,
  recessM: 0.008,
  lid: { thickM: 0.006, openRad: (110 * Math.PI) / 180 },
} as const;

/** The insert outline: round, cut flat at the top (the Type 2 face; other kinds round). */
function faceOutline(kind: ConnectorKind): Pt[] {
  const r = SOCKET_OUTLET.faceRadiusM;
  const top = kind === 'type2' ? SOCKET_OUTLET.flatTopM : r;
  const n = 28;
  const out: Pt[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
    out.push([Math.cos(a) * r, Math.min(top, Math.sin(a) * r)]);
  }
  return out;
}

/** The contact openings of the face, from the connector's own table. */
function contactsOf(kind: ConnectorKind): readonly ConnectorContact[] {
  return CONNECTOR_SPECS[kind].contacts;
}

export function createSocketOutletKit(kind: ConnectorKind): ModelKit<ChargerSlot> {
  const o = SOCKET_OUTLET;
  const p = new ModelParts<ChargerSlot>();
  // The housing: a lathed ring, open in the middle, its rim rounded.
  p.add(
    'trim',
    latheG(
      [
        [o.faceRadiusM + 0.002, 0],
        [o.housingRadiusM - 0.004, 0],
        [o.housingRadiusM, -0.004],
        [o.housingRadiusM, -o.depthM],
        [o.faceRadiusM + 0.002, -o.depthM],
      ],
      28,
    ),
    { rot: [Math.PI / 2, 0, 0] },
  );
  // The insert recessed in the ring, its face outline of the connector type.
  p.add('shell', frontProfileG(faceOutline(kind), 0.012), { at: [0, 0, -o.recessM - 0.006] });
  for (const c of contactsOf(kind)) {
    p.add('rubber', cylG(c.d / 2 + 0.0008, c.d / 2 + 0.0008, 0.004, 10), {
      at: [c.x, c.y, -o.recessM + 0.0005],
      rot: [Math.PI / 2, 0, 0],
    });
    p.add('metal', cylG(c.d / 4, c.d / 4, 0.003, 8), {
      at: [c.x, c.y, -o.recessM - 0.001],
      rot: [Math.PI / 2, 0, 0],
    });
  }
  // The lid on its hinge above the ring, flipped up.
  const hingeY = o.housingRadiusM;
  const lid = new ModelParts<ChargerSlot>();
  lid.add('trim', cylG(o.housingRadiusM, o.housingRadiusM, o.lid.thickM, 28), {
    at: [0, -o.housingRadiusM, o.lid.thickM / 2],
    rot: [Math.PI / 2, 0, 0],
  });
  p.addAll(lid, { at: [0, hingeY, 0.004], rot: [-o.lid.openRad, 0, 0] });
  p.add('metal', cylG(0.004, 0.004, 0.03, 8), {
    at: [0, hingeY, 0.004],
    rot: [0, 0, Math.PI / 2],
  });
  return p.kit();
}
