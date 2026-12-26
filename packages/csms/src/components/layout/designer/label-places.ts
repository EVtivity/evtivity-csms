// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where labels go when they would cover each other: a name that does not fit
// is left out, a measurement moves aside. Pure, in px of the stage.

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const GAP_PX = 2;
/** The drawn width of one character of a `text-xs` label, and its padding. */
const CHAR_PX = 7;
const PAD_PX = 14;
const LABEL_HEIGHT_PX = 20;

/** The box of a label centered at (x, y); its width comes from its text, so nothing is measured per frame. */
export function labelRect(x: number, y: number, text: string): Rect {
  const w = text.length * CHAR_PX + PAD_PX;
  return {
    left: x - w / 2,
    right: x + w / 2,
    top: y - LABEL_HEIGHT_PX / 2,
    bottom: y + LABEL_HEIGHT_PX / 2,
  };
}

export function rectsMeet(a: Rect, b: Rect): boolean {
  return (
    a.left < b.right + GAP_PX &&
    a.right > b.left - GAP_PX &&
    a.top < b.bottom + GAP_PX &&
    a.bottom > b.top - GAP_PX
  );
}

/** Which of these labels show: each one that covers none shown before it. */
export function fittingLabels(boxes: readonly Rect[]): boolean[] {
  const shown: Rect[] = [];
  return boxes.map((box) => {
    if (shown.some((s) => rectsMeet(s, box))) return false;
    shown.push(box);
    return true;
  });
}

/** The steps a covered measurement tries, nearest first, in label heights and half widths. */
const STEPS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [0, 1.2],
  [0, -1.2],
  [1.1, 0],
  [-1.1, 0],
  [1.1, 1.2],
  [-1.1, 1.2],
  [1.1, -1.2],
  [-1.1, -1.2],
  [0, 2.4],
  [0, -2.4],
  [2.2, 0],
  [-2.2, 0],
];

/**
 * Where each measurement goes: at its own place, or beside it when a handle or
 * another measurement is there. One with no free place near stays where it is.
 */
export function placedLabels(
  labels: ReadonlyArray<{ x: number; y: number; text: string }>,
  taken: readonly Rect[],
): Array<{ x: number; y: number; rect: Rect }> {
  const used = [...taken];
  return labels.map(({ x, y, text }) => {
    const own = labelRect(x, y, text);
    const w = own.right - own.left;
    const place = STEPS.map(([dx, dy]) => {
      const at = { x: x + dx * w, y: y + dy * LABEL_HEIGHT_PX };
      return { ...at, rect: labelRect(at.x, at.y, text) };
    }).find((p) => !used.some((u) => rectsMeet(u, p.rect))) ?? { x, y, rect: own };
    used.push(place.rect);
    return place;
  });
}
