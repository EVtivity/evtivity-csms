// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The station IDs of the designer's 2D plan view,
// written under each charger the way a site plan names its equipment. They
// follow the view every frame and take no clicks; one that would cover another
// is left out until the view is near enough.

import { useFrameTick } from './CanvasOverlay';
import { fittingLabels, labelRect } from './label-places';
import { planMarkerLiftPx } from './plan-symbols';
import type { SiteScene } from '../site-layout-scene-types';

/** Space between a charger and its ID, in px. */
const LABEL_GAP_PX = 10;
/** Half the height of a name, in px. */
const LABEL_HALF_PX = 8;
/** Under this many px per meter the plan is too small for names: they would cover each other. */
const MIN_PX_PER_M = 6;

export function PlanStationLabels({
  scene,
  stations,
}: {
  scene: SiteScene | null;
  stations: ReadonlyArray<{ id: string; stationId: string }>;
}): React.JSX.Element | null {
  useFrameTick(scene != null);
  if (scene == null) return null;
  const names = stations.flatMap((s) => {
    const p = scene.labelPoint(s.id);
    if (p == null || !p.visible || p.pxPerMeter < MIN_PX_PER_M) return [];
    // The station's point lies one marker lift below `p` (`labelPoint` in the plan view): the ID goes under its symbol.
    const top = p.y + 2 * planMarkerLiftPx(p.pxPerMeter) + LABEL_GAP_PX;
    return [{ ...s, x: p.x, top }];
  });
  const shown = fittingLabels(names.map((n) => labelRect(n.x, n.top + LABEL_HALF_PX, n.stationId)));
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      {names.map((n, i) =>
        shown[i] === true ? (
          <span
            key={n.id}
            className="absolute -translate-x-1/2 rounded-sm bg-card/90 px-1 text-xs font-medium whitespace-nowrap text-foreground tabular-nums shadow-xs"
            style={{ left: n.x, top: n.top }}
          >
            {n.stationId}
          </span>
        ) : null,
      )}
    </div>
  );
}
