// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Germany and the EU: no wheel stops, the car stops at the curb with its
// 0.70 m overhang inside the stall, every charger (DC dispensers included)
// behind the stall head line with the region's guard beside a DC cabinet.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  CHARGER_BEHIND_STALL_HEAD_M,
  DEFAULT_LAYOUT_GRID,
  SPLIT_SYSTEM,
} from '@evtivity/lib/site-layout';
import type { SiteRegion } from '@evtivity/lib/site-region';
import { lotDimensions } from '../regions';
import {
  BAY_STATION_Z,
  US_LOT_DIMENSIONS,
  bayToWorld,
  bayTurn,
  carFrontAtCurb,
  chargerBehindStallHead,
  isSpot,
  lotOf,
  parkingRowGaps,
  spotRect,
  stallHeadMount,
  stallHeadZ,
  stationBackShift,
  wheelStopMount,
} from '../site-layout-grid';
import { chargerPadSize } from '../site-layout-ground';
import {
  DC_BOW_PASSAGE_MIN_M,
  GUARD_BEHIND_CURB_M,
  DC_CABINET_SIDES,
  dcBowGuards,
  dcGuardParts,
  guardInnerX,
  type DcCabinetSides,
  guardPartFootprint,
} from '../site-layout-dc-guards';
import { CAR_PROFILES, type CarBodyType } from '../site-layout-car';
import { carFrontInStall } from '../site-layout-scene-station-slots';
import { sceneCar } from '../site-layout-car';
import { stationSignMount, stallSignPostXs, SIGN_POST_CLEAR_M } from '../site-layout-signs';
import { DC_DISPENSER } from '../regions/generic/site-layout-model-dc-dispenser';
import { BOW_GUARD } from '../regions/de/site-layout-model-bow-guard';
import { regionProfile } from '../regions';
import { dcHolsterCable, dcDispenserCableM } from '../site-layout-charger-cables';
import { CONNECTOR_SPECS, holsterSlots, type ConnectorKind } from '../site-layout-connectors';
import { satelliteHolsterCable } from '../site-layout-satellite-cables';
import { dispenserHolsters } from '../site-layout-grid';
import type { Vec3 } from '../site-layout-model-kit';

const EUROPE: SiteRegion[] = ['de', 'eu'];
const base = { kind: 'ac' as const, wall: false, onSpot: true, largeSpot: false };

describe('no wheel stops in Germany and the EU', () => {
  it('draws no stop at any AC or DC stall and keeps the US stops', () => {
    for (const region of EUROPE) {
      const d = lotDimensions(region);
      expect(d.wheelStops).toBe(false);
      expect(d.dcBehindStallHead).toBe(true);
      for (const siteType of ['parking_lot', 'office_retail', 'custom'] as const) {
        for (const kind of ['ac', 'dc'] as const) {
          const input = { ...base, siteType, kind, dcBehindStallHead: d.dcBehindStallHead };
          expect(wheelStopMount({ ...input, wheelStops: d.wheelStops })).toBeNull();
          // The stall still has a head: the curb the car stops at.
          expect(stallHeadMount(input)).toBe('curb');
        }
      }
    }
    expect(US_LOT_DIMENSIONS.wheelStops).toBe(true);
    expect(lotDimensions('us').wheelStops).toBe(true);
    expect(wheelStopMount({ ...base, siteType: 'parking_lot', wheelStops: true })).toBe('curb');
    // A US DC dispenser keeps its place in the stall head, behind its bollards.
    expect(stallHeadMount({ ...base, siteType: 'parking_lot', kind: 'dc' })).toBeNull();
  });

  it('parks every car at the curb, its body inside the stall up to the stall head', () => {
    for (const bodyType of Object.keys(CAR_PROFILES) as CarBodyType[]) {
      for (const port of ['front_left', 'rear_right'] as const) {
        const look = { ...sceneCar({ color: null, bodyType }), port };
        for (const mount of ['curb', 'wall'] as const) {
          const front = carFrontInStall(look, null, mount);
          expect(front, `${bodyType} ${port} ${mount}`).toBeCloseTo(stallHeadZ(mount), 9);
          expect(carFrontAtCurb(mount)).toBeCloseTo(stallHeadZ(mount), 9);
        }
        // The 0.70 m overhang (EAR 23) lies inside the 5.20 m stall, between the
        // front axle and the curb; the body ends at the stall head line.
        const profile = CAR_PROFILES[bodyType];
        const front = carFrontInStall(look, null, 'curb') ?? NaN;
        // A car longer than the stall reaches into the aisle at its other end, never past the curb.
        if (profile.length > lotDimensions('de').spotDepthM) continue;
        expect(front + profile.length).toBeLessThanOrEqual(
          stallHeadZ('curb') + lotDimensions('de').spotDepthM + 1e-9,
        );
      }
    }
  });
});

