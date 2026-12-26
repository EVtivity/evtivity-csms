// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The details of a 3D layout car's body: the panel gaps of the doors (and the
// van's sliding door), the hood and the tailgate or trunk lid, flush door
// handles, the lamps, the intakes, the sill and wheel arch
// cladding and the plate, and the side windows of its greenhouse. Each is a
// patch in the coordinates of one side of the car that the body kit lays on its
// curved surface (site-layout-model-car-body.ts).

import type { CarBodyType, CarProfile, ProfilePoint } from '../../site-layout-car';
import type { Pt } from '../../site-layout-model-kit';
import {
  bodyPanel,
  roofLineAt,
  shutLine,
  type BodyDetail,
  type Greenhouse,
} from './site-layout-model-car-body';

/**
 * Sizes after common passenger car practice (no one maker): panel gaps
 * 4 to 6 mm (we draw 7 mm so they read at 3 m), a flush handle
 * about 160 by 26 mm, 130 mm below the beltline. The charge port door and inlet: site-layout-model-vehicle-inlet.ts.
 */
export const CAR_DOOR_DETAIL = {
  gapM: 0.007,
  handle: { lengthM: 0.16, heightM: 0.026, belowBeltM: 0.13 },
  /** The front door's length at the sill. */
  frontDoorM: 1.05,
  /** The window frames: over the belt, under the roof, round a pillar. */
  window: { beltM: 0.03, roofM: 0.05, pillarM: 0.035 },
} as const;

export interface CarDoorDetailInput {
  bodyType: CarBodyType;
  profile: CarProfile;
  /** Where along the car the B pillar stands. */
  bPillarU: number;
}

/** The top of the lower body at u: the highest profile segment over it. */
export function bodyTopAt(profile: CarProfile, u: number): number {
  let top = profile.bottom;
  for (let i = 1; i < profile.body.length; i += 1) {
    const a = profile.body[i - 1];
    const b = profile.body[i];
    if (a == null || b == null || b[0] <= a[0] || u < a[0] || u > b[0]) continue;
    top = Math.max(top, a[1] + ((b[1] - a[1]) * (u - a[0])) / (b[0] - a[0]));
  }
  return top;
}

/** The door shut lines along one side and where its handles are. */
export interface CarDoorSide {
  side: -1 | 1;
  seams: number[];
  handles: number[];
  /** A sliding door's track groove: from, to along the car. */
  track?: readonly [number, number];
}

export function carDoorLayout(input: CarDoorDetailInput): CarDoorSide[] {
  const p = input.profile;
  const g = p.glass;
  const windshieldBase = g[0] ?? [1.5, 1];
  const rearBase = g[g.length - 1] ?? [4.2, 1];
  const front = frontSeam(p);
  if (input.bodyType === 'van') {
    // A cab door about 1.05 m long, then a sliding door on the right.
    const cabEnd = windshieldBase[0] + 1.05;
    const slideEnd = cabEnd + 1.3;
    return [
      { side: -1, seams: [front, cabEnd], handles: [cabEnd - 0.2] },
      {
        side: 1,
        seams: [front, cabEnd, slideEnd],
        handles: [cabEnd - 0.2, cabEnd + 0.2],
        track: [slideEnd, rearBase[0] - 0.25],
      },
    ];
  }
  const rearEnd =
    input.bodyType === 'pickup_truck'
      ? rearBase[0] - 0.03
      : Math.min(p.rearAxle - p.wheelRadius - 0.12, rearBase[0] - 0.05);
  return ([-1, 1] as const).map((side) => ({
    side,
    seams: [front, input.bPillarU, rearEnd],
    handles: [input.bPillarU - 0.22, rearEnd - 0.2],
  }));
}

/** Where the front door starts: behind the wheel arch and the windshield base. */
function frontSeam(p: CarProfile): number {
  return Math.max(p.frontAxle + p.wheelRadius + 0.1, (p.glass[0]?.[0] ?? 1.5) - 0.1);
}

/** Where the B pillar stands: at the end of the front door. */
export function bPillarAt(p: CarProfile): number {
  return frontSeam(p) + CAR_DOOR_DETAIL.frontDoorM;
}

/** Where the rear side glass ends, before the last pillar: at the belt and at the roof, from the rear window. */
const LAST_PILLAR: Readonly<Record<CarBodyType, readonly [belt: number, roof: number]>> = {
  sedan: [0.42, 0.1],
  hatchback: [0.34, 0.24],
  suv: [0.2, 0.16],
  pickup_truck: [0.07, 0.06],
  van: [0.16, 0.12],
};

