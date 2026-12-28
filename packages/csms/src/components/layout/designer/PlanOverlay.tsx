// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The imported floor plan's handles over the canvas while it is unlocked: its
// outline, a move handle at its middle, a turn handle on its top edge, and
// the ruler. Drag the ruler's two ends onto two points of the plan whose
// distance you know, click its measurement and type that distance: the plan
// rescales, the ruler's first end staying where it is.

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HANDLE_BASE, MeasureLabel, useFrameTick } from './CanvasOverlay';
import { measureRange } from './shape-ops';
import {
  moveCalibration,
  planCenter,
  planToSite,
  rescaleAbout,
  siteToPlan,
  turnCalibration,
  type Calibration,
  type PixelPoint,
  type Point,
  type FloorPlan,
} from '@evtivity/lib/site-layout-design';
import type { ClientPoint, DesignerSceneApi } from './scene-api';

type Drag =
  | { kind: 'move'; from: Point; start: Calibration }
  | { kind: 'turn'; pivot: Point; fromDeg: number; start: Calibration }
  | { kind: 'ruler'; end: 0 | 1; start: [PixelPoint, PixelPoint] };

/** Turns snap to this step unless snapping is off. */
const TURN_STEP_DEG = 15;

const degOf = (from: Point, to: Point): number =>
  (Math.atan2(to.z - from.z, to.x - from.x) * 180) / Math.PI;

/** The ruler across the middle third of the plan, three quarters down, clear of the move handle. */
function defaultRuler(plan: FloorPlan): [PixelPoint, PixelPoint] {
  const y = (plan.heightPx * 3) / 4;
  return [
    { x: plan.widthPx / 3, y },
    { x: (plan.widthPx * 2) / 3, y },
  ];
}

/** The outline of a plan on the screen (null while a corner is behind the camera). */
export function PlanOutline({
  api,
  plan,
  calibration,
}: {
  api: DesignerSceneApi;
  plan: Pick<FloorPlan, 'widthPx' | 'heightPx'>;
  calibration: Calibration;
}): React.JSX.Element | null {
  useFrameTick(true);
  const corners = [
    { x: 0, y: 0 },
    { x: plan.widthPx, y: 0 },
    { x: plan.widthPx, y: plan.heightPx },
    { x: 0, y: plan.heightPx },
  ].map((px) => api.toScreen(planToSite(calibration, px)));
  if (corners.some((c) => c == null)) return null;
  return (
    <svg
      data-testid="plan-outline"
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-hidden="true"
    >
      <polygon
        points={corners.map((c) => `${String(c?.x)},${String(c?.y)}`).join(' ')}
        className="fill-none stroke-primary"
        strokeWidth={1.5}
        strokeDasharray="6 4"
      />
    </svg>
  );
}

export interface PlanOverlayProps {
  api: DesignerSceneApi | null;
  plan: FloorPlan;
  calibration: Calibration;
  snapTurns: boolean;
  /** A drag in progress: draw the plan here without an undo step. */
  onPreview: (cal: Calibration | null) => void;
  /** A finished move, turn or scale: one undo step. */
  onCommit: (cal: Calibration) => void;
}

