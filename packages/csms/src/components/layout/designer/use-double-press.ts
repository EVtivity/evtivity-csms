// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one handler of a double click (mouse, pen) and a double tap (touch) on the
// designer's stage, in View and Edit mode, 2D and 3D. The scene's own handler is
// off there (`doubleClickFocus`): two handlers would each move the view.

import { useRef } from 'react';
import { DOUBLE_TAP_MS, isDoubleTap } from '../site-layout-camera-nav';

/** A finger that moved further than this dragged, in px. */
const TAP_MOVE_PX = 5;

interface Tap {
  x: number;
  y: number;
  timeMs: number;
}

/**
 * Whether the drawing was pressed, not a bar, panel, window or popup over it: the canvas, a
 * station marker on it, or the stage itself, which is the target while a press holds the pointer.
 */
function onDrawing(e: React.SyntheticEvent<HTMLElement>): boolean {
  const target = e.target as HTMLElement;
  return (
    target === e.currentTarget ||
    target.tagName === 'CANVAS' ||
    target.closest('[data-scene-marker]') != null
  );
}

export function useDoublePress(
  onDoublePress: (at: { clientX: number; clientY: number }, touch: boolean) => void,
): {
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLElement>) => void;
  onDoubleClick: (e: React.MouseEvent<HTMLElement>) => void;
} {
  const touch = useRef(false);
  const down = useRef<Tap | null>(null);
  const lastTap = useRef<Tap | null>(null);
  const tapOf = (e: React.PointerEvent): Tap => ({
    x: e.clientX,
    y: e.clientY,
    timeMs: e.timeStamp,
  });
  return {
    onPointerDown: (e) => {
      touch.current = e.pointerType === 'touch';
      // A second finger makes it a pinch.
      const tap = touch.current && e.isPrimary && onDrawing(e);
      down.current = tap ? tapOf(e) : null;
      if (!tap) lastTap.current = null;
    },
    onPointerUp: (e) => {
      const from = down.current;
      down.current = null;
      if (from == null) return;
      const tap = tapOf(e);
      if (
        Math.hypot(tap.x - from.x, tap.y - from.y) > TAP_MOVE_PX ||
        tap.timeMs - from.timeMs > DOUBLE_TAP_MS
      ) {
        lastTap.current = null;
        return;
      }
      const double = isDoubleTap(lastTap.current, tap);
      lastTap.current = double ? null : tap;
      if (double) onDoublePress(e, true);
    },
    onDoubleClick: (e) => {
      // Browsers differ on a double click after two taps: the taps count.
      if (!touch.current && onDrawing(e)) onDoublePress(e, false);
    },
  };
}
