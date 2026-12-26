// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The scale bar of the 2D plan view: a round length (1, 2 or 5 times a power
// of ten meters) drawn at the plan's scale, redrawn as the view zooms.

import { useTranslation } from 'react-i18next';
import { formatNumberUpTo } from '@/lib/formatting';
import { useFrameTick } from './CanvasOverlay';
import type { DesignerSceneApi } from './scene-api';

/** The bar is about this long on screen. */
const TARGET_PX = 120;

/** The largest 1, 2 or 5 times a power of ten that is at most `m`. */
export function roundLength(m: number): number {
  const power = 10 ** Math.floor(Math.log10(m));
  const step = [5, 2, 1].find((s) => s * power <= m) ?? 1;
  return step * power;
}

export function PlanScaleBar({ api }: { api: DesignerSceneApi }): React.JSX.Element | null {
  const { t } = useTranslation();
  useFrameTick(true);
  const a = api.toScreen({ x: 0, z: 0 });
  const b = api.toScreen({ x: 1, z: 0 });
  if (a == null || b == null) return null;
  const pxPerM = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(pxPerM > 0)) return null;
  const meters = roundLength(TARGET_PX / pxPerM);
  const length = formatNumberUpTo(meters, 2);
  return (
    <div
      role="img"
      aria-label={t('layoutDesigner.plan.scale', { length })}
      className="flex flex-col items-start gap-1 rounded-md border bg-card/95 px-2 py-1 text-xs tabular-nums shadow-md"
    >
      <span aria-hidden="true">{length} m</span>
      <span
        aria-hidden="true"
        className="block h-1.5 border-x-2 border-b-2 border-foreground"
        style={{ width: meters * pxPerM }}
      />
    </div>
  );
}
