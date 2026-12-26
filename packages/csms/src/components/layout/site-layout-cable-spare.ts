// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A plugged charging cable keeps its spare length at the charger: a driver pulls the cable off
// its hook only as far as
// the car's port needs, so the cable lays just the length it needs from its
// gland to the port and the rest stays in hanging turns on its J hook, the way
// the idle cable hangs. Never a long loop across the grass or the stall.
// Pure: no three.js.

import {
  bottomRadiusSteps,
  coilDropRange,
  coilRun,
  type CoilInput,
  type CoilPlace,
} from './site-layout-cable-coil';
import { drawnSelfClearance } from './site-layout-cable-curve';
import { tightestBend } from './site-layout-cable-relax';
import {
  AC_HOOK_TURNS,
  COIL_GROUND_CLEARANCE_M,
  DC_HOOK_TURNS,
  acCoilPlace,
  acGlandRun,
  dcCoilPlace,
  dcGlandOut,
  routeLength,
} from './site-layout-charger-cables';
import type { SurfaceAt } from './site-layout-cable-surface';
import { CONNECTOR_SPECS, type ConnectorKind } from './site-layout-connectors';
import type { Vec3 } from './site-layout-model-kit';
import { cableOutOfGland } from './regions/generic/site-layout-model-cable-gland';
import { dcGland } from './regions/generic/site-layout-model-dc-dispenser';
import { sidewalkHookTurns } from './regions/generic/site-layout-model-cable-hook';
import {
  SATELLITE_HANGER,
  satelliteCoilPlace,
  satelliteGland,
} from './site-layout-satellite-cables';

/** A route from the cable's anchor run (`from`) to the handle in the car's port. */
export interface SpareRoute {
  points: Vec3[];
  /** Whether the cable's length reaches the port. */
  reaches: boolean;
}

export interface SpareCable extends SpareRoute {
  /** The turns left on the hook (0: the cable comes straight off its gland). */
  turns: number;
  /** The length from where the cable leaves its gland run or its hook to the handle in the port. */
  laidM: number;
  /** The length the cable needs from its gland straight to the port, without turns. */
  neededM: number;
}

/**
 * Where the last turn leaves for the car: down the far side of the hook (pi;
 * one "turn" is then the cable laid over the hook and down its far side) or
 * off the bottom toward the entry side (pi / 2); `spareCable` tries the one
 * whose route to the port is shorter first.
 */
const OFF_ANGLES = [Math.PI, (3 * Math.PI) / 4, Math.PI / 2, Math.PI / 4] as const;

/** Samples over the turns' drop range, then bisection steps inside one: the drawn length within 0.1 mm. */
const DROP_SAMPLES = 8;
const DROP_STEPS = 18;

/** The index in `points` nearest the last point of the coil (where the cable leaves the hook). */
function footIndex(points: readonly Vec3[], coil: readonly Vec3[]): number {
  const foot = coil[coil.length - 1];
  if (foot == null) return 0;
  let best = 0;
  let bestD = Infinity;
  points.forEach((p, i) => {
    const dd = Math.hypot(p[0] - foot[0], p[1] - foot[1], p[2] - foot[2]);
    if (dd < bestD) {
      bestD = dd;
      best = i;
    }
  });
  return best;
}

/** No part of a plugged cable bends tighter than this many diameters past its gland run (as idle, `site-layout-cable-bends.test.ts`). */
const MIN_BEND_RATIO = 1.9;

/**
 * The plugged cable of `lengthM`: from its gland (`coil.entry`) to the port
 * by the route it needs (`route(from)`, no slack), its spare length on its
 * hook (`coil`): as many whole turns as the hook takes (`maxTurns`, fewer
 * when the spare is short), their drop solved so the drawn cable has the
 * length, the first way onto the hook (`coil`, `otherEntries`) and turns'
 * bottom (`bottomRadii`) whose coil clears itself (`SELF_CLEARANCE_MIN_RATIO`)
 * and bends no tighter than 1.9 diameters. A spare no such coil takes (too
 * short to go over the hook) lies along the route (`route(from, lengthM)`),
 * a spare longer than the turns hold too. A cable whose needed route is longer than
 * the cable does not reach (`reaches` false); the caller picks a nearer
 * holster.
 */
