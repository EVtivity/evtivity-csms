// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the designer draws over the 3D canvas, following the camera every
// frame: the outline of the selected element (or the ghost of a tile being
// dropped), its handles, and its measurements. A handle starts a drag; a
// measurement opens a number field in place (Enter or leaving it applies, Escape
// cancels).

import { onSceneViewDrawn } from '../site-layout-frame-signal';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FieldError } from '@/components/ui/field-error';
import { formatNumber } from '@/lib/formatting';
import { cn } from '@/lib/utils';
import type { Point } from '@evtivity/lib/site-layout-design';
import { FieldNote } from './FieldNote';
import { placedLabels, type Rect } from './label-places';
import { NumberField } from './number-field';
import { useOwnPress } from './use-own-press';
import type { DesignerSceneApi } from './scene-api';
import { textFits, type Handle, type Measure, type TextField } from './shape-ops';

/**
 * The layer that holds what is drawn over the canvas. A drag that moves the view or an item never
 * marks the text of a label; what is typed in an open field can still be marked.
 */
export const OVERLAY_CLASS =
  'pointer-events-none absolute inset-0 overflow-hidden select-none [&_input]:select-text';

export interface OverlayShape {
  outline: readonly Point[];
  closed: boolean;
  handles: readonly Handle[];
  measures: readonly Measure[];
  /** Text typed on the object (a label, a space number). */
  texts: readonly TextField[];
  /** A ghost (a tile being dropped, an element being dragged) draws dashed. */
  ghost: boolean;
}

// `touch-none`: without it the browser takes a finger's drag for a scroll and cancels it.
// A finger gets a 44 px hit area around the drawn dot (an empty `before` box the press lands on).
export const HANDLE_BASE =
  'pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 touch-none shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden pointer-coarse:before:absolute pointer-coarse:before:top-1/2 pointer-coarse:before:left-1/2 pointer-coarse:before:size-11 pointer-coarse:before:-translate-x-1/2 pointer-coarse:before:-translate-y-1/2';
export const HANDLE_CLASS: Record<Handle['kind'], string> = {
  turn: `${HANDLE_BASE} h-4 w-4 cursor-grab rounded-full border-2 border-primary bg-background`,
  move: `${HANDLE_BASE} h-5 w-5 cursor-move rounded-full border-2 border-background bg-primary`,
  midpoint: `${HANDLE_BASE} h-3 w-3 cursor-copy rounded-full border border-primary bg-primary/40`,
  corner: `${HANDLE_BASE} h-3.5 w-3.5 cursor-move rounded-sm border-2 border-primary bg-background`,
  vertex: `${HANDLE_BASE} h-3.5 w-3.5 cursor-move rounded-sm border-2 border-primary bg-background`,
  rowEnd: `${HANDLE_BASE} h-3.5 w-3.5 cursor-ew-resize rounded-sm border-2 border-primary bg-background`,
};

type MeasureName = 'width' | 'depth' | 'angle' | 'spaces' | 'edge' | 'lineWidth' | 'gap';

function measureName(id: string): MeasureName {
  const head = id.split(':')[0];
  return head === 'width' ||
    head === 'depth' ||
    head === 'angle' ||
    head === 'spaces' ||
    head === 'lineWidth' ||
    head === 'gap'
    ? head
    : 'edge';
}

/**
 * Re-renders after each frame the scene draws for a changed view or scene while
 * `on`, so the overlay follows the camera; idle frames and animation steps skip it.
 */
export function useFrameTick(on: boolean): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!on) return undefined;
    return onSceneViewDrawn(() => {
      setTick((t) => (t + 1) % 1_000_000);
    });
  }, [on]);
  return tick;
}

/** What a measurement shows: its number and unit. */
function useMeasureText(): (m: Measure) => string {
  const { t } = useTranslation();
  return (m) => {
    const unit = t(`layoutDesigner.units.${m.unit}`, { count: m.value });
    return `${formatNumber(m.value, m.unit === 'count' ? 0 : 2)}${unit === '' ? '' : ` ${unit}`}`;
  };
}

