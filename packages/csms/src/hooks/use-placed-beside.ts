// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useLayoutEffect, useRef } from 'react';

/** Space between the field or button and its window. */
const GAP = 4;
/** Space the window keeps from the edges of the screen. */
const EDGE = 8;

interface Size {
  width: number;
  height: number;
}

/**
 * Where a small window opens: under what it belongs to, above it with too little room below and
 * more above, and always whole on the screen, also when its field is in the middle of a phone.
 * `align` is the side it shares with the anchor while that fits.
 */
export function placeBeside(
  anchor: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  { width, height }: Size,
  screen: Size,
  align: 'start' | 'end',
): { left: number; top: number } {
  const wanted = align === 'end' ? anchor.right - width : anchor.left;
  const left = Math.max(EDGE, Math.min(wanted, screen.width - width - EDGE));
  const below = screen.height - anchor.bottom - GAP - EDGE;
  const above = anchor.top - GAP - EDGE;
  const top = below < height && above > below ? anchor.top - GAP - height : anchor.bottom + GAP;
  // It leaves the screen together with its anchor.
  if (anchor.bottom < 0 || anchor.top > screen.height) return { left, top };
  return { left, top: Math.max(EDGE, Math.min(top, screen.height - height - EDGE)) };
}

/**
 * Keeps a small window (a calendar, a menu, a list of columns) beside its anchor while it is
 * mounted, also on scroll and resize. Give the returned ref to the window and the class `fixed`:
 * a dialog or card that scrolls does not cut it off, and it stays inside its component, so
 * outside-click checks and the focus of a dialog still count it in.
 */
export function usePlacedBeside<T extends HTMLElement>(
  open: boolean,
  anchorRef: React.RefObject<HTMLElement | null>,
  align: 'start' | 'end' = 'start',
): React.RefObject<T | null> {
  const windowRef = useRef<T>(null);
  const place = useRef(() => {});

  useLayoutEffect(() => {
    place.current = () => {
      const el = windowRef.current;
      const anchor = anchorRef.current?.getBoundingClientRect();
      if (el == null || anchor == null) return;
      const screen = { width: document.documentElement.clientWidth, height: window.innerHeight };
      const size = { width: el.offsetWidth, height: el.offsetHeight };
      const { left, top } = placeBeside(anchor, size, screen, align);
      el.style.left = `${String(left)}px`;
      el.style.top = `${String(top)}px`;
      // Inside an element with a transform the place counts from that element, not the screen.
      const drawn = el.getBoundingClientRect();
      el.style.left = `${String(2 * left - drawn.left)}px`;
      el.style.top = `${String(2 * top - drawn.top)}px`;
    };
    // Every render: the window may have changed its height (a month with six weeks).
    if (open) place.current();
  });

  useEffect(() => {
    if (!open) return;
    const update = (): void => {
      place.current();
    };
    // Capture: a scroll of any ancestor (a dialog, a card, the page) moves the anchor.
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [open]);

  return windowRef;
}