export function spareCable(
  o: SpareHook & {
    lengthM: number;
    /** Only the needed route from the gland (no turns solved): to compare holsters. */
    neededOnly?: boolean;
    /**
     * The route from `from` (the gland run or the coil) to the port: without
     * `lengthM` only the length it needs; with it the whole length, a spare in
     * a bow along the ground (`span`: or spanning through the air, for a cable
     * whose ground route is longer than the cable).
     */
    route: (from: readonly Vec3[], lengthM?: number, span?: boolean) => SpareRoute;
  },
): SpareCable {
  const direct = o.route(o.coil.entry);
  const neededM = routeLength(direct.points);
  const laid = (points: readonly Vec3[], from: readonly Vec3[]): number =>
    routeLength(points) - routeLength(from);
  if (o.neededOnly === true) {
    return { ...direct, turns: 0, neededM, laidM: laid(direct.points, o.coil.entry) };
  }
  if (!direct.reaches || neededM > o.lengthM) {
    // Too long on the ground: the cable lifts and spans to the port where it can,
    // at its whole length (`reaches` false when even that falls short).
    const spans = o.route(o.coil.entry, o.lengthM, true);
    return { ...spans, turns: 0, neededM, laidM: laid(spans.points, o.coil.entry) };
  }
  const d = o.coil.cableDiameterM;
  const radii = o.bottomRadii ?? [o.coil.bottomRadiusM ?? Math.max(0.12, o.coil.place.r1)];
  let most: { coil: CoilInput; turns: number; off: number; dropM: number } | null = null;
  const entries = [o.coil, ...(o.otherEntries ?? []).map((e) => ({ ...o.coil, ...e }))];
  for (let turns = o.maxTurns; turns >= 1; turns -= 1) {
    for (const [entryCoil, r2] of entries.flatMap((e) => radii.map((r) => [e, r] as const))) {
      const coil: CoilInput = { ...entryCoil, bottomRadiusM: r2 };
      const drawn = (drop: number, off: number): Vec3[] =>
        o.route(coilRun(coil, turns, drop, off).points).points;
      for (const off of OFF_ANGLES) {
        // Over the hook and down its far side needs no least drop.
        const range = coilDropRange(coil, off === Math.PI ? 0 : 0.05);
        if (range.maxM < range.minM) continue;
        // The drawn length need not grow with the drop (a lower foot shortens the way
        // to the port): sample the range, then bisect the first step that brackets it.
        const at = (drop: number): number => routeLength(drawn(drop, off)) - o.lengthM;
        const drops = Array.from(
          { length: DROP_SAMPLES + 1 },
          (_, k) => range.minM + ((range.maxM - range.minM) * k) / DROP_SAMPLES,
        );
        const gaps = drops.map(at);
        const k = gaps.findIndex((g, i) => i > 0 && (gaps[i - 1] ?? 0) * g <= 0);
        if (k < 0) {
          // The turns at the floor take less than the spare: kept when they clear themselves.
          if (most == null && gaps.every((g) => g < 0)) {
            const full = drawn(range.maxM, off);
            if (drawnSelfClearance(full, d) >= d) most = { coil, turns, off, dropM: range.maxM };
          }
          continue;
        }
        let lo = drops[k - 1] ?? range.minM;
        let hi = drops[k] ?? range.maxM;
        const rising = (gaps[k] ?? 0) >= (gaps[k - 1] ?? 0);
        for (let step = 0; step < DROP_STEPS; step += 1) {
          const mid = (lo + hi) / 2;
          if (at(mid) < 0 === rising) lo = mid;
          else hi = mid;
        }
        const dropM = (lo + hi) / 2;
        const points = drawn(dropM, off);
        // A step in the route (a jump in where it touches down) can leave the bracket short.
        if (Math.abs(routeLength(points) - o.lengthM) > 0.01 * o.lengthM) continue;
        const coilPoints = coilRun(coil, turns, dropM, off).points;
        // A diameter apart, center to center, on the curve the scene draws.
        const clear = drawnSelfClearance(points, d) / d;
        // The bends of the coil and the way off it (the route beyond keeps its own).
        const bend =
          tightestBend(points, o.coil.entry.length, footIndex(points, coilPoints) + 8) /
          (MIN_BEND_RATIO * d);
        if (clear >= 1 && bend >= 1) {
          return { points, reaches: true, turns, neededM, laidM: laid(points, coilPoints) };
        }
      }
    }
  }
  // More spare than the turns hold at the floor (the rest along the route from
  // the turns), or too little to go over the hook (along the route from the
  // gland): on the ground or spanning, whichever keeps clear of itself.
  const from =
    most != null ? coilRun(most.coil, most.turns, most.dropM, most.off).points : o.coil.entry;
  const ways = [o.route(from, o.lengthM), o.route(from, o.lengthM, true)].map((way) => ({
    way,
    clear: drawnSelfClearance(way.points, d),
  }));
  const pick = ways.find((w) => w.clear >= d) ?? ways.sort((a, b) => b.clear - a.clear)[0];
  const way = pick?.way ?? o.route(from, o.lengthM);
  return { ...way, turns: most?.turns ?? 0, neededM, laidM: laid(way.points, from) };
}

