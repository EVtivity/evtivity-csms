// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Whether a bar has room for the names under its icons. A language with long
// names in a narrow window has not: the bar then shows its icons, each with
// its name on hover, rather than running past the edges of the stage.

import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** Whether a bar that needs `neededPx` with its names fits; unknown needs (null) try the names. */
export function captionsFit(neededPx: number | null, roomPx: number): boolean {
  return neededPx == null || neededPx <= roomPx;
}

/** Space between the things of one row, in px. */
const GAP_PX = 8;

/** The room a bar has: the width of its row without what else stands in it. */
function roomOf(bar: HTMLElement): number {
  const row = bar.parentElement;
  if (row == null) return 0;
  const others = [...row.children].filter((c) => c !== bar);
  return others.reduce(
    (room, c) => room - c.getBoundingClientRect().width - GAP_PX,
    row.clientWidth,
  );
}

/**
 * What a bar needs in one row: its children side by side. One that fills the rest needs what is in
 * it, and nothing while it is empty.
 */
function neededBy(bar: HTMLElement): number {
  const px = (...values: string[]): number =>
    values.reduce((sum, v) => sum + (parseFloat(v) || 0), 0);
  const own = getComputedStyle(bar);
  let needed = px(own.paddingLeft, own.paddingRight, own.borderLeftWidth, own.borderRightWidth);
  for (const child of bar.children) {
    const style = getComputedStyle(child);
    if (style.flexBasis === '0px') {
      if (child.children.length === 0) continue;
      needed += px(style.paddingLeft, style.paddingRight);
      for (const part of child.children) needed += part.getBoundingClientRect().width;
      continue;
    }
    needed += child.getBoundingClientRect().width + px(style.marginLeft, style.marginRight);
  }
  return needed;
}

/**
 * Whether the names fit. `bar` is the bar's element, in the row whose width it
 * shares; `text` changes with the names, so they are measured again.
 */
export function useCaptionsFit(bar: HTMLElement | null, text: string): boolean {
  const [captions, setCaptions] = useState(true);
  // The width with the names, measured whenever they show.
  const needed = useRef<{ text: string; px: number } | null>(null);
  const check = useCallback(() => {
    if (bar == null) return;
    const room = roomOf(bar);
    if (room <= 0) return;
    if (captions) needed.current = { text, px: neededBy(bar) };
    setCaptions(captionsFit(needed.current?.text === text ? needed.current.px : null, room));
  }, [bar, captions, text]);
  useLayoutEffect(() => {
    check();
    const row = bar?.parentElement;
    if (row == null || typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(check);
    observer.observe(row);
    return () => {
      observer.disconnect();
    };
  }, [bar, check]);
  return captions;
}