export function PlanOverlay({
  api,
  plan,
  calibration,
  snapTurns,
  onPreview,
  onCommit,
}: PlanOverlayProps): React.JSX.Element | null {
  const { t } = useTranslation();
  useFrameTick(api != null);
  const [live, setLive] = useState<Calibration | null>(null);
  // Kept on the plan, so it follows every change of the plan, an undo too.
  const [rulerPx, setRulerPx] = useState<[PixelPoint, PixelPoint]>(() => defaultRuler(plan));
  const drag = useRef<Drag | null>(null);
  // The drag's latest plan, read when it ends (the state may not have rendered yet).
  const liveRef = useRef<Calibration | null>(null);
  // A new plan gets a new ruler; moving or scaling the plan keeps it.
  useEffect(() => {
    setRulerPx(defaultRuler(plan));
  }, [plan.imageKey]);

  if (api == null) return null;
  const cal = live ?? calibration;
  const screen = (p: Point) => api.toScreen(p);
  const ruler: [Point, Point] = [planToSite(cal, rulerPx[0]), planToSite(cal, rulerPx[1])];
  const center = planCenter(cal, plan.widthPx, plan.heightPx);
  const turnAt = planToSite(cal, { x: plan.widthPx / 2, y: 0 });
  const ends = ruler.map(screen);
  const rulerM = Math.hypot(ruler[1].x - ruler[0].x, ruler[1].z - ruler[0].z);
  const rulerMid = { x: (ruler[0].x + ruler[1].x) / 2, z: (ruler[0].z + ruler[1].z) / 2 };
  const midScreen = screen(rulerMid);

  const begin = (e: React.PointerEvent, next: Drag) => {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = next;
    api.holdCamera(true);
  };

  const follow = (e: ClientPoint) => {
    const d = drag.current;
    const at = api.groundAt(e);
    if (d == null || at == null) return;
    if (d.kind === 'ruler') {
      const px = siteToPlan(calibration, at);
      setRulerPx((r) => (d.end === 0 ? [px, r[1]] : [r[0], px]));
      return;
    }
    let next: Calibration;
    if (d.kind === 'move') {
      next = moveCalibration(d.start, at.x - d.from.x, at.z - d.from.z);
    } else {
      let deg = d.start.rotationDeg + degOf(d.pivot, at) - d.fromDeg;
      if (snapTurns) deg = Math.round(deg / TURN_STEP_DEG) * TURN_STEP_DEG;
      next = turnCalibration(d.start, d.pivot, deg);
    }
    liveRef.current = next;
    setLive(next);
    onPreview(next);
  };

  const end = () => {
    const d = drag.current;
    drag.current = null;
    api.holdCamera(false);
    const done = liveRef.current;
    liveRef.current = null;
    if (d == null || d.kind === 'ruler' || done == null) return;
    onCommit(done);
    onPreview(null);
    setLive(null);
  };

  /** The press was cancelled (a second finger moves the view): the plan and ruler stay as they were. */
  const takeBack = () => {
    const d = drag.current;
    drag.current = null;
    liveRef.current = null;
    api.holdCamera(false);
    if (d?.kind === 'ruler') setRulerPx(d.start);
    onPreview(null);
    setLive(null);
  };

  const handlers = {
    onPointerMove: (e: React.PointerEvent) => {
      if (drag.current != null) follow(e);
    },
    onPointerUp: end,
    onPointerCancel: takeBack,
  };

  const centerAt = screen(center);
  const turnScreen = screen(turnAt);

  return (
    <>
      <PlanOutline api={api} plan={plan} calibration={cal} />
      <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
        {ends[0] != null && ends[1] != null && (
          <line
            x1={ends[0].x}
            y1={ends[0].y}
            x2={ends[1].x}
            y2={ends[1].y}
            className="stroke-warning"
            strokeWidth={2.5}
          />
        )}
      </svg>
      {centerAt != null && (
        <button
          type="button"
          data-canvas-part
          data-designer-ui
          aria-label={t('layoutDesigner.plan.move')}
          title={t('layoutDesigner.plan.move')}
          className={`${HANDLE_BASE} h-5 w-5 cursor-move rounded-full border-2 border-background bg-primary`}
          style={{ left: centerAt.x, top: centerAt.y }}
          onPointerDown={(e) => {
            const from = api.groundAt(e);
            if (from != null) begin(e, { kind: 'move', from, start: calibration });
          }}
          {...handlers}
        />
      )}
      {turnScreen != null && (
        <button
          type="button"
          data-canvas-part
          data-designer-ui
          aria-label={t('layoutDesigner.plan.turn')}
          title={t('layoutDesigner.plan.turn')}
          className={`${HANDLE_BASE} h-4 w-4 cursor-grab rounded-full border-2 border-primary bg-background`}
          style={{ left: turnScreen.x, top: turnScreen.y }}
          onPointerDown={(e) => {
            const at = api.groundAt(e);
            if (at == null) return;
            begin(e, {
              kind: 'turn',
              pivot: center,
              fromDeg: degOf(center, at),
              start: calibration,
            });
          }}
          {...handlers}
        />
      )}
      {ends.map((p, i) =>
        p == null ? null : (
          <button
            key={i === 0 ? 'a' : 'b'}
            type="button"
            data-canvas-part
            data-designer-ui
            aria-label={t('layoutDesigner.plan.rulerEnd', { n: i + 1 })}
            title={t('layoutDesigner.plan.rulerEnd', { n: i + 1 })}
            className={`${HANDLE_BASE} h-4 w-4 cursor-crosshair rounded-sm border-2 border-warning bg-background`}
            style={{ left: p.x, top: p.y }}
            onPointerDown={(e) => {
              begin(e, { kind: 'ruler', end: i === 0 ? 0 : 1, start: rulerPx });
            }}
            {...handlers}
          />
        ),
      )}
      {midScreen != null && (
        <MeasureLabel
          m={{
            id: 'ruler',
            at: rulerMid,
            value: rulerM,
            unit: 'm',
            range: measureRange('ruler'),
          }}
          at={{ x: midScreen.x, y: midScreen.y - 16 }}
          onApply={(_, value) => {
            const next = rescaleAbout(calibration, ruler[0], ruler[1], value);
            if (next != null) onCommit(next);
          }}
        />
      )}
    </>
  );
}
