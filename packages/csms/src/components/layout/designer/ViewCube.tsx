// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The view cube of the designer: a cube
// that turns with the camera, its faces named Top, Front, Right, Back and
// Left. Click a face to look at the site from that side, or drag the cube to
// turn and tilt the view; the house button fits the whole site. Drawn with
// CSS 3D transforms, no second WebGL view.

import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { House } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useFrameTick } from './CanvasOverlay';
import type { SiteScene } from '../site-layout-scene-types';

/** A side face looks from this far above the horizon (degrees from straight down). */
const SIDE_POLAR = 72;
/** Degrees the view turns per pixel dragged on the cube. */
const DRAG_DEG_PER_PX = 0.6;
/** Pixels a press must travel before it is a drag, not a face click. */
const DRAG_START_PX = 3;

type Face = 'top' | 'front' | 'right' | 'back' | 'left' | 'bottom';

const FACES: ReadonlyArray<{
  face: Face;
  /** The face's turn; it then moves out by half the cube's edge. */
  transform: string;
  azimuth: number;
  polar: number | null;
}> = [
  { face: 'front', transform: '', azimuth: 0, polar: SIDE_POLAR },
  {
    face: 'right',
    transform: 'rotateY(90deg)',
    azimuth: 90,
    polar: SIDE_POLAR,
  },
  {
    face: 'back',
    transform: 'rotateY(180deg)',
    azimuth: 180,
    polar: SIDE_POLAR,
  },
  {
    face: 'left',
    transform: 'rotateY(-90deg)',
    azimuth: -90,
    polar: SIDE_POLAR,
  },
  { face: 'top', transform: 'rotateX(90deg)', azimuth: 0, polar: 0 },
  // The camera never goes below the ground: the bottom face is drawn, not clickable.
  {
    face: 'bottom',
    transform: 'rotateX(-90deg)',
    azimuth: 0,
    polar: null,
  },
];

export function ViewCube({
  scene,
  plan,
  onOrbit,
  onHome,
  size = 64,
}: {
  /** The cube's edge in px (48 in the phone layout). */
  size?: number;
  scene: SiteScene | null;
  /** The 2D plan view: the cube shows its top, north up. */
  plan: boolean;
  /** Look from a direction (the 3D view). */
  onOrbit: (azimuthDeg: number, polarDeg: number) => void;
  onHome: () => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const drag = useRef<{ x: number; y: number; az: number; polar: number; moved: boolean } | null>(
    null,
  );
  // Set after a drag so the face under the pointer does not also take the release as a click.
  const dragged = useRef(false);
  useFrameTick(scene != null);
  if (scene == null) return null;
  const a = plan ? { azimuthDeg: 0, polarDeg: 0 } : scene.orbitAngles();
  const cube = `rotateX(${String(-(90 - a.polarDeg))}deg) rotateY(${String(-a.azimuthDeg)}deg)`;
  return (
    <div data-designer-ui className="pointer-events-auto flex flex-col items-center gap-1">
      <div
        role="group"
        aria-label={t('layoutDesigner.viewCube.label')}
        className="cursor-grab touch-none perspective-distant active:cursor-grabbing"
        style={{ width: size, height: size }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const from = plan ? { azimuthDeg: 0, polarDeg: 0 } : scene.orbitAngles();
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            az: from.azimuthDeg,
            polar: from.polarDeg,
            moved: false,
          };
          dragged.current = false;
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d == null) return;
          // Released off the cube before the drag began.
          if (e.buttons === 0) {
            drag.current = null;
            return;
          }
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          if (!d.moved && Math.hypot(dx, dy) < DRAG_START_PX) return;
          if (!d.moved) {
            d.moved = true;
            // Only now: captured from the press on, the click would never reach the face.
            e.currentTarget.setPointerCapture(e.pointerId);
          }
          // Drag right turns the site right; drag down tilts its top toward you.
          onOrbit(d.az - dx * DRAG_DEG_PER_PX, d.polar - dy * DRAG_DEG_PER_PX);
        }}
        onPointerUp={(e) => {
          dragged.current = drag.current?.moved === true;
          drag.current = null;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onClickCapture={(e) => {
          if (!dragged.current) return;
          dragged.current = false;
          e.stopPropagation();
          e.preventDefault();
        }}
      >
        <div className="relative h-full w-full transform-3d" style={{ transform: cube }}>
          {FACES.map((f) => (
            <button
              key={f.face}
              type="button"
              disabled={f.polar == null}
              aria-label={t('layoutDesigner.viewCube.lookFrom', {
                side: t(`layoutDesigner.viewCube.${f.face}`),
              })}
              className={cn(
                'absolute inset-0 flex items-center justify-center border border-foreground/40 bg-card/90 font-semibold tracking-wide text-foreground uppercase backface-hidden hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden disabled:cursor-default',
                size < 64 ? 'text-[9px]' : 'text-xs',
              )}
              style={{ transform: `${f.transform} translateZ(${String(size / 2)}px)` }}
              onClick={() => {
                if (f.polar != null) onOrbit(f.azimuth, f.polar);
              }}
            >
              {t(`layoutDesigner.viewCube.${f.face}`)}
            </button>
          ))}
        </div>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-touch"
        aria-label={t('layoutDesigner.viewCube.home')}
        title={t('layoutDesigner.viewCube.home')}
        onClick={onHome}
      >
        <House className="h-4 w-4" />
      </Button>
    </div>
  );
}
