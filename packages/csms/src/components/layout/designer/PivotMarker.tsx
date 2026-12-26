// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The orbit center of the designer's 3D view: a
// crosshair on the point every orbit turns around. It starts at the layout's
// center; Set Pivot and Center Pivot in the nav bar move it.

import { useTranslation } from 'react-i18next';
import { useFrameTick } from './CanvasOverlay';
import type { SiteScene } from '../site-layout-scene-types';

/** The crosshair's size, in px. */
const SIZE = 22;

export function PivotMarker({ scene }: { scene: SiteScene | null }): React.JSX.Element | null {
  const { t } = useTranslation();
  useFrameTick(scene != null);
  const at = scene?.pivotPoint() ?? null;
  if (at == null) return null;
  return (
    <svg
      role="img"
      aria-label={t('layoutDesigner.nav.pivot')}
      width={SIZE}
      height={SIZE}
      viewBox="0 0 22 22"
      className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 text-link drop-shadow"
      style={{ left: at.x, top: at.y }}
    >
      <circle cx="11" cy="11" r="6" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="11" cy="11" r="1.5" fill="currentColor" />
      <path
        d="M11 1v5M11 16v5M1 11h5M16 11h5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
