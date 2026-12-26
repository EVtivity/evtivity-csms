// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// No sign post stands inside a solar carport pier, a bollard, a guard or a
// charger pad, on any demo site, in every region.
// The demo sites come from the JSON copy of the database package's demo plan
// (site-layout-demo-links.test.ts), each with its own carport rows and with a
// carport over every row of a parking lot.

import { describe, expect, it } from 'vitest';
import {
  accessibleChargingSpace,
  bayToPosition,
  effectiveLayoutSettings,
  freeSolarPlacement,
  freeSpotCount,
  placePowerEquipment,
  settlePairs,
  sharesSpotPair,
  solarCanopySize,
  splitDispenserCount,
  type FreePlacement,
  type LayoutPowerEquipment,
  type SiteLayoutSettings,
} from '@evtivity/lib/site-layout';
import type { SiteRegion } from '@evtivity/lib/site-region';
import demoSites from './fixtures/demo-layout-sites.json';
import { lotDimensions, regionProfile } from '../regions';
import {
  bayToWorld,
  bayTurn,
  isSpot,
  lotOf,
  stationBackShift,
  wallMounted,
  type Lot,
  type Point,
} from '../site-layout-grid';
import { accessibleSpaceBoxes, stationStalls } from '@evtivity/lib/site-layout-generate';
import {
  SIGN_POST_CLEAR_M,
  SIGN_POST_INSET_M,
  clearSignPostX,
  signPostBlocked,
  stationSignMount,
  type PostObstacle,
} from '../site-layout-signs';
import {
  chargerGroundObstacles,
  pierInStation,
  stationPointToLot,
  stationSignPostXs,
  type StationPose,
} from '../site-layout-sign-posts';
import {
  SOLAR_CARPORT,
  clearRowCarport,
  freeCanopyColumns,
  freeCanopyPiers,
  rowCarportPiers,
  type PierCircle,
} from '../site-layout-solar';

interface DemoSite {
  id: string;
  settings: SiteLayoutSettings;
  powerEquipment: LayoutPowerEquipment;
  stations: Array<{
    id: string;
    kind: 'ac' | 'dc';
    col: number;
    row: number;
    free: FreePlacement | null;
    evses: number;
  }>;
}

const SITES = (demoSites as unknown as { sites: DemoSite[] }).sites;
const REGIONS: SiteRegion[] = ['us', 'de', 'eu'];

interface Built {
  id: string;
  pose: StationPose;
  obstacles: PostObstacle[];
  posts: number[];
  postZ: number;
}

/** A demo site's stations, sign posts and piers as the 3D view places them. */
function buildSite(site: DemoSite, region: SiteRegion, solarRows: 'own' | 'all') {
  const settings = placePowerEquipment(
    effectiveLayoutSettings(site.settings, [], site.stations.length),
    site.powerEquipment,
  );
  const dims = lotDimensions(region);
  const lot: Lot = lotOf(settings, dims);
  const profile = regionProfile(region);
  const custom = lot.siteType === 'custom';
  const stations = site.stations.map((s) => {
    const kind = { charging: s.kind, depot: null, ports: s.evses };
    return {
      ...s,
      bay: { col: s.col, row: s.row },
      pair: sharesSpotPair(kind, settings),
      span: splitDispenserCount(kind, settings),
    };
  });
  const placed = settlePairs(
    stations.map((s) => ({
      id: s.id,
      ...bayToPosition(s.bay),
      charging: s.kind,
      pair: s.pair,
      span: s.span,
    })),
    settings,
  );
  const paired = new Set(placed.filter((p) => p.pair).map((p) => p.id));
  const access = accessibleChargingSpace(placed, settings);
  const accessBoxes = access != null && !custom ? accessibleSpaceBoxes(access, lot) : null;
  const built: Built[] = [];
  const pairedChargers: Array<{ row: number; point: Point }> = [];
  const scene = stations.map((s) => {
    if (custom) {
      const free = s.free;
      if (free == null) return null;
      return {
        s,
        wall: false,
        stalls: undefined,
        pose: { point: { x: free.x, z: free.z }, turn: (-free.rotationDeg * Math.PI) / 180 },
        spots: freeSpotCount(s.evses),
      };
    }
    const wall = wallMounted(s.bay, lot, s.kind);
    const stalls = stationStalls(s.bay, lot, {
      pair: paired.has(s.id),
      access,
      span: s.span > 1 ? s.span : undefined,
    });
    const point = bayToWorld(s.bay, lot);
    const turn = bayTurn(s.bay, lot);
    const backShift = stationBackShift(s.bay, lot, s.kind, wall);
    const pose = {
      point: { x: point.x + (stalls?.shiftX ?? 0), z: point.z - backShift * Math.cos(turn) },
      turn,
    };
    if ((stalls?.stalls.length ?? 0) >= 2) pairedChargers.push({ row: s.row, point: pose.point });
    return { s, wall, stalls, pose, spots: 1 };
  });
  // The carport piers: the site's own canopies, or one over every lot row.
  const piers: PierCircle[] = [];
  const rows =
    solarRows === 'all' && lot.siteType === 'parking_lot'
      ? Array.from({ length: lot.rows }, (_, r) => r)
      : settings.energyAssets.flatMap((a) => (a.type === 'solar' && !custom ? [a.row] : []));
  const doneRows = new Set<string>();
  for (const row of rows) {
    const carport = clearRowCarport(row, lot, pairedChargers, accessBoxes);
    const key = carport.rows.join(':');
    if (doneRows.has(key)) continue;
    doneRows.add(key);
    piers.push(...rowCarportPiers(carport));
  }
  if (custom) {
    for (const a of settings.energyAssets) {
      if (a.type !== 'solar') continue;
      const free = {
        ...freeSolarPlacement(a, settings, lot.dims),
        ...solarCanopySize(a.capacityKwp),
      };
      const under = scene.flatMap((e) =>
        e == null ? [] : [{ free: e.s.free ?? undefined, spots: e.spots }],
      );
      piers.push(...freeCanopyPiers(free, freeCanopyColumns(free, under)));
    }
  }
  for (const e of scene) {
    if (e == null) continue;
    const { s, wall, stalls, pose } = e;
    const dispensers = stalls?.dispensers === true ? stalls.stalls.map((st) => st.x) : undefined;
    const obstacles = chargerGroundObstacles({
      kind: s.kind,
      wall: wall && s.kind === 'ac',
      large: false,
      dispensers,
      dcBehindStallHead: dims.dcBehindStallHead,
      guard: profile.guard,
    });
    const onSpot = custom || isSpot(s.bay, lot);
    const mount = stationSignMount({
      siteType: lot.siteType,
      onSpot,
      wall,
      freeSpots: custom ? e.spots : null,
      largeSpot: false,
      california: false,
      spotWidthM: lot.spotW,
      signs: profile.signs,
    });
    const posts =
      mount == null || mount.onWall
        ? []
        : stationSignPostXs({
            mount,
            siteType: lot.siteType,
            spotWidthM: lot.spotW,
            freeSpots: custom ? e.spots : null,
            stalls: !custom && !wall ? stalls?.stalls : undefined,
            dispenserPerStall: dispensers != null && dispensers.length > 1,
            obstacles: [...obstacles, ...piers.map((p) => pierInStation(p, pose))],
          });
    built.push({ id: s.id, pose, obstacles, posts, postZ: mount?.z ?? 0 });
  }
  return { built, piers, lot };
}

