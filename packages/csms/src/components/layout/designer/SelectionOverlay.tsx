// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the canvas draws round a selection: the outline of every item when
// several are selected, a red outline on an item that overlaps another, a
// dimension line to the nearest neighbour on each side (click its length to
// type the distance; red when it leaves a drive aisle under the standard),
// the selection box being dragged out, and the selection's action buttons.

import { useTranslation } from 'react-i18next';
import { formatNumberUpTo } from '@/lib/formatting';
import {
  HANDLE_CLASS,
  MeasureLabel,
  handleRects,
  useFrameTick,
  useMeasurePlaces,
  type OverlayShape,
} from './CanvasOverlay';
import { placedLabels } from './label-places';
import { SelectionActions } from './SelectionActions';
import type { Appearance } from '@evtivity/lib/site-layout-design';
import { measureRange } from './shape-ops';
import type { Gap } from './selection-ops';
import type { CanvasEditing, SelectBox, SelectionView } from './use-canvas-editing';
import { useOwnPress } from './use-own-press';
import type { DesignerSceneApi, FloorPoint } from './scene-api';

type Screen = { x: number; y: number };

/** Where along a gap its length shows, from the selection toward the neighbour. */
const LABEL_ALONG = 0.7;
/** A length stays at least this far from the selection, in px, so a finger on the item misses it. */
const LABEL_CLEAR_PX = 40;

/** The place of a gap's length between its two ends on the screen. */
export function gapLabelAt(from: Screen, to: Screen): Screen {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (length === 0) return from;
  const along = Math.max(length * LABEL_ALONG, LABEL_CLEAR_PX) / length;
  return { x: from.x + (to.x - from.x) * along, y: from.y + (to.y - from.y) * along };
}
/** How far past the selection's right edge its turn handle stands, in meters. */
const TURN_HANDLE_M = 1.5;
/** Space between the selection and its bar, in px. */
const BAR_GAP_PX = 12;
/** The same past the measurements an item has round it. */
const BAR_GAP_MEASURED_PX = 44;
/** The bar's height (one row of icon buttons), in px. */
const BAR_HEIGHT_PX = 44;
/** The top of the stage the toolbar covers, in px: the bar goes under the selection rather than there. */
const TOP_CLEAR_PX = 96;

function pathOf(pts: readonly Screen[], closed: boolean): string {
  return (
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ') +
    (closed ? ' Z' : '')
  );
}