/** The side windows between the pillars and the dark pillars between them. */
export function carGreenhouse(
  bodyType: CarBodyType,
  p: CarProfile,
  edgeAt: (v: number) => number,
): Greenhouse {
  const w = CAR_DOOR_DETAIL.window;
  const g = p.glass;
  const base = g[0] ?? [1.5, 1];
  const front = g[1] ?? [2.2, 1.4];
  const rear = g[g.length - 2] ?? [3.5, 1.4];
  const back = g[g.length - 1] ?? [4.2, 1];
  const v0 = Math.max(base[1], back[1]) + w.beltM;
  const top = (u: number): number => roofLineAt(p, u) - w.roofM;
  // The front window follows the windshield pillar, its lower corner cut by the mirror base.
  const slope = (front[0] - base[0]) / (front[1] - base[1]);
  const aAt = (v: number): number => base[0] + (v - base[1]) * slope + 0.1;
  const doors = carDoorLayout({ bodyType, profile: p, bPillarU: bPillarAt(p) });
  const seams = (doors[1]?.seams ?? []).slice(1);
  const [cBelt, cRoof] = LAST_PILLAR[bodyType];
  const endBelt = back[0] - cBelt;
  const endRoof = rear[0] - cRoof;
  const windows: ProfilePoint[][] = [];
  const posts: Array<readonly [number, number]> = [];
  let from: number | null = null;
  for (const at of [...seams, null]) {
    const last = at == null || at > endRoof - 0.12;
    const u0 = from == null ? null : from + w.pillarM;
    const lowerEnd = last ? endBelt : at - w.pillarM;
    const upperEnd = last ? Math.min(endRoof, endBelt) : at - w.pillarM;
    const vEnd = top(upperEnd);
    if (u0 == null) {
      const vTop = top(aAt(front[1] - w.roofM));
      windows.push([
        [aAt(v0), v0],
        [lowerEnd, v0],
        [upperEnd, vEnd],
        [Math.min(aAt(vTop), upperEnd - 0.05), vTop],
      ]);
    } else {
      windows.push([
        [u0, v0],
        [lowerEnd, v0],
        [Math.max(upperEnd, u0 + 0.03), vEnd],
        [u0, top(u0)],
      ]);
    }
    if (last) break;
    posts.push([at - w.pillarM, at + w.pillarM]);
    from = at;
  }
  return { edgeAt, windows, pillars: posts };
}

/** A quadrilateral from its left and right edges: x and the bottom and top there. */
const quad = (
  x0: number,
  low0: number,
  high0: number,
  x1: number,
  low1: number,
  high1: number,
): [Pt, Pt, Pt, Pt] => [
  [x0, low0],
  [x1, low1],
  [x1, high1],
  [x0, high0],
];

