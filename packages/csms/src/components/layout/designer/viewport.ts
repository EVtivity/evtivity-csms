// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Plan view's viewport: a pan and zoom view with one unit per site meter
// (x is site x, y is site z), so the view's zoom is screen pixels per meter.

import type { Point } from '@evtivity/lib/site-layout-design';

/** A screen point, in px relative to the viewport. */
export interface BoardPoint {
  x: number;
  y: number;
}

/** The view: point (0, 0) at screen (panX, panY), one unit times `zoom` px. */
export interface PlanView {
  panX: number;
  panY: number;
  zoom: number;
}

function clampZoom(zoom: number, limits: { readonly min: number; readonly max: number }): number {
  return Math.min(limits.max, Math.max(limits.min, zoom));
}

/** The view zoomed by `factor` around a screen point, which stays over the same point. */
function zoomViewAt(
  view: PlanView,
  factor: number,
  at: BoardPoint,
  limits: { readonly min: number; readonly max: number },
): PlanView {
  const zoom = clampZoom(view.zoom * factor, limits);
  const k = zoom / view.zoom;
  return { zoom, panX: at.x - (at.x - view.panX) * k, panY: at.y - (at.y - view.panY) * k };
}

function screenToBoard(view: PlanView, p: BoardPoint): BoardPoint {
  return { x: (p.x - view.panX) / view.zoom, y: (p.y - view.panY) / view.zoom };
}

/** The zoom range of the Plan view, in screen pixels per meter. */
export const PLAN_ZOOM = { min: 0.5, max: 400 } as const;

/** A site point on the screen (relative to the viewport). */
export function metersToScreen(view: PlanView, p: Point): BoardPoint {
  return { x: p.x * view.zoom + view.panX, y: p.z * view.zoom + view.panY };
}

/** A screen point (relative to the viewport) on the floor. */
export function screenToMeters(view: PlanView, s: BoardPoint): Point {
  const b = screenToBoard(view, s);
  return { x: b.x, z: b.y };
}

/** The view zoomed by `factor` around a screen point, which stays over the same floor point. */
export function zoomPlanAt(view: PlanView, factor: number, at: BoardPoint): PlanView {
  return zoomViewAt(view, factor, at, PLAN_ZOOM);
}

export interface MeterBox {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/** The box around the points; null without points. */
export function boxOf(points: Iterable<Point>): MeterBox | null {
  let box: MeterBox | null = null;
  for (const p of points) {
    box =
      box == null
        ? { minX: p.x, minZ: p.z, maxX: p.x, maxZ: p.z }
        : {
            minX: Math.min(box.minX, p.x),
            minZ: Math.min(box.minZ, p.z),
            maxX: Math.max(box.maxX, p.x),
            maxZ: Math.max(box.maxZ, p.z),
          };
  }
  return box;
}

/**
 * The view that frames `box` in a `width` by `height` viewport with `padding`
 * px around, centered, within PLAN_ZOOM. The board's `fitBoardView` frames
 * station cards (their fixed pixel size, zoom at most 1), so it cannot frame meters.
 */
export function fitPlanView(
  box: MeterBox | null,
  width: number,
  height: number,
  padding = 24,
): PlanView {
  if (box == null || width <= 0 || height <= 0) return { panX: padding, panY: padding, zoom: 10 };
  const w = Math.max(1, box.maxX - box.minX);
  const h = Math.max(1, box.maxZ - box.minZ);
  const fits = Math.min(
    Math.max(1, width - 2 * padding) / w,
    Math.max(1, height - 2 * padding) / h,
  );
  const zoom = clampZoom(fits, PLAN_ZOOM);
  return {
    zoom,
    panX: width / 2 - ((box.minX + box.maxX) / 2) * zoom,
    panY: height / 2 - ((box.minZ + box.maxZ) / 2) * zoom,
  };
}
