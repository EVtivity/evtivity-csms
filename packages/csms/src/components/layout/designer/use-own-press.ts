// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What appears over the canvas ignores the press that made it appear. A tap
// on an item draws its measurements and buttons under the finger, and the
// browser gives the click of that same tap to what lies there now: without
// this, the number field of a distance opened by itself.

import { useRef } from 'react';

/** Handlers for the element that holds the labels and buttons: only a press begun on one clicks it. */
export function useOwnPress(): {
  onPointerDownCapture: () => void;
  onClickCapture: (e: React.MouseEvent) => void;
} {
  const pressed = useRef(false);
  return {
    onPointerDownCapture: () => {
      pressed.current = true;
    },
    onClickCapture: (e) => {
      const own = pressed.current;
      pressed.current = false;
      // A click by the keyboard or a screen reader has no press (`detail` 0).
      if (own || e.detail === 0) return;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
