// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The navigation bar under the canvas:
// what a drag does (orbit or pan), zoom in and out, fit the site, look at the
// selection, the 2D plan or 3D view, and the snapping (G cycles it too).
// The phone layout keeps Orbit, Pan, Fit to View, Look at Selection, one 2D
// or 3D toggle and Snap as icons; zoom and the pivot move to More Tools.
// View mode keeps what helps looking: Look at
// Selection, the pivot and Snap show in Edit mode only.

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Crosshair,
  Focus,
  Hand,
  LocateFixed,
  Map as MapIcon,
  Maximize,
  Rotate3d,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { ToolButton, ToolCaptions, SNAP_ICON } from './ToolButton';
import { useCaptionsFit } from './use-captions-fit';
import type { SnapMode } from './snap';
import type { CameraMode } from './DesignerRibbon';

type NavKey =
  | 'label'
  | 'orbit'
  | 'pan'
  | 'zoomIn'
  | 'zoomOut'
  | 'fit'
  | 'lookAt'
  | 'setPivot'
  | 'centerPivot';

export function DesignerNavBar({
  drag,
  onDrag,
  onZoom,
  onFit,
  onLookAt,
  canLookAt,
  camera,
  onCamera,
  snapMode,
  onNextSnap,
  pivotPicking,
  onSetPivot,
  onCenterPivot,
  compact = false,
  names = !compact,
  edit,
}: {
  /** The phone layout: six icons (272 px). */
  compact?: boolean;
  /** The names under the icons, where they fit (a phone has no room for them). */
  names?: boolean;
  /** Edit mode: the tools that work on the drawing show too. */
  edit: boolean;
  drag: 'orbit' | 'pan';
  onDrag: (drag: 'orbit' | 'pan') => void;
  /** Zoom by `steps` (positive comes closer). */
  onZoom: (steps: number) => void;
  onFit: () => void;
  onLookAt: () => void;
  canLookAt: boolean;
  camera: CameraMode;
  onCamera: (mode: CameraMode) => void;
  snapMode: SnapMode;
  onNextSnap: () => void;
  /** True while the next click on the ground sets the orbit center. */
  pivotPicking: boolean;
  onSetPivot: () => void;
  onCenterPivot: () => void;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const nav = (key: NavKey): string => t(`layoutDesigner.nav.${key}`);
  const plan = camera === 'plan';
  const [bar, setBar] = useState<HTMLDivElement | null>(null);
  const captions = useCaptionsFit(bar, `${i18n.language}:${String(edit)}:${snapMode}`);
  return (
    <ToolCaptions.Provider value={names && captions}>
      <div
        ref={setBar}
        data-designer-ui
        role="toolbar"
        aria-label={t('layoutDesigner.nav.label')}
        className="pointer-events-auto flex max-w-full items-center rounded-lg border bg-card/95 p-1 shadow-md"
      >
        <ToolButton
          side="top"
          label={nav('orbit')}
          icon={Rotate3d}
          disabled={plan}
          pressed={!plan && drag === 'orbit'}
          onClick={() => {
            onDrag('orbit');
          }}
        />
        <ToolButton
          side="top"
          label={nav('pan')}
          icon={Hand}
          pressed={plan || drag === 'pan'}
          onClick={() => {
            onDrag('pan');
          }}
        />
        {!compact && (
          <>
            <ToolButton
              side="top"
              label={nav('zoomIn')}
              icon={ZoomIn}
              onClick={() => {
                onZoom(1);
              }}
            />
            <ToolButton
              side="top"
              label={nav('zoomOut')}
              icon={ZoomOut}
              onClick={() => {
                onZoom(-1);
              }}
            />
          </>
        )}
        <ToolButton side="top" label={nav('fit')} icon={Maximize} onClick={onFit} />
        {edit && (
          <ToolButton
            side="top"
            label={nav('lookAt')}
            icon={Focus}
            disabled={!canLookAt}
            onClick={onLookAt}
          />
        )}
        {!compact && (
          <>
            {edit && (
              <>
                <ToolButton
                  side="top"
                  label={nav('setPivot')}
                  icon={Crosshair}
                  disabled={plan}
                  pressed={pivotPicking}
                  onClick={onSetPivot}
                />
                <ToolButton
                  side="top"
                  label={nav('centerPivot')}
                  icon={LocateFixed}
                  disabled={plan}
                  onClick={onCenterPivot}
                />
              </>
            )}
            <span className="mx-1 h-6 w-px bg-border" aria-hidden="true" />
            <ToolButton
              side="top"
              label={t('layoutDesigner.tools.orbit')}
              icon={Box}
              pressed={!plan}
              onClick={() => {
                onCamera('orbit');
              }}
            />
            <ToolButton
              side="top"
              label={t('layoutDesigner.tools.planView')}
              icon={MapIcon}
              pressed={plan}
              onClick={() => {
                onCamera('plan');
              }}
            />
          </>
        )}
        {compact && (
          // One toggle: the icon of the view a press goes to.
          <ToolButton
            side="top"
            label={t(plan ? 'layoutDesigner.tools.orbit' : 'layoutDesigner.tools.planView')}
            icon={plan ? Box : MapIcon}
            onClick={() => {
              onCamera(plan ? 'orbit' : 'plan');
            }}
          />
        )}
        {edit && (
          <>
            {!compact && <span className="mx-1 h-6 w-px bg-border" aria-hidden="true" />}
            <ToolButton
              side="top"
              label={t(`layoutDesigner.snap.${snapMode}`)}
              icon={SNAP_ICON[snapMode]}
              onClick={onNextSnap}
            />
          </>
        )}
      </div>
    </ToolCaptions.Provider>
  );
}