/** The hook of a plugged cable: its coil and how many turns the hook takes. */
export interface SpareHook {
  coil: CoilInput;
  maxTurns: number;
  /** The turns' bottom radii to try, the first that keeps the cable clear of itself wins (as the idle coil). */
  bottomRadii?: readonly number[];
  /**
   * Other ways from the gland onto the hook, tried after `coil` (a gland that
   * bends up to the hook: a shorter way on, so a short spare still takes it).
   */
  otherEntries?: ReadonlyArray<Partial<CoilInput>>;
}

/** The floor a cable's turns hang over: `COIL_GROUND_CLEARANCE_M` over the ground under the hook. */
function floorUnder(place: CoilPlace, surface: SurfaceAt, cableDiameterM: number): number {
  return surface(place.center[0], place.center[2]) + cableDiameterM / 2 + COIL_GROUND_CLEARANCE_M;
}

/** A DC dispenser holster's hook (`dcCoilPlace`), the cable out of its gland, at most two turns. */
export function dcSpareHook(
  side: -1 | 1,
  backM: number,
  kind: ConnectorKind,
  surface: SurfaceAt,
): SpareHook {
  const d = CONNECTOR_SPECS[kind].cableDiameterM;
  const place = dcCoilPlace(side, backM, kind);
  const gland = dcGland(side, backM);
  return {
    coil: {
      entry: dcGlandOut(side, backM, kind),
      place,
      cableDiameterM: d,
      floorY: floorUnder(place, surface, d),
      entryHeading: [0, -1, 0],
    },
    // Bent up out of its gland straight onto the hook (a short spare).
    otherEntries: [
      { entry: cableOutOfGland(gland.at, gland.axis, d, [0, 1, 0]), entryHeading: [0, 1, 0] },
    ],
    maxTurns: DC_HOOK_TURNS,
    // As the idle cable: 0.12 to 0.36 m (`dcHolsterCable`).
    bottomRadii: bottomRadiusSteps(0.12, 0.36),
  };
}

/** An AC pedestal or curb post hook on `side` (`acCoilPlace`), the cable down from its gland and up the hook's front. */
export function acSpareHook(
  glandX: number,
  side: -1 | 1,
  cableDiameterM: number,
  surface: SurfaceAt,
): SpareHook {
  const d = cableDiameterM;
  const place = acCoilPlace(side, d);
  return {
    coil: {
      entry: acGlandRun(glandX, side, d),
      place,
      cableDiameterM: d,
      floorY: floorUnder(place, surface, d),
      enterFrom: 'side',
      entryBehindFirstTurn: true,
      entryHeading: [0, -1, 0],
    },
    maxTurns: sidewalkHookTurns(AC_HOOK_TURNS, d),
    // As the idle cable: as open as the top bend, then 0.15 to 0.3 m (`acHolsterCable`).
    bottomRadii: [Math.max(0.12, place.r1), ...bottomRadiusSteps(0.15, 0.3)],
  };
}

/** A split satellite's hook on `side` at `dx` across the station, the cable down out of its low gland. */
export function satelliteSpareHook(
  dx: number,
  side: -1 | 1,
  kind: ConnectorKind,
  surface: SurfaceAt,
): SpareHook {
  const d = CONNECTOR_SPECS[kind].cableDiameterM;
  const local = satelliteCoilPlace(side, kind);
  const shift = (p: Vec3): Vec3 => [p[0] + dx, p[1], p[2]];
  const place: CoilPlace = { ...local, center: shift(local.center) };
  const gland = satelliteGland(side);
  return {
    coil: {
      entry: cableOutOfGland(gland.at, gland.axis, d, [0, -1, 0]).map(shift),
      place,
      cableDiameterM: d,
      floorY: floorUnder(place, surface, d),
      entryHeading: [0, -1, 0],
    },
    // Bent up out of its low gland onto the hook, as a thick idle cable does.
    otherEntries: [
      {
        entry: cableOutOfGland(gland.at, gland.axis, d, [0, 1, 0]).map(shift),
        entryHeading: [0, 1, 0],
      },
    ],
    maxTurns: SATELLITE_HANGER.turnsPerCable,
    // As the idle cable: 0.12 to 0.3 m (`satelliteHolsterCable`).
    bottomRadii: bottomRadiusSteps(0.12, 0.3),
  };
}
