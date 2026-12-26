// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The signal the 3D site layout scene sends after it drew a frame for a changed
// view or scene (not a frame that only steps the live animations). The overlays
// drawn over the canvas (view cube, plan labels, selection boxes, measures)
// follow the camera through it instead of re-rendering on every animation frame.

const listeners = new Set<() => void>();

/** Calls `listener` after each frame drawn for a changed view or scene; returns the unsubscribe. */
export function onSceneViewDrawn(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Sent by the scene after it drew a frame for a changed view or scene. */
export function emitSceneViewDrawn(): void {
  for (const listener of listeners) listener();
}