describe('every charger behind the stall head line in Germany and the EU', () => {
  it('stands DC dispensers like AC pedestals, 0.58 m behind the stall head, pad out of the stall', () => {
    for (const region of EUROPE) {
      for (const chargerPlacement of ['islands', 'lot_edge'] as const) {
        for (let rows = 1; rows <= 7; rows++) {
          const lot = lotOf(
            { ...DEFAULT_LAYOUT_GRID, rows, chargerPlacement },
            lotDimensions(region),
          );
          for (let row = 0; row < rows; row++) {
            const bay = { col: 1, row };
            if (!isSpot(bay, lot)) continue;
            const label = `${region} ${chargerPlacement} rows ${String(rows)} row ${String(row)}`;
            for (const kind of ['ac', 'dc'] as const) {
              const shift = stationBackShift(bay, lot, kind, false);
              const back = bayTurn(bay, lot) !== 0;
              const z = bayToWorld(bay, lot).z + (back ? shift : -shift);
              const spot = spotRect(bay, lot);
              expect(back ? z - spot.maxZ : spot.minZ - z, `${label} ${kind}`).toBeCloseTo(
                CHARGER_BEHIND_STALL_HEAD_M,
              );
              // The pad and every guard stay out of the stall.
              const pad = chargerPadSize(kind, true);
              const front = back ? z - pad.d / 2 : z + pad.d / 2;
              expect(back ? front >= spot.maxZ - 1e-6 : front <= spot.minZ + 1e-6, label).toBe(
                true,
              );
              const aisle = parkingRowGaps(lot).some(
                (g) => g.kind === 'aisle' && z > g.minZ + 1e-6 && z < g.maxZ - 1e-6,
              );
              expect(aisle, label).toBe(false);
            }
          }
        }
      }
      // An office or retail stall post and DC charger on the sidewalk.
      const office = lotOf(
        { siteType: 'office_retail', spotsPerRow: 6, rows: 1, facingDeg: 0, chargers: 6 },
        lotDimensions(region),
      );
      expect(chargerBehindStallHead({ col: 2, row: 0 }, office, 'dc', false)).toBe(true);
    }
  });

  it('keeps the US DC dispensers in the head of their stall', () => {
    const edge = lotOf({ ...DEFAULT_LAYOUT_GRID, rows: 3, chargerPlacement: 'lot_edge' });
    expect(chargerBehindStallHead({ col: 1, row: 0 }, edge, 'dc', false)).toBe(false);
    expect(stationBackShift({ col: 1, row: 0 }, edge, 'dc', false)).toBe(0);
    expect(chargerPadSize('dc', false)).toEqual({ w: 1.6, d: 1.2 });
    expect(BAY_STATION_Z).toBeCloseTo(0.9);
  });

  it('puts two back to back DC dispensers on an island with their guards and pads apart', () => {
    for (const region of EUROPE) {
      const lot = lotOf({ ...DEFAULT_LAYOUT_GRID, rows: 4 }, lotDimensions(region));
      const island = parkingRowGaps(lot).find((g) => g.kind === 'island');
      expect(island).toBeDefined();
      const width = (island?.maxZ ?? 0) - (island?.minZ ?? 0);
      // Each dispenser's footprint (pad and guards) from its own curb face.
      const parts = dcGuardParts(null, regionProfile(region).guard).map(guardPartFootprint);
      const pad = chargerPadSize('dc', true);
      const deepest = Math.max(
        CHARGER_BEHIND_STALL_HEAD_M + pad.d / 2,
        ...parts.map((r) => CHARGER_BEHIND_STALL_HEAD_M - r.minZ),
      );
      expect(2 * deepest, region).toBeLessThanOrEqual(width + 1e-6);
    }
  });
});