/** The boxes the handles of a shape take, in px. */
export function handleRects(
  shape: OverlayShape,
  screen: (p: Point) => { x: number; y: number } | null,
): Rect[] {
  if (shape.ghost) return [];
  return shape.handles.flatMap((h) => {
    const at = screen(h.at);
    return at == null ? [] : [{ left: at.x - 9, right: at.x + 9, top: at.y - 9, bottom: at.y + 9 }];
  });
}

/** Where the measurements of a shape go, clear of its handles and of each other. */
export function useMeasurePlaces(): (
  shape: OverlayShape,
  screen: (p: Point) => { x: number; y: number } | null,
) => Array<{ m: Measure; x: number; y: number; rect: Rect }> {
  const textOf = useMeasureText();
  return (shape, screen) => {
    const seen = shape.measures.flatMap((m) => {
      const at = screen(m.at);
      return at == null ? [] : [{ m, ...at }];
    });
    const places = placedLabels(
      seen.map(({ m, x, y }) => ({ x, y, text: textOf(m) })),
      handleRects(shape, screen),
    );
    return seen.flatMap(({ m }, i) => {
      const place = places[i];
      return place == null ? [] : [{ m, ...place }];
    });
  };
}

export function MeasureLabel({
  m,
  at,
  onApply,
}: {
  m: Measure;
  at: { x: number; y: number };
  onApply: ((id: string, value: number) => void) | null;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const unit = t(`layoutDesigner.units.${m.unit}`, { count: m.value });
  const text = useMeasureText()(m);
  const name = t(`layoutDesigner.measures.${measureName(m.id)}`);
  return (
    <div
      data-designer-ui
      // While it is typed in, the field and its note lie over every label and tag beside them.
      // Closed, only its button takes a press: this box is a few px higher, and a press there
      // belongs to the canvas. While an item is dragged the whole label lets the pointer through.
      className={cn(
        'absolute -translate-x-1/2 -translate-y-1/2 has-[input]:z-10',
        editing && onApply != null ? 'pointer-events-auto' : 'pointer-events-none',
      )}
      style={{ left: at.x, top: at.y }}
    >
      {editing ? (
        <NumberField
          name={name}
          value={m.value}
          range={m.range}
          unit={m.unit === 'm' ? unit : ''}
          className="w-24"
          onApply={(v) => {
            onApply?.(m.id, v);
          }}
          onClose={() => {
            setEditing(false);
          }}
        />
      ) : (
        <button
          type="button"
          data-canvas-part
          disabled={onApply == null}
          aria-label={t('layoutDesigner.editMeasure', { name, value: text })}
          className="pointer-events-auto touch-none rounded-sm bg-foreground/85 px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-background tabular-nums shadow-sm hover:bg-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden disabled:pointer-events-none"
          onClick={() => {
            setEditing(true);
          }}
        >
          {text}
        </button>
      )}
    </div>
  );
}

/**
 * A text on the object: a click opens it in place, Enter or leaving the field
 * keeps it (a phone's keypad may have no Enter), Escape drops it. A text too long says the limit and stays open. A drag moves the
 * object the text covers.
 */
function TextLabel({
  field,
  at,
  onApply,
  onPress,
}: {
  field: TextField;
  at: { x: number; y: number };
  onApply: (id: TextField['id'], value: string) => void;
  onPress: (e: React.PointerEvent) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const inputId = useId();
  const [editing, setEditing] = useState<string | null>(null);
  const name = t(`layoutDesigner.texts.${field.id}`);
  const tooLong = editing != null && !textFits(editing, field.max);
  const apply = () => {
    if (editing == null || tooLong) return;
    onApply(field.id, editing);
    setEditing(null);
  };
  const shown = field.value === '' ? t('layoutDesigner.texts.empty') : field.value;
  return (
    <div
      data-designer-ui
      // While it is typed in, the field and its note lie over every label and tag beside them.
      className={cn(
        'absolute -translate-x-1/2 -translate-y-1/2 has-[input]:z-10',
        editing != null ? 'pointer-events-auto' : 'pointer-events-none',
      )}
      style={{ left: at.x, top: at.y }}
    >
      {editing != null ? (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            apply();
          }}
        >
          <Label htmlFor={inputId} className="sr-only">
            {name}
          </Label>
          <Input
            id={inputId}
            autoFocus
            className="w-36 bg-card"
            aria-invalid={tooLong}
            aria-describedby={tooLong ? `${inputId}-error` : undefined}
            value={editing}
            onChange={(e) => {
              setEditing(e.target.value);
            }}
            onBlur={() => {
              if (editing === field.value) setEditing(null);
              else apply();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setEditing(null);
              }
            }}
          />
          {tooLong && (
            <FieldNote>
              <FieldError id={`${inputId}-error`} align="center">
                {t('validation.maxLength', { max: field.max })}
              </FieldError>
            </FieldNote>
          )}
        </form>
      ) : (
        <button
          type="button"
          data-canvas-part
          aria-label={t('layoutDesigner.editText', { name, value: field.value })}
          onPointerDown={onPress}
          className="pointer-events-auto touch-none rounded-md border-2 border-primary bg-card px-2 py-0.5 text-sm font-semibold whitespace-nowrap shadow-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          onClick={() => {
            setEditing(field.value);
          }}
        >
          {shown}
        </button>
      )}
    </div>
  );
}

