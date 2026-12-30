// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where the bar of a selection and the menus of the designer go: inside what
// the toolbar, the item list and the bars at the bottom leave free, clear of
// the handles and labels of the item. Pure, in px.

import { rectsMeet, type Rect } from './label-places';

export interface Size {
  width: number;
  height: number;
}

/** Space between the bar and what it stands beside. */
const BAR_GAP_PX = 12;
/** Space between a menu and what it stands beside. */
const MENU_GAP_PX = 8;

const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(max, v));

/**
 * The top left corner of the bar of a selection drawn in `box`: over it, else
 * under it, else past its handles and labels (`taken`), always inside `free`.
 * It covers the item only where no place clear of it is left (an item larger than the view).
 * A selection out of sight keeps its bar beside it, out of sight too.
 */
export function barPlace({
  box,
  taken,
  free,
  size,
}: {
  box: Rect;
  taken: readonly Rect[];
  free: Rect;
  size: Size;
}): { left: number; top: number } {
  const middle = (box.left + box.right) / 2;
  const left = clamp(
    middle - size.width / 2,
    free.left,
    Math.max(free.left, free.right - size.width),
  );
  const at = (top: number): Rect => ({
    left,
    top,
    right: left + size.width,
    bottom: top + size.height,
  });
  const over = (r: Rect): number => r.top - BAR_GAP_PX - size.height;
  const under = (r: Rect): number => r.bottom + BAR_GAP_PX;
  if (box.bottom < free.top) return { left, top: under(box) - size.height - BAR_GAP_PX };
  if (box.top > free.bottom) return { left, top: box.top };
  // Over it, under it, else the nearest place past a handle or a label.
  const from = (y: number): number => Math.abs(y + size.height / 2 - (box.top + box.bottom) / 2);
  const tops = [
    over(box),
    under(box),
    ...[free.top, free.bottom - size.height, ...taken.flatMap((r) => [over(r), under(r)])].sort(
      (a, b) => from(a) - from(b),
    ),
  ];
  const clear = tops.filter(
    (y) =>
      y >= free.top && y + size.height <= free.bottom && !taken.some((r) => rectsMeet(r, at(y))),
  );
  return { left, top: clear.find((y) => !rectsMeet(box, at(y))) ?? clear[0] ?? free.top };
}

/**
 * Where a menu of `size` opens from `anchor` (its button): beside `avoid` (the
 * item it changes and its bar) at the right, the left, under or over it, where
 * it fits whole. Else over or under its button, on the side with more room,
 * as high as that room (the menu scrolls).
 */
export function menuPlace({
  anchor,
  avoid,
  free,
  size,
}: {
  anchor: Rect;
  avoid: Rect;
  free: Rect;
  size: Size;
}): { left: number; top: number; maxHeight: number } {
  const height = free.bottom - free.top;
  const beside = clamp(anchor.top, free.top, Math.max(free.top, free.bottom - size.height));
  const along = clamp(
    (anchor.left + anchor.right - size.width) / 2,
    free.left,
    Math.max(free.left, free.right - size.width),
  );
  if (size.height <= height) {
    const right = avoid.right + MENU_GAP_PX;
    if (right + size.width <= free.right) return { left: right, top: beside, maxHeight: height };
    const left = avoid.left - MENU_GAP_PX - size.width;
    if (left >= free.left) return { left, top: beside, maxHeight: height };
    const under = avoid.bottom + MENU_GAP_PX;
    if (under + size.height <= free.bottom) return { left: along, top: under, maxHeight: height };
    const over = avoid.top - MENU_GAP_PX - size.height;
    if (over >= free.top) return { left: along, top: over, maxHeight: height };
  }
  const under = free.bottom - anchor.bottom - MENU_GAP_PX;
  const over = anchor.top - MENU_GAP_PX - free.top;
  const maxHeight = Math.max(0, under, over);
  return under >= over
    ? { left: along, top: anchor.bottom + MENU_GAP_PX, maxHeight }
    : { left: along, top: anchor.top - MENU_GAP_PX - Math.min(size.height, maxHeight), maxHeight };
}

/** Space between a field and its note. */
const NOTE_GAP_PX = 4;

/**
 * Which side of its `field` a note of `size` stands: under it, else over it, right or left of it,
 * the first inside `free` that covers nothing of `avoid` (the bar of the selection). Under it when
 * no side is free.
 */
export function noteSide({
  field,
  size,
  free,
  avoid,
}: {
  field: Rect;
  size: Size;
  free: Rect;
  avoid: Rect | null;
}): 'under' | 'over' | 'right' | 'left' {
  const left = (field.left + field.right - size.width) / 2;
  const top = (field.top + field.bottom - size.height) / 2;
  const places = {
    under: { left, top: field.bottom + NOTE_GAP_PX },
    over: { left, top: field.top - NOTE_GAP_PX - size.height },
    right: { left: field.right + NOTE_GAP_PX, top },
    left: { left: field.left - NOTE_GAP_PX - size.width, top },
  };
  const fits = (side: keyof typeof places, clear: boolean): boolean => {
    const at = places[side];
    const box = { ...at, right: at.left + size.width, bottom: at.top + size.height };
    // Its width may pass the free area under and over the field, as it always could.
    const sideways = side === 'under' || side === 'over';
    return (
      box.top >= free.top &&
      box.bottom <= free.bottom &&
      (sideways || (box.left >= free.left && box.right <= free.right)) &&
      !(clear && avoid != null && rectsMeet(avoid, box))
    );
  };
  return (
    (['under', 'over', 'right', 'left'] as const).find((side) => fits(side, true)) ??
    (!fits('under', false) && fits('over', false) ? 'over' : 'under')
  );
}
