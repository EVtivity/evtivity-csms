// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one rule for the designer's keys: while the editor is open they work
// wherever the focus is, also after a button that went away or was disabled
// (Save, a list entry), except where the keys are typed or belong to
// something else: a text field, an open dialog, Escape while a menu is open,
// Delete and Escape in the history bar, and the arrow keys of a widget that moves by them.

import { useEffect, useRef } from 'react';

/** Where every key belongs to the thing that has the focus. */
const OWN_KEYS =
  'input, select, textarea, [contenteditable="true"], [role="dialog"], [role="alertdialog"]';
/** The history bar takes its highlighted steps out with these. */
const HISTORY_KEYS: ReadonlySet<string> = new Set(['Delete', 'Backspace', 'Escape']);
/** Widgets that move their choice with the arrow keys. */
const OWN_ARROWS =
  '[role="tab"], [role="menuitem"], [role="option"], [role="radio"], [role="slider"]';

export function keyIsForDesigner(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.isComposing) return false;
  // A dialog over the page keeps the keys, also when its focused button went away.
  if (document.querySelector('[aria-modal="true"]') != null) return false;
  // An open menu closes first (`useMenuDismiss`); the next Escape is the editor's.
  if (e.key === 'Escape' && document.querySelector('[data-designer-menu]') != null) return false;
  const target = e.target instanceof Element ? e.target : null;
  if (target == null) return true;
  if (target.closest(OWN_KEYS) != null) return false;
  if (HISTORY_KEYS.has(e.key) && target.closest('[data-designer-timeline]') != null) return false;
  return !(e.key.startsWith('Arrow') && target.closest(OWN_ARROWS) != null);
}

/** Calls `onKey` for each key while `on`; it answers true for a key it took. */
export function useDesignerKeys(on: boolean, onKey: (e: KeyboardEvent) => boolean): void {
  const latest = useRef(onKey);
  useEffect(() => {
    latest.current = onKey;
  });
  useEffect(() => {
    if (!on) return undefined;
    // Before the camera keys of the stage, which take the arrows and R.
    const listen = (e: KeyboardEvent) => {
      if (!keyIsForDesigner(e) || !latest.current(e)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', listen, true);
    return () => {
      window.removeEventListener('keydown', listen, true);
    };
  }, [on]);
}
