// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The toolbar opens out from the small View menu into the full Edit menu and
// folds back. Its buttons stand at their final
// place from the first frame; only the edge of the bar moves.

import { useLayoutEffect, useRef, type RefObject } from 'react';

const MORPH: KeyframeAnimationOptions = { duration: 180, easing: 'ease-out' };
/** Room for the bar's shadow outside its box, in px. */
const SHADOW_PX = 16;

function reducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/** Animates `ref` when `open` changes; `anchor` is the side of the bar that stays where it is. */
export function useToolbarMorph(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  anchor: 'left' | 'right',
): void {
  const last = useRef<{ open: boolean; w: number; h: number } | null>(null);
  // After every render: the size before a change is the one the last render left.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el == null) return;
    const from = last.current;
    const to = { open, w: el.offsetWidth, h: el.offsetHeight };
    last.current = to;
    if (from == null || from.open === open || reducedMotion()) return;
    // fail-open: without the Web Animations API the bar changes at once
    if (typeof el.animate !== 'function') return;
    const dw = Math.max(0, open ? to.w - from.w : from.w - to.w);
    const dh = Math.max(0, open ? to.h - from.h : from.h - to.h);
    if (open) {
      const sides = anchor === 'left' ? `${String(dw)}px` : '0px';
      const start = anchor === 'left' ? '0px' : `${String(dw)}px`;
      const free = `-${String(SHADOW_PX)}px`;
      el.animate(
        [
          { clipPath: `inset(0px ${sides} ${String(dh)}px ${start} round 8px)` },
          { clipPath: `inset(${free} ${free} ${free} ${free} round 8px)` },
        ],
        MORPH,
      );
      return;
    }
    // The small menu starts as wide as the full one and gives the room back, its buttons in place.
    const style = getComputedStyle(el);
    const side = anchor === 'left' ? 'paddingRight' : 'paddingLeft';
    const pad = Number.parseFloat(style[side]) || 0;
    const bottom = Number.parseFloat(style.paddingBottom) || 0;
    el.animate(
      [
        {
          width: `${String(from.w)}px`,
          maxWidth: 'none',
          [side]: `${String(pad + dw)}px`,
          paddingBottom: `${String(bottom + dh)}px`,
        },
        {
          width: `${String(to.w)}px`,
          maxWidth: 'none',
          [side]: `${String(pad)}px`,
          paddingBottom: `${String(bottom)}px`,
        },
      ],
      MORPH,
    );
  });
}
