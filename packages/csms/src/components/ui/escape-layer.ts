// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';

// Open layers (dialogs, the AI panel) in the order they opened. Escape goes to
// the topmost one only, so a confirm dialog inside a panel closes before the
// panel does.
const openLayers: symbol[] = [];

/**
 * Registers a dismissable layer while mounted: Escape anywhere on the page
 * calls `onEscape` when this layer is the topmost one, and is consumed
 * (`preventDefault`) so the layer below does not act on it too. Returns a
 * function that tells whether the layer is the topmost one, for checks such
 * as a click outside.
 */
export function useEscapeLayer(onEscape: () => void): () => boolean {
  const latest = React.useRef(onEscape);
  // Before the browser paints: an effect after it left a moment in which the page showed the new
  // state (Stop of a running answer) and Escape still acted on the old one.
  React.useLayoutEffect(() => {
    latest.current = onEscape;
  });
  const token = React.useRef<symbol | null>(null);

  // Before the paint too, or an Escape right after the layer shows is lost.
  React.useLayoutEffect(() => {
    const own = Symbol('layer');
    token.current = own;
    openLayers.push(own);
    function handleKeyDown(e: KeyboardEvent): void {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (openLayers[openLayers.length - 1] !== own) return;
      e.preventDefault();
      latest.current();
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      const index = openLayers.indexOf(own);
      if (index !== -1) openLayers.splice(index, 1);
      token.current = null;
    };
  }, []);

  return React.useCallback(
    () => token.current !== null && openLayers[openLayers.length - 1] === token.current,
    [],
  );
}