describe('the region guard beside a DC cabinet behind the stall head', () => {
  it('stands two U-bows beside the dispenser, behind the curb, front open', () => {
    expect(regionProfile('de').guard).toBe('u-bow');
    expect(regionProfile('eu').guard).toBe('u-bow');
    const parts = dcGuardParts(null, 'u-bow');
    expect(parts).toHaveLength(2);
    const rects = parts.map(guardPartFootprint);
    for (const r of rects) {
      // Behind the stall head, by GUARD_BEHIND_CURB_M.
      expect(r.maxZ).toBeCloseTo(CHARGER_BEHIND_STALL_HEAD_M - GUARD_BEHIND_CURB_M, 6);
      // Past the cabinet's front and back.
      expect(r.maxZ).toBeGreaterThan(DC_DISPENSER.frontZ);
      expect(r.minZ).toBeLessThan(DC_DISPENSER.frontZ - DC_DISPENSER.depthM);
      // At least 310 mm clear of the cabinet side and clear of its idle cable turns.
      const inner = Math.min(Math.abs(r.minX), Math.abs(r.maxX));
      expect(inner).toBeCloseTo(guardInnerX(DC_CABINET_SIDES.dispenser), 6);
      expect(inner).toBeGreaterThanOrEqual(DC_DISPENSER.widthM / 2 + 0.31);
      expect(inner).toBeGreaterThan(DC_CABINET_SIDES.dispenser.sideReachM);
      // Inside the dispenser's own stall.
      expect(Math.max(Math.abs(r.minX), Math.abs(r.maxX))).toBeLessThan(
        lotDimensions('de').spotWidthM / 2 - SIGN_POST_CLEAR_M,
      );
    }
    // The passage between the bows (CIAG 1.0 5.2.1: at least 0.90 m).
    const inner = Math.min(...rects.map((r) => Math.min(Math.abs(r.minX), Math.abs(r.maxX))));
    expect(2 * inner).toBeGreaterThanOrEqual(DC_BOW_PASSAGE_MIN_M);
    const bows = dcBowGuards(DC_CABINET_SIDES.dispenser);
    expect(bows.frontZ - bows.backZ).toBeCloseTo(
      2 * (BOW_GUARD.widthM / 2 - BOW_GUARD.tubeDiameterM / 2),
      6,
    );
  });

  it('guards every split satellite with its own pair of bows', () => {
    const parts = dcGuardParts([-1.325, 1.325], 'u-bow');
    expect(parts).toHaveLength(4);
    for (const dx of [-1.325, 1.325]) {
      const own = parts.filter((p) => Math.abs(p.x - dx) < 1);
      expect(own).toHaveLength(2);
      for (const p of own) {
        expect(Math.abs(p.x - dx)).toBeCloseTo(
          guardInnerX(DC_CABINET_SIDES.satellite) + BOW_GUARD.tubeDiameterM / 2,
          6,
        );
        expect(Math.abs(p.x - dx) - BOW_GUARD.tubeDiameterM / 2).toBeGreaterThanOrEqual(
          SPLIT_SYSTEM.dispenser.widthM / 2 + 0.31,
        );
      }
    }
  });

  it('keeps every idle dispenser and satellite cable clear of the bows', () => {
    const kinds: ConnectorKind[] = ['ccs2', 'chademo', 'ccs1'];
    const bowRects = (cabinet: DcCabinetSides) => {
      const b = dcBowGuards(cabinet);
      const r = BOW_GUARD.tubeDiameterM / 2;
      return { inner: b.dx - r, minZ: b.backZ - r, maxZ: b.frontZ + r };
    };
    const check = (route: readonly Vec3[], rad: number, cabinet: DcCabinetSides, label: string) => {
      const pts = new THREE.CatmullRomCurve3(route.map((p) => new THREE.Vector3(...p))).getPoints(
        240,
      );
      const g = bowRects(cabinet);
      for (const p of pts) {
        const inBow =
          Math.abs(p.x) + rad > g.inner &&
          p.z > g.minZ - rad &&
          p.z < g.maxZ + rad &&
          p.y < BOW_GUARD.heightM + rad;
        expect(
          inBow,
          `${label} ${p
            .toArray()
            .map((v) => v.toFixed(3))
            .join(',')}`,
        ).toBe(false);
      }
    };
    for (const evse of [[1], [2], [3], [4], [1, 1], [2, 2]]) {
      for (const kind of kinds) {
        for (const h of holsterSlots(evse)) {
          const route = dcHolsterCable(
            h.side,
            h.backM,
            kind,
            undefined,
            dcDispenserCableM(evse.length),
            regionProfile('de').dcHolsterYM,
          );
          check(
            route,
            CONNECTOR_SPECS[kind].cableDiameterM / 2,
            DC_CABINET_SIDES.dispenser,
            `${JSON.stringify(evse)} ${kind}`,
          );
        }
      }
    }
    for (const cables of [1, 2]) {
      for (const kind of kinds) {
        for (const h of dispenserHolsters(cables)) {
          const route = satelliteHolsterCable(
            h.side,
            kind,
            h.backM,
            undefined,
            regionProfile('de').satelliteHolsterYM,
          );
          check(
            route,
            CONNECTOR_SPECS[kind].cableDiameterM / 2,
            DC_CABINET_SIDES.satellite,
            `satellite ${String(cables)} ${kind}`,
          );
        }
      }
    }
  });
});