export function SelectionOverlay({
  api,
  own,
  topClearPx = TOP_CLEAR_PX,
  view: selectionView,
  box,
  count,
  ids,
  grouped,
  pinned,
  onGroup,
  onUngroup,
  onPin,
  onGap,
  showGaps,
  showWarnings,
  handles,
  onHandleDown,
  onDuplicate,
  onTurn,
  onMirror,
  look,
  onDelete,
  refusals,
  siteId,
}: {
  api: DesignerSceneApi | null;
  /** What the canvas draws round the one selected item (`CanvasOverlay`). */
  own: OverlayShape | null;
  /** The top of the stage the toolbar covers. */
  topClearPx?: number | undefined;
  view: SelectionView | null;
  box: SelectBox | null;
  count: number;
  /** The selected item ids (their drawn box places the action bar). */
  ids: readonly string[];
  grouped: boolean;
  pinned: boolean;
  onGroup: () => void;
  onUngroup: () => void;
  onPin: (on: boolean) => void;
  onGap: (gap: Gap, valueM: number) => void;
  /** Inspect: the distances to the neighbours. */
  showGaps: boolean;
  /** Inspect: the overlap and narrow aisle warnings. */
  showWarnings: boolean;
  /** The selection's own move and turn handles (several items, none locked). */
  handles: boolean;
  onHandleDown: (kind: 'move' | 'turn', e: React.PointerEvent) => void;
  onDuplicate: () => void;
  onTurn: () => void;
  onMirror: () => void;
  /** The material and color of the selected surfaces, when any are selected. */
  look?:
    | { value: Appearance | undefined; onChange: (look: Appearance | undefined) => void }
    | undefined;
  onDelete: () => void;
  refusals: CanvasEditing['refusals'];
  siteId: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  // Inspect turns the distances and the warnings on and off.
  const shown =
    selectionView == null
      ? null
      : {
          ...selectionView,
          gaps: showGaps
            ? selectionView.gaps.map((g) => (showWarnings ? g : { ...g, narrowAisle: false }))
            : [],
          overlaps: showWarnings ? selectionView.overlaps : [],
        };
  const ownPress = useOwnPress();
  const measurePlaces = useMeasurePlaces();
  useFrameTick(api != null && (shown != null || box != null));
  const view = shown;
  if (api == null || (view == null && box == null)) return null;
  const screen = (p: FloorPoint): Screen | null => api.toScreen(p, 0.05);
  const shape = (outline: readonly FloorPoint[]): Screen[] | null => {
    const pts = outline.map(screen);
    return pts.some((p) => p == null) ? null : (pts as Screen[]);
  };
  const corners =
    view == null
      ? []
      : [
          { x: view.bounds.minX, z: view.bounds.minZ },
          { x: view.bounds.maxX, z: view.bounds.minZ },
          { x: view.bounds.maxX, z: view.bounds.maxZ },
          { x: view.bounds.minX, z: view.bounds.maxZ },
        ]
          .map(screen)
          .filter((p): p is Screen => p != null);
  const top = corners.length === 4 ? Math.min(...corners.map((p) => p.y)) : null;
  const middleX =
    corners.length === 4
      ? (Math.min(...corners.map((p) => p.x)) + Math.max(...corners.map((p) => p.x))) / 2
      : null;
  // The bar goes over what the selection draws (its full height), else under it.
  const drawn = view != null ? api.screenBoxOf(ids) : null;
  const boxTop = drawn?.minY ?? top;
  const boxBottom =
    drawn?.maxY ?? (corners.length === 4 ? Math.max(...corners.map((p) => p.y)) : null);
  const barX = drawn != null ? (drawn.minX + drawn.maxX) / 2 : middleX;
  // The distances keep clear of the selected item's own handles and measurements.
  const covered =
    own == null
      ? []
      : [...handleRects(own, screen), ...measurePlaces(own, screen).map((place) => place.rect)];
  const gapEnds = (view?.gaps ?? []).flatMap((g) => {
    const [a, b] = [screen(g.from), screen(g.to)];
    return a == null || b == null ? [] : [{ g, ...gapLabelAt(a, b) }];
  });
  const gapPlaces = placedLabels(
    gapEnds.map(({ g, x, y }) => ({ x, y, text: `${formatNumberUpTo(g.valueM, 2)} m` })),
    covered,
  );
  const barGap = own != null && own.measures.length > 0 ? BAR_GAP_MEASURED_PX : BAR_GAP_PX;
  const above = boxTop != null && boxTop - barGap - BAR_HEIGHT_PX >= topClearPx;
  const barY = above ? boxTop - barGap : (boxBottom ?? 0) + barGap;

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" {...ownPress}>
      <svg className="absolute inset-0 h-full w-full" aria-hidden="true">
        {view?.outlines.map((o) => {
          const pts = shape(o.outline);
          return pts == null ? null : (
            <path
              key={o.id}
              d={pathOf(pts, o.closed)}
              className="fill-primary/10 stroke-primary"
              strokeWidth={2}
              strokeDasharray={view.moving ? '6 4' : undefined}
            />
          );
        })}
        {view?.overlaps.map((o) => {
          const pts = shape(o.outline);
          return pts == null ? null : (
            <path
              key={`overlap:${o.id}`}
              d={pathOf(pts, true)}
              className="fill-destructive/20 stroke-destructive"
              strokeWidth={2.5}
            />
          );
        })}
        {view?.gaps.map((g) => {
          const a = screen(g.from);
          const b = screen(g.to);
          return a == null || b == null ? null : (
            <line
              key={`gap:${g.side}`}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              className={g.narrowAisle ? 'stroke-destructive' : 'stroke-foreground/70'}
              strokeWidth={1.5}
              strokeDasharray="4 3"
            />
          );
        })}
        {box != null && (
          <rect
            x={Math.min(box.x0, box.x1)}
            y={Math.min(box.y0, box.y1)}
            width={Math.abs(box.x1 - box.x0)}
            height={Math.abs(box.y1 - box.y0)}
            className="fill-primary/10 stroke-primary"
            strokeWidth={1.5}
            strokeDasharray="4 3"
          />
        )}
      </svg>
      {gapEnds.map(({ g }, i) => {
        const mid = gapPlaces[i];
        if (view == null || mid == null) return null;
        return (
          <div key={`gap-label:${g.side}`}>
            <MeasureLabel
              m={{
                id: `gap:${g.side}`,
                at: g.from,
                value: g.valueM,
                unit: 'm',
                range: measureRange('gap:'),
              }}
              at={mid}
              onApply={
                view.moving
                  ? null
                  : (_, value) => {
                      onGap(g, value);
                    }
              }
            />
            {g.narrowAisle && (
              <p
                className="absolute -translate-x-1/2 rounded-sm bg-destructive px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-destructive-foreground shadow-sm"
                style={{ left: mid.x, top: mid.y + 12 }}
              >
                {t('layoutDesigner.warn.narrowAisle', {
                  min: formatNumberUpTo(view.aisleM, 1),
                })}
              </p>
            )}
          </div>
        );
      })}
      {view != null &&
        handles &&
        !view.moving &&
        (['move', 'turn'] as const).map((kind) => {
          const mid = {
            x: (view.bounds.minX + view.bounds.maxX) / 2,
            z: (view.bounds.minZ + view.bounds.maxZ) / 2,
          };
          // The turn handle stands past the selection's right edge, clear of the action buttons.
          const at = screen(
            kind === 'move' ? mid : { x: view.bounds.maxX + TURN_HANDLE_M, z: mid.z },
          );
          if (at == null) return null;
          return (
            <button
              key={kind}
              type="button"
              data-designer-ui
              aria-label={t(`layoutDesigner.handles.${kind}`)}
              title={t(`layoutDesigner.handles.${kind}`)}
              className={HANDLE_CLASS[kind]}
              style={{ left: at.x, top: at.y }}
              onPointerDown={(e) => {
                e.stopPropagation();
                onHandleDown(kind, e);
              }}
            />
          );
        })}
      {view != null && !view.moving && barX != null && boxTop != null && (
        <SelectionActions
          at={{ x: barX, y: barY }}
          below={!above}
          count={count}
          grouped={grouped}
          pinned={pinned}
          onGroup={onGroup}
          onUngroup={onUngroup}
          onPin={onPin}
          warning={view.overlaps.length > 0 ? t('layoutDesigner.warn.overlap') : null}
          onDuplicate={onDuplicate}
          onTurn={onTurn}
          onMirror={onMirror}
          onDelete={onDelete}
          refusals={refusals}
          siteId={siteId}
          look={look}
        />
      )}
    </div>
  );
}