export function CanvasOverlay({
  api,
  shape,
  onHandleDown,
  onMeasure,
  onText,
  onTextDown,
}: {
  api: DesignerSceneApi | null;
  shape: OverlayShape | null;
  onHandleDown: (handle: Handle, e: React.PointerEvent) => void;
  onMeasure: ((id: string, value: number) => void) | null;
  onText: (id: TextField['id'], value: string) => void;
  /** A press on a text of the object: a drag from there moves the object. */
  onTextDown: (e: React.PointerEvent) => void;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const ownPress = useOwnPress();
  const places = useMeasurePlaces();
  useFrameTick(api != null && shape != null);
  if (api == null || shape == null) return null;
  const screen = (p: Point) => api.toScreen(p, 0.05);
  const pts = shape.outline.map(screen);
  if (pts.some((p) => p == null)) return null;
  const path = (pts as Array<{ x: number; y: number }>)
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' ');
  return (
    <div className={OVERLAY_CLASS} {...ownPress}>
      <svg className="absolute inset-0 h-full w-full" aria-hidden="true">
        <path
          d={`${path}${shape.closed ? ' Z' : ''}`}
          className="fill-primary/10 stroke-primary"
          strokeWidth={2}
          strokeDasharray={shape.ghost ? '6 4' : undefined}
        />
      </svg>
      {!shape.ghost &&
        shape.handles.map((h) => {
          const at = screen(h.at);
          if (at == null) return null;
          return (
            <button
              key={h.id}
              type="button"
              data-canvas-part
              data-designer-ui
              aria-label={t(`layoutDesigner.handles.${h.kind}`)}
              title={t(`layoutDesigner.handles.${h.kind}`)}
              className={HANDLE_CLASS[h.kind]}
              style={{ left: at.x, top: at.y }}
              onPointerDown={(e) => {
                e.stopPropagation();
                onHandleDown(h, e);
              }}
            />
          );
        })}
      {!shape.ghost &&
        shape.texts.map((f) => {
          const at = screen(f.at);
          return at == null ? null : (
            <TextLabel
              key={`${f.id}:${f.value}`}
              field={f}
              at={at}
              onApply={onText}
              onPress={onTextDown}
            />
          );
        })}
      {places(shape, screen).map(({ m, x, y }) => (
        <MeasureLabel
          key={`${m.id}:${String(m.value)}`}
          m={m}
          at={{ x, y }}
          onApply={shape.ghost ? null : onMeasure}
        />
      ))}
    </div>
  );
}