/** Headlamps, grille and bumper of each front, each class its own (generic, no maker's face). */
function frontDetails(bodyType: CarBodyType, p: CarProfile): BodyDetail[] {
  const hw = p.width / 2;
  const x = (f: number): number => f * hw;
  const h = p.head[1];
  const low = p.bottom;
  const out: BodyDetail[] = [];
  const panel = (
    slot: BodyDetail['slot'],
    c: [Pt, Pt, Pt, Pt],
    n: number,
    m: number,
    lift: number,
  ): void => {
    out.push(bodyPanel(slot, 'front', c, n, m, lift));
  };
  const projector = (cx: number, cy: number, w: number, tall: number): void => {
    panel(
      'headlight',
      quad(x(cx), cy, cy + tall, x(cx + w), cy + 0.006, cy + tall + 0.006),
      5,
      1,
      0.018,
    );
  };
  if (bodyType === 'pickup_truck') {
    // An upright grille the full height of the nose between tall lamps, a steel bumper under it.
    panel('trim', quad(0, h - 0.27, h + 0.045, x(0.6), h - 0.27, h + 0.045), 4, 4, 0.006);
    for (const y of [-0.2, -0.1, 0]) {
      panel('rim', quad(0, h + y, h + y + 0.03, x(0.57), h + y, h + y + 0.03), 4, 1, 0.014);
    }
    panel('trim', quad(x(0.63), h - 0.25, h + 0.05, x(0.965), h - 0.22, h + 0.06), 10, 5, 0.007);
    panel(
      'headlight',
      quad(x(0.645), h - 0.235, h + 0.035, x(0.69), h - 0.235, h + 0.035),
      2,
      3,
      0.013,
    );
    projector(0.73, h - 0.035, 0.16, 0.05);
    projector(0.73, h - 0.15, 0.16, 0.05);
    panel('rim', quad(0, low + 0.13, low + 0.3, x(0.95), low + 0.15, low + 0.3), 16, 2, 0.022);
    panel('trim', quad(0, low + 0.02, low + 0.12, x(0.72), low + 0.04, low + 0.13), 6, 2, 0.02);
    return out;
  }
  if (bodyType === 'suv') {
    // A tall face: a slim light over each block lamp, a framed grille, cladding and a skid plate.
    panel('trim', quad(0, h - 0.23, h + 0.02, x(0.5), h - 0.2, h + 0.03), 6, 4, 0.006);
    for (const y of [-0.17, -0.1, -0.03]) {
      panel(
        'rim',
        quad(0, h + y, h + y + 0.014, x(0.47), h + y + 0.012, h + y + 0.026),
        6,
        1,
        0.012,
      );
    }
    panel(
      'headlight',
      quad(x(0.53), h + 0.015, h + 0.037, x(0.95), h + 0.035, h + 0.06),
      10,
      1,
      0.01,
    );
    panel('trim', quad(x(0.62), h - 0.17, h - 0.02, x(0.95), h - 0.15, h + 0.012), 8, 3, 0.007);
    projector(0.67, h - 0.12, 0.1, 0.06);
    projector(0.81, h - 0.115, 0.1, 0.06);
    panel('trim', quad(0, low + 0.04, low + 0.25, x(0.74), low + 0.06, low + 0.2), 8, 3, 0.012);
    panel('rim', quad(0, low + 0.03, low + 0.1, x(0.42), low + 0.05, low + 0.1), 5, 1, 0.014);
    return out;
  }
  if (bodyType === 'van') {
    // Tall lamps swept up into the fenders beside a wide, low grille.
    panel('trim', quad(x(0.62), h - 0.17, h - 0.03, x(0.965), h - 0.12, h + 0.1), 8, 4, 0.007);
    panel(
      'headlight',
      quad(x(0.64), h - 0.035, h - 0.012, x(0.95), h + 0.075, h + 0.097),
      8,
      1,
      0.012,
    );
    projector(0.69, h - 0.13, 0.11, 0.065);
    projector(0.83, h - 0.095, 0.09, 0.06);
    panel('trim', quad(0, h - 0.13, h - 0.03, x(0.58), h - 0.13, h - 0.035), 6, 2, 0.006);
    panel('rim', quad(0, h - 0.087, h - 0.073, x(0.56), h - 0.087, h - 0.073), 6, 1, 0.012);
    panel('trim', quad(0, low + 0.1, low + 0.27, x(0.68), low + 0.12, low + 0.25), 6, 3, 0.005);
    return out;
  }
  if (bodyType === 'hatchback') {
    // Round eyed: short tall lamps, a smooth nose and a wide mouth.
    panel('trim', quad(x(0.58), h - 0.1, h + 0.015, x(0.955), h - 0.07, h + 0.055), 10, 4, 0.007);
    panel(
      'headlight',
      quad(x(0.6), h - 0.092, h - 0.076, x(0.94), h - 0.062, h - 0.046),
      10,
      1,
      0.012,
    );
    projector(0.68, h - 0.05, 0.16, 0.06);
    panel('trim', quad(0, low + 0.09, low + 0.24, x(0.74), low + 0.13, low + 0.21), 7, 3, 0.005);
    panel('trim', quad(0, h - 0.045, h - 0.025, x(0.5), h - 0.05, h - 0.03), 5, 1, 0.005);
    return out;
  }
  // The sedan: slim lamps under a light line, joined by a dark band, a low mouth.
  panel('trim', quad(x(0.46), h - 0.043, h + 0.012, x(0.955), h + 0.007, h + 0.062), 14, 4, 0.007);
  panel(
    'headlight',
    quad(x(0.48), h - 0.006, h + 0.006, x(0.94), h + 0.044, h + 0.056),
    14,
    1,
    0.012,
  );
  projector(0.6, h - 0.008, 0.09, 0.024);
  projector(0.76, h + 0.007, 0.09, 0.024);
  panel('trim', quad(0, h - 0.03, h + 0.006, x(0.46), h - 0.03, h + 0.006), 6, 2, 0.005);
  panel('trim', quad(0, low + 0.1, low + 0.23, x(0.58), low + 0.12, low + 0.23), 6, 3, 0.005);
  panel('trim', quad(x(0.7), low + 0.13, low + 0.22, x(0.9), low + 0.16, low + 0.23), 4, 2, 0.005);
  return out;
}

