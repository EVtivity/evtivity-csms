// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The drawing inside a page that scrolls (the Dashboard card): one finger on it
// scrolls the page, and two fingers have the view. Mouse and wheel stay as they are.

import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export interface PageScroll {
  /** One finger scrolls the page (true) or turns the view (false, the start). */
  set: (on: boolean) => void;
  dispose: () => void;
}

export function createPageScroll(
  controls: Pick<OrbitControls, 'touches'>,
  canvas: HTMLElement,
): PageScroll {
  let scrolls = false;
  let own = { ...controls.touches };
  // The browser scrolls with two fingers as well: from the second one on the touch is the view's.
  const keepTwoFingers = (e: TouchEvent): void => {
    if (scrolls && e.touches.length > 1 && e.cancelable) e.preventDefault();
  };
  canvas.addEventListener('touchstart', keepTwoFingers, { passive: false });
  canvas.addEventListener('touchmove', keepTwoFingers, { passive: false });
  return {
    set(on) {
      if (on === scrolls) return;
      scrolls = on;
      if (on) {
        own = { ...controls.touches };
        // Two fingers turn the view, which one finger no longer does; the pinch zooms toward them.
        Object.assign(controls.touches, { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE });
      } else {
        Object.assign(controls.touches, own);
      }
      // OrbitControls sets `none` when it starts.
      canvas.style.touchAction = on ? 'pan-x pan-y' : 'none';
    },
    dispose() {
      canvas.removeEventListener('touchstart', keepTwoFingers);
      canvas.removeEventListener('touchmove', keepTwoFingers);
    },
  };
}