describe('the German overhang never reaches a sign post or guard', () => {
  it('keeps every car body in front of the posts and guards on the charger line', () => {
    for (const region of EUROPE) {
      const signs = regionProfile(region).signs;
      const guards = dcGuardParts(null, regionProfile(region).guard).map(guardPartFootprint);
      for (const siteType of ['parking_lot', 'office_retail', 'custom'] as const) {
        const mount = stationSignMount({
          siteType,
          onSpot: true,
          wall: false,
          freeSpots: siteType === 'custom' ? 1 : null,
          largeSpot: false,
          california: false,
          spotWidthM: lotDimensions(region).spotWidthM,
          signs,
        });
        expect(mount).not.toBeNull();
        const postFrontZ = (mount?.z ?? 0) + SIGN_POST_CLEAR_M;
        const guardFrontZ = Math.max(...guards.map((r) => r.maxZ));
        for (const kind of ['ac', 'dc'] as const) {
          const head = stallHeadMount({ ...base, siteType, kind, dcBehindStallHead: true });
          for (const bodyType of Object.keys(CAR_PROFILES) as CarBodyType[]) {
            for (const port of ['front_left', 'rear_left', 'front_center'] as const) {
              const look = { ...sceneCar({ color: null, bodyType }), port };
              const front = carFrontInStall(look, null, head) ?? NaN;
              const label = `${region} ${siteType} ${kind} ${bodyType} ${port}`;
              expect(front, label).toBeGreaterThan(postFrontZ);
              if (kind === 'dc') expect(front, label).toBeGreaterThan(guardFrontZ);
            }
          }
        }
      }
      // A dual-port pedestal's posts at its outer stall lines stand on the charger line too.
      const w = lotDimensions(region).spotWidthM;
      const xs = stallSignPostXs(
        [
          { x: -w / 2, width: w },
          { x: w / 2, width: w },
        ],
        false,
      );
      expect(xs.map((x) => Math.abs(x))).toEqual(
        [w - 0.2, w - 0.2].map((v) => expect.closeTo(v, 6)),
      );
    }
  });
});