/** The hood shut line and the dark cowl under the windshield. */
function hoodDetails(p: CarProfile): BodyDetail[] {
  const x = (f: number): number => (f * p.width) / 2;
  const cowl = p.glass[0]?.[0] ?? 1.5;
  // A blunt nose has its hood line close to the front edge.
  const lip = 0.17 - (p.noseWidth - 0.7) * 0.35;
  return [
    shutLine('top', [
      [0, lip],
      [x(0.5), lip + 0.03],
      [x(0.72), lip + 0.13],
      [x(0.79), Math.min(0.6, cowl - 0.2)],
      [x(0.8), cowl - 0.06],
    ]),
    bodyPanel(
      'trim',
      'top',
      [
        [0, cowl - 0.24],
        [x(0.8), cowl - 0.1],
        [x(0.84), cowl + 0.06],
        [0, cowl - 0.02],
      ],
      4,
      2,
      0.004,
    ),
  ];
}

/** Tail lamps, lid, plate and bumper of the back. */
function rearDetails(bodyType: CarBodyType, p: CarProfile): BodyDetail[] {
  const hw = p.width / 2;
  const x = (f: number): number => f * hw;
  const t = p.tail[1];
  const low = p.bottom;
  const out: BodyDetail[] = [];
  const panel = (
    slot: BodyDetail['slot'],
    c: [Pt, Pt, Pt, Pt],
    n: number,
    m: number,
    lift: number,
  ): void => {
    out.push(bodyPanel(slot, 'rear', c, n, m, lift));
  };
  const upright = bodyType === 'pickup_truck' || bodyType === 'van';
  const plateY = bodyType === 'pickup_truck' ? low + 0.13 : Math.max(low + 0.34, t - 0.26);
  if (upright) {
    // A lamp unit round the corner: a dark housing with the stop lamp over the clear
    // reverse lamp and the turn signal under it, each its own lens.
    const top = bodyTopAt(p, p.length - 0.25) - 0.08;
    const tall = bodyType === 'van' ? 0.42 : 0.34;
    const bottom = top - tall;
    panel('trim', quad(x(0.835), bottom, top, x(0.972), bottom, top), 4, 5, 0.007);
    const lens = (slot: BodyDetail['slot'], from: number, to: number): void => {
      panel(
        slot,
        quad(
          x(0.85),
          bottom + tall * from,
          bottom + tall * to,
          x(0.965),
          bottom + tall * from,
          bottom + tall * to,
        ),
        4,
        2,
        0.014,
      );
    };
    lens('taillight', 0.56, 0.965);
    lens('headlight', 0.37, 0.52);
    lens('taillight', 0.04, 0.33);
    out.push(
      shutLine('rear', [
        [x(0.815), low + 0.24],
        [x(0.815), top + 0.03],
      ]),
      shutLine('rear', [
        [0, low + 0.24],
        [x(0.815), low + 0.24],
      ]),
    );
    panel('trim', quad(0, top - 0.1, top - 0.05, x(0.12), top - 0.1, top - 0.05), 2, 1, 0.004);
    if (bodyType === 'pickup_truck') {
      // The steel step bumper.
      panel('rim', quad(0, low + 0.07, low + 0.21, x(0.95), low + 0.09, low + 0.21), 12, 2, 0.022);
    }
  } else {
    // A wide lamp unit in a dark housing with its reverse lamp, a light line between them.
    const deep = bodyType === 'sedan' ? 0.065 : 0.11;
    panel('trim', quad(x(0.5), t - deep, t + 0.012, x(0.96), t - deep, t + 0.032), 12, 3, 0.006);
    panel(
      'taillight',
      quad(x(0.52), t - deep * 0.45, t + 0.004, x(0.953), t - deep * 0.4, t + 0.024),
      12,
      2,
      0.012,
    );
    panel(
      'taillight',
      quad(x(0.7), t - deep * 0.92, t - deep * 0.55, x(0.95), t - deep * 0.92, t - deep * 0.5),
      7,
      1,
      0.012,
    );
    panel(
      'headlight',
      quad(x(0.53), t - deep * 0.9, t - deep * 0.57, x(0.68), t - deep * 0.9, t - deep * 0.57),
      4,
      1,
      0.012,
    );
    panel('taillight', quad(0, t - 0.03, t - 0.012, x(0.52), t - 0.03, t - 0.012), 5, 1, 0.006);
    out.push(
      shutLine('rear', [
        [0, plateY - 0.11],
        [x(0.6), plateY - 0.1],
        [x(0.72), plateY - 0.02],
        [x(0.74), t - deep - 0.02],
      ]),
    );
  }
  if (bodyType !== 'pickup_truck') {
    panel('trim', quad(0, low + 0.03, low + 0.17, x(0.8), low + 0.05, low + 0.17), 6, 2, 0.004);
  }
  const lift = bodyType === 'pickup_truck' ? 0.027 : 0.004;
  panel(
    'trim',
    quad(0, plateY - 0.07, plateY + 0.076, 0.165, plateY - 0.07, plateY + 0.076),
    2,
    2,
    lift,
  );
  // A blank plate, 12 by 6 in (the size of a US license plate, SAE J686).
  panel(
    'headlight',
    quad(0, plateY - 0.06, plateY + 0.066, 0.1525, plateY - 0.06, plateY + 0.066),
    1,
    1,
    lift + 0.006,
  );
  return out;
}

