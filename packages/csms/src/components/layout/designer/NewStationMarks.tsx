// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Marks the chargers the saved layout does not hold yet: added to the site
// after the save and placed automatically. The marks follow the view and take
// no clicks; the Browser says the same beside each station.

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { useFrameTick } from './CanvasOverlay';
import type { SiteScene } from '../site-layout-scene-types';

/** Above the state marker of the charger (24 px at most), in px. */
const ABOVE_MARKER_PX = 34;

export function NewStationMarks({
  scene,
  ids,
}: {
  scene: SiteScene | null;
  /** The view ids of the new chargers. */
  ids: readonly string[];
}): React.JSX.Element | null {
  const { t } = useTranslation();
  useFrameTick(scene != null && ids.length > 0);
  if (scene == null || ids.length === 0) return null;
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      {ids.map((id) => {
        const p = scene.labelPoint(id);
        if (p == null || !p.visible) return null;
        return (
          <Badge
            key={id}
            size="sm"
            className="absolute -translate-x-1/2 shadow-md"
            style={{ left: p.x, top: p.y - ABOVE_MARKER_PX }}
          >
            {t('layoutDesigner.newStation')}
          </Badge>
        );
      })}
    </div>
  );
}
