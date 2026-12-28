// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where the station popup of the site layout goes, in the 2D and the 3D view:
// beside the station (right of it, else left of it), vertically centered on
// it, beside an open window of the stage, and always inside the visible part of its container.

export interface PopupRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PopupBounds {
  /** The visible area, in the container's coordinates (scroll offsets included). */
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Space between the popup and the container edge, in px. */
export const POPUP_MARGIN = 12;

export function layoutPopupPosition(
  anchor: PopupRect,
  size: { width: number; height: number },
  bounds: PopupBounds,
  gap: number,
  /** An open window the popup must not cover (Live OCPP Commands, Load Management). */
  window: PopupRect | null = null,
): { left: number; top: number } {
  const minLeft = bounds.left + POPUP_MARGIN;
  const maxLeft = bounds.left + bounds.width - size.width - POPUP_MARGIN;
  let left = anchor.right + gap;
  if (left > maxLeft) left = anchor.left - size.width - gap;
  left = Math.max(minLeft, Math.min(left, maxLeft));
  const minTop = bounds.top + POPUP_MARGIN;
  const maxTop = bounds.top + bounds.height - size.height - POPUP_MARGIN;
  const center = (anchor.top + anchor.bottom) / 2;
  const top = Math.max(minTop, Math.min(center - size.height / 2, maxTop));
  if (window == null) return { left, top };
  const covers = (at: { left: number; top: number }): boolean =>
    at.left < window.right &&
    at.left + size.width > window.left &&
    at.top < window.bottom &&
    at.top + size.height > window.top;
  // The nearest place that covers none of the window; where none is free, the one beside the station.
  const beside = [
    { left: window.left - POPUP_MARGIN - size.width, top },
    { left: window.right + POPUP_MARGIN, top },
    { left, top: window.bottom + POPUP_MARGIN },
    { left, top: window.top - POPUP_MARGIN - size.height },
  ]
    .filter(
      (at) => at.left >= minLeft && at.left <= maxLeft && at.top >= minTop && at.top <= maxTop,
    )
    .sort(
      (a, b) => Math.hypot(a.left - left, a.top - top) - Math.hypot(b.left - left, b.top - top),
    );
  return covers({ left, top }) ? (beside[0] ?? { left, top }) : { left, top };
}

/** Places the popup element beside the anchor. */
export function placeLayoutPopup(
  popup: HTMLElement,
  anchor: PopupRect,
  bounds: PopupBounds,
  gap: number,
  window: PopupRect | null = null,
): void {
  const { left, top } = layoutPopupPosition(
    anchor,
    { width: popup.offsetWidth, height: popup.offsetHeight },
    bounds,
    gap,
    window,
  );
  popup.style.left = `${String(left)}px`;
  popup.style.top = `${String(top)}px`;
}
