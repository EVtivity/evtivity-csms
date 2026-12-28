// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where a floating part of the page (a tooltip, the list of a picker) is drawn, and how high.

/** Above the page and the dialogs; an anchor in a higher layer (a window of the layout) raises it. */
const LAYER = 50;

export interface FloatingHost {
  container: HTMLElement;
  /** The `z-index` of the floating part. */
  layer: number;
}

/**
 * The element to render into and the layer above whatever layer the anchor is in. An element in
 * full screen hides all the page outside it, so its floating parts go into it. The layers between
 * the anchor and the container count (a stage that fills the window and the window on it).
 */
export function floatingHost(anchor: HTMLElement, within?: HTMLElement | null): FloatingHost {
  const full = document.fullscreenElement;
  const container =
    within ?? (full instanceof HTMLElement && full.contains(anchor) ? full : document.body);
  let layer = LAYER;
  for (let el: HTMLElement | null = anchor; el != null && el !== container; el = el.parentElement) {
    const z = Number.parseInt(getComputedStyle(el).zIndex, 10);
    if (!Number.isNaN(z)) layer = Math.max(layer, z);
  }
  return { container, layer };
}
