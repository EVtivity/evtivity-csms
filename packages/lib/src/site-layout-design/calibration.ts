// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Calibration of an imported floor plan image: pixels (x right, y down) to
// site meters (x, z; z down on the Plan view, so the image is never mirrored).
// site = origin + turn(rotationDeg) * (px / pxPerM), turned like a rectangle
// (`rectCorners`).

import { normalizeDeg, type Point } from './geometry.js';

export interface PixelPoint {
  x: number;
  y: number;
}

export interface Calibration {
  /** Image pixels per site meter. */
  pxPerM: number;
  /** The turn of the image on the floor, in (-180, 180]. */
  rotationDeg: number;
  /** Where image pixel (0, 0) lies on the floor. */
  origin: Point;
}

/** Shorter than this, two points give no direction or scale. */
const MIN_SPAN = 1e-9;

const finite = (...values: number[]): boolean => values.every((v) => Number.isFinite(v));

/** Pixels per meter from two image points `distanceM` apart; null for no length or a bad input. */
export function scaleForDistance(p1: PixelPoint, p2: PixelPoint, distanceM: number): number | null {
  if (!finite(p1.x, p1.y, p2.x, p2.y, distanceM) || distanceM <= 0) return null;
  const px = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  return px < MIN_SPAN ? null : px / distanceM;
}

/**
 * Scale, turn and origin in one step from two image points and the two floor
 * points they show. Null when either pair has no length or an input is not a number.
 */
export function fitToPoints(
  imgA: PixelPoint,
  imgB: PixelPoint,
  siteA: Point,
  siteB: Point,
): Calibration | null {
  if (!finite(imgA.x, imgA.y, imgB.x, imgB.y, siteA.x, siteA.z, siteB.x, siteB.z)) return null;
  const ix = imgB.x - imgA.x;
  const iy = imgB.y - imgA.y;
  const sx = siteB.x - siteA.x;
  const sz = siteB.z - siteA.z;
  const px = Math.hypot(ix, iy);
  const m = Math.hypot(sx, sz);
  if (px < MIN_SPAN || m < MIN_SPAN) return null;
  const rotationDeg = normalizeDeg(((Math.atan2(sz, sx) - Math.atan2(iy, ix)) * 180) / Math.PI);
  const pxPerM = px / m;
  const a = turn({ x: imgA.x / pxPerM, z: imgA.y / pxPerM }, rotationDeg);
  return { pxPerM, rotationDeg, origin: { x: siteA.x - a.x, z: siteA.z - a.z } };
}

function turn(p: Point, deg: number): Point {
  const t = (deg * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  return { x: p.x * cos - p.z * sin, z: p.x * sin + p.z * cos };
}

/** An image pixel on the floor. */
export function planToSite(cal: Calibration, px: PixelPoint): Point {
  const p = turn({ x: px.x / cal.pxPerM, z: px.y / cal.pxPerM }, cal.rotationDeg);
  return { x: cal.origin.x + p.x, z: cal.origin.z + p.z };
}

/** A floor point on the image, in pixels. */
export function siteToPlan(cal: Calibration, site: Point): PixelPoint {
  const p = turn({ x: site.x - cal.origin.x, z: site.z - cal.origin.z }, -cal.rotationDeg);
  return { x: p.x * cal.pxPerM, y: p.z * cal.pxPerM };
}

/**
 * Where a freshly dropped plan lies before it is scaled: its center on
 * `center`, unturned, its longer side `longSideM` meters.
 */
export function initialCalibration(
  widthPx: number,
  heightPx: number,
  center: Point,
  longSideM: number,
): Calibration {
  const pxPerM = Math.max(widthPx, heightPx) / longSideM;
  return {
    pxPerM,
    rotationDeg: 0,
    origin: { x: center.x - widthPx / pxPerM / 2, z: center.z - heightPx / pxPerM / 2 },
  };
}

/**
 * The plan rescaled so the two floor points `a` and `b` (as drawn now) are
 * `distanceM` apart, `a` staying where it is. Null for no length or no distance.
 */
export function rescaleAbout(
  cal: Calibration,
  a: Point,
  b: Point,
  distanceM: number,
): Calibration | null {
  const pa = siteToPlan(cal, a);
  const pb = siteToPlan(cal, b);
  const pxPerM = scaleForDistance(pa, pb, distanceM);
  if (pxPerM == null) return null;
  const next = { ...cal, pxPerM };
  const moved = planToSite(next, pa);
  return {
    ...next,
    origin: { x: next.origin.x + a.x - moved.x, z: next.origin.z + a.z - moved.z },
  };
}

/** The plan moved by `dx`, `dz` meters. */
export function moveCalibration(cal: Calibration, dx: number, dz: number): Calibration {
  return { ...cal, origin: { x: cal.origin.x + dx, z: cal.origin.z + dz } };
}

/** The plan turned to `rotationDeg` about the floor point `pivot`. */
export function turnCalibration(cal: Calibration, pivot: Point, rotationDeg: number): Calibration {
  const pivotPx = siteToPlan(cal, pivot);
  const next = { ...cal, rotationDeg: normalizeDeg(rotationDeg) };
  const moved = planToSite(next, pivotPx);
  return moveCalibration(next, pivot.x - moved.x, pivot.z - moved.z);
}

/** The plan's center on the floor. */
export function planCenter(cal: Calibration, widthPx: number, heightPx: number): Point {
  return planToSite(cal, { x: widthPx / 2, y: heightPx / 2 });
}