/** The lamps, intakes and shut lines of the front and the back. */
function endDetails(bodyType: CarBodyType, p: CarProfile): BodyDetail[] {
  return [...frontDetails(bodyType, p), ...hoodDetails(p), ...rearDetails(bodyType, p)];
}

/** The doors, handles and cladding along the sides. */
function sideDetails(input: CarDoorDetailInput): BodyDetail[] {
  const d = CAR_DOOR_DETAIL;
  const p = input.profile;
  const out: BodyDetail[] = [];
  const sill = p.bottom + 0.11;
  for (const s of carDoorLayout(input)) {
    const belt = (u: number): number => bodyTopAt(p, u) - 0.05;
    const rows = (u: number): Pt[] => [
      [u, sill],
      [u, (sill + belt(u)) / 2],
      [u, belt(u)],
    ];
    for (const u of s.seams) out.push(shutLine('side', rows(u), d.gapM, s.side));
    const first = Math.min(...s.seams);
    const last = Math.max(...s.seams);
    out.push(
      shutLine(
        'side',
        [
          [first, sill],
          [last, sill],
        ],
        d.gapM,
        s.side,
      ),
    );
    for (const u of s.handles) {
      const y = bodyTopAt(p, u) - d.handle.belowBeltM;
      const [l, h] = [d.handle.lengthM / 2, d.handle.heightM / 2];
      out.push({
        ...bodyPanel(
          'trim',
          'side',
          [
            [u - l, y - h],
            [u + l, y - h],
            [u + l, y + h],
            [u - l, y + h],
          ],
          2,
          1,
          0.01,
        ),
        only: s.side,
      });
    }
    if (s.track != null) {
      const [from, to] = s.track;
      out.push(
        shutLine(
          'side',
          [
            [from, belt(from) - 0.04],
            [to, belt(to) - 0.04],
          ],
          0.018,
          s.side,
        ),
      );
    }
  }
  if (input.bodyType === 'suv' || input.bodyType === 'pickup_truck' || input.bodyType === 'van') {
    // The unpainted cladding round the wheel arches.
    for (const axle of [p.frontAxle, p.rearAxle]) {
      out.push({
        slot: 'trim',
        side: 'side',
        n: 12,
        m: 1,
        lift: 0.007,
        at: (a, t) => {
          const r = p.wheelRadius + 0.057 + t * 0.05;
          const angle = Math.PI * a;
          return [
            axle - r * Math.cos(angle),
            Math.max(p.bottom + 0.012, p.wheelRadius + r * Math.sin(angle)),
          ];
        },
      });
    }
  }
  return out;
}

/** Every detail the body kit lays on a car. */
export function carBodyDetails(input: CarDoorDetailInput): BodyDetail[] {
  return [...endDetails(input.bodyType, input.profile), ...sideDetails(input)];
}
