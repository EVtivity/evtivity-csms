// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The scene is built again on every live status change and every edit; the
// cable of a car that did not change is laid once (it takes about 0.1 s each).
// What counts as an input, so an old cable never shows: the car (its body, its
// port, where it stands, nose in or backed in), the charger (its kind, plug,
// holster side, cable length, guards), and the ground around the charger (its
// place on the lot, its turn, the curbs, islands and pads).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cachedCable, CABLE_CACHE_MAX } from '../site-layout-cable-cache';
import { carPortInStation, parksBackedIn, type CarPort } from '../site-layout-cable';
import { plugRoute } from '../site-layout-cable-rest';
import { keyedSurface, tireFootprints, type SurfaceAt } from '../site-layout-cable-surface';
import { CAR_PROFILES, type CarBodyType } from '../site-layout-car';
import { handleCableEntry, plugYaw } from '../site-layout-connectors';
import { DC_CAR_FRONT_M } from '../site-layout-dc-bollards';
import { chargerPadRects, stationGround, type StationPose } from '../site-layout-ground';
import { US_LOT_DIMENSIONS, type Lot } from '../site-layout-grid';
import { standPlugCable, type StandPlug } from '../site-layout-plugged-route';

vi.mock('../site-layout-cable-rest', async (original) => {
  const real = await original<typeof import('../site-layout-cable-rest')>();
  return { ...real, plugRoute: vi.fn(real.plugRoute) };
});
const laid = vi.mocked(plugRoute);

const LOT: Lot = {
  siteType: 'parking_lot',
  dims: US_LOT_DIMENSIONS,
  rowLengths: [40, 40],
  cols: 40,
  rows: 2,
  spotW: 2.6,
  spotD: 5.5,
  lane: 7,
  pitch: 12.5,
  width: 104,
  depth: 18,
  facing: 0,
  mounting: 'wall',
  depot: null,
};
const groundAt = (pose: Partial<StationPose> = {}): SurfaceAt =>
  stationGround(LOT, { x: 52, z: 0.5, turn: 0, ...pose }, chargerPadRects('dc'));

interface Case {
  body?: CarBodyType;
  port?: CarPort;
  offsetX?: number;
  frontZ?: number;
  connector?: 'ccs1' | 'nacs';
  plug?: StandPlug;
  surface?: SurfaceAt;
}

/** A scene rebuild makes every argument again: nothing here is shared between two calls. */
function cable(c: Case = {}) {
  const profile = CAR_PROFILES[c.body ?? 'sedan'];
  const port = c.port ?? 'front_left';
  const offsetX = c.offsetX ?? 0;
  const frontZ = c.frontZ ?? DC_CAR_FRONT_M;
  const at = carPortInStation(profile, port, { x: offsetX, z: frontZ });
  const nose = port === 'front_center';
  const connector = c.connector ?? 'ccs1';
  const entry = handleCableEntry(at, plugYaw(at, offsetX, nose), connector);
  return standPlugCable({
    kind: 'dc',
    connector,
    at,
    entry: { lead: entry.lead, end: entry.end },
    nose,
    offsetX,
    frontZ,
    vehicle: profile,
    tires: (toCar) => tireFootprints(profile, toCar),
    backedIn: parksBackedIn(port),
    plug: { side: 1, ...c.plug },
    surface: c.surface ?? groundAt(),
  });
}

describe('cachedCable', () => {
  beforeEach(() => {
    cable();
    laid.mockClear();
  });

  it('lays a cable once: the same car, charger and ground answer the same cable', () => {
    const again = cable();
    expect(laid).not.toHaveBeenCalled();
    // As laid without the cache (a ground without a key is never cached).
    const ground = groundAt();
    expect(again).toEqual(cable({ surface: (x, z) => ground(x, z) }));
    expect(laid).toHaveBeenCalled();
  });

  it('shares the cable of two chargers whose surroundings are the same', () => {
    cable({ surface: groundAt({ x: 60 }) });
    expect(laid).not.toHaveBeenCalled();
  });

  it.each<[string, Case]>([
    ['the car moved sideways', { offsetX: 0.1 }],
    ['the car moved forward', { frontZ: DC_CAR_FRONT_M + 0.1 }],
    ['another car', { body: 'suv' }],
    ['another charge port', { port: 'rear_left' }],
    ['another plug', { connector: 'nacs' }],
    ['the other holster', { plug: { side: -1 } }],
    ['another cable length', { plug: { lengthM: 6 } }],
    ['another stall', { plug: { bounds: { minX: -1.3, maxX: 1.3 } } }],
    ['the charger moved to the end of the row', { surface: groundAt({ x: 1 }) }],
    ['the charger moved off its curb', { surface: groundAt({ z: 5 }) }],
    ['the charger turned', { surface: groundAt({ turn: Math.PI }) }],
    ['a pad that is gone', { surface: stationGround(LOT, { x: 52, z: 0.5, turn: 0 }, []) }],
  ])('lays it again for %s', (_name, change) => {
    cable(change);
    expect(laid).toHaveBeenCalled();
  });

  it('keeps at most CABLE_CACHE_MAX cables, the longest unused going first', () => {
    const lay = vi.fn(() => 0);
    const ground = keyedSurface('bound', () => 0);
    const nth = (n: number): number => cachedCable('bound', { n }, [ground], lay);
    for (let n = 0; n < CABLE_CACHE_MAX; n += 1) nth(n);
    nth(0);
    nth(CABLE_CACHE_MAX);
    lay.mockClear();
    nth(0);
    expect(lay).not.toHaveBeenCalled();
    nth(1);
    expect(lay).toHaveBeenCalledTimes(1);
  });
});