describe('sign posts on the demo sites', () => {
  for (const site of SITES) {
    for (const region of REGIONS) {
      for (const solarRows of ['own', 'all'] as const) {
        it(`${site.id} ${region} carports ${solarRows}: no post in a pier, bollard, guard or pad`, () => {
          const { built, piers } = buildSite(site, region, solarRows);
          for (const b of built) {
            for (const x of b.posts) {
              const at = stationPointToLot(b.pose, x, b.postZ);
              for (const p of piers) {
                expect(
                  Math.hypot(at.x - p.x, at.z - p.z),
                  `${b.id} post ${x.toFixed(2)} in a pier`,
                ).toBeGreaterThanOrEqual(p.radiusM + SIGN_POST_CLEAR_M - 1e-6);
              }
              // Every station's pad and guards, in that station's own frame.
              for (const other of built) {
                const local = pierInStation({ x: at.x, z: at.z, radiusM: 0 }, other.pose);
                if (local.kind !== 'circle') continue;
                expect(
                  signPostBlocked(local.x, local.z, other.obstacles),
                  `${b.id} post ${x.toFixed(2)} on ${other.id}`,
                ).toBe(false);
              }
            }
          }
        });
      }
    }
  }
});

describe('a sign post at a carport pier', () => {
  const r = SOLAR_CARPORT.pierDiameterM / 2;
  const w = 2.6;
  const stall = { x: 0, width: w };
  const wanted = -w / 2 + SIGN_POST_INSET_M;

  it('stays where it is when nothing is in the way', () => {
    expect(clearSignPostX(wanted, 0, stall, [])).toBe(wanted);
  });

  it('moves to the stall’s other line when a pier stands on its line', () => {
    const pier: PostObstacle = { kind: 'circle', x: -w / 2, z: 0, radiusM: r };
    expect(signPostBlocked(wanted, 0, [pier])).toBe(true);
    expect(clearSignPostX(wanted, 0, stall, [pier])).toBeCloseTo(w / 2 - SIGN_POST_INSET_M, 9);
  });

  it('moves just outside the pier when the other line is taken too', () => {
    const piers: PostObstacle[] = [
      { kind: 'circle', x: -w / 2, z: 0, radiusM: r },
      { kind: 'circle', x: w / 2, z: 0, radiusM: r },
    ];
    const x = clearSignPostX(wanted, 0, stall, piers);
    expect(signPostBlocked(x, 0, piers)).toBe(false);
    expect(x).toBeCloseTo(-w / 2 + r + SIGN_POST_CLEAR_M, 4);
  });

  it('keeps a pedestal pair’s post off the pedestal pad on the line between its stalls', () => {
    const pad: PostObstacle = { kind: 'rect', minX: -0.5, maxX: 0.5, minZ: -0.45, maxZ: 0.45 };
    const pier: PostObstacle = { kind: 'circle', x: -w, z: 0, radiusM: r };
    const outer = -w + SIGN_POST_INSET_M;
    const x = clearSignPostX(outer, 0, { x: -w / 2, width: w }, [pad, pier]);
    expect(signPostBlocked(x, 0, [pad, pier])).toBe(false);
    expect(x).toBeLessThan(-0.5);
    expect(x).toBeGreaterThan(-w);
  });
});
