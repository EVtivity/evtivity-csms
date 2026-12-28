// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { createPortal } from 'react-dom';
import { floatingHost, type FloatingHost } from '@/lib/floating-host';
import { cn } from '@/lib/utils';

/** Space between the field and the list. */
const GAP = 4;
/** Space the list keeps from the viewport edge. */
const EDGE = 8;
/** The tallest the list grows (15rem, the `max-h-60` of the shared lists). */
const MAX_HEIGHT = 240;

interface Placement {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

function samePlacement(a: Placement | null, b: Placement): boolean {
  return (
    a != null &&
    a.left === b.left &&
    a.width === b.width &&
    a.maxHeight === b.maxHeight &&
    a.top === b.top &&
    a.bottom === b.bottom
  );
}

/**
 * Where the list of a field opens: under the field, or above it when the room
 * below is shorter than the list and the room above is larger. The height is
 * capped by the room on the chosen side, so the list never runs off screen.
 */
function placeBeside(anchor: DOMRect, listHeight: number, viewportHeight: number): Placement {
  const below = viewportHeight - anchor.bottom - GAP - EDGE;
  const above = anchor.top - GAP - EDGE;
  const wanted = Math.min(listHeight, MAX_HEIGHT);
  const flip = below < wanted && above > below;
  const maxHeight = Math.max(0, Math.min(MAX_HEIGHT, flip ? above : below));
  return flip
    ? {
        left: anchor.left,
        width: anchor.width,
        maxHeight,
        bottom: viewportHeight - anchor.top + GAP,
      }
    : { left: anchor.left, width: anchor.width, maxHeight, top: anchor.bottom + GAP };
}

export interface PopoverListboxProps extends React.HTMLAttributes<HTMLUListElement> {
  /** The field the list belongs to: the list opens under it, as wide as it. */
  anchorRef: React.RefObject<HTMLElement | null>;
}

/**
 * The floating list of options under a field, used by `Combobox` (the same
 * file as the CSMS copy): one surface (popover color, border, radius, shadow) in a
 * portal, fixed to the field and moved with it on scroll and resize, so a
 * dialog body or a card that scrolls or hides overflow never clips it. It
 * opens above the field when there is no room below. Inside a dialog it
 * renders into the dialog element (still outside its scrolling body), so the
 * options stay inside the modal for screen readers, focus and outside-click
 * checks; elsewhere it renders into `document.body`. Render `role="option"`
 * children with `popoverOptionClass`.
 */
export const PopoverListbox = React.forwardRef<HTMLUListElement, PopoverListboxProps>(
  ({ anchorRef, className, style, children, ...props }, ref) => {
    const listRef = React.useRef<HTMLUListElement | null>(null);
    const [placement, setPlacement] = React.useState<Placement | null>(null);
    const [host, setHost] = React.useState<FloatingHost | null>(null);

    const setRefs = React.useCallback(
      (el: HTMLUListElement | null) => {
        listRef.current = el;
        if (typeof ref === 'function') ref(el);
        else if (ref != null) ref.current = el;
      },
      [ref],
    );

    const update = React.useCallback(() => {
      const anchor = anchorRef.current;
      const list = listRef.current;
      if (anchor == null || list == null) return;
      const next = placeBeside(
        anchor.getBoundingClientRect(),
        list.scrollHeight,
        window.innerHeight,
      );
      setPlacement((prev) => (samePlacement(prev, next) ? prev : next));
    }, [anchorRef]);

    React.useLayoutEffect(() => {
      const anchor = anchorRef.current;
      if (anchor != null) setHost(floatingHost(anchor, anchor.closest('[role="dialog"]')));
    }, [anchorRef]);

    // Every render: the options (and so the list height) may have changed.
    React.useLayoutEffect(() => {
      update();
    });

    React.useEffect(() => {
      // Capture: a scroll of any ancestor (a dialog body, a card, the page) moves the field.
      window.addEventListener('scroll', update, true);
      window.addEventListener('resize', update);
      return () => {
        window.removeEventListener('scroll', update, true);
        window.removeEventListener('resize', update);
      };
    }, [update]);

    if (host == null) return null;
    return createPortal(
      <ul
        ref={setRefs}
        role="listbox"
        className={cn(
          'fixed overflow-auto rounded-md border border-border bg-popover p-1 text-left text-sm font-normal text-popover-foreground shadow-lg',
          className,
        )}
        style={{
          zIndex: host.layer,
          ...(placement == null
            ? { visibility: 'hidden', top: 0, left: 0 }
            : {
                left: placement.left,
                width: placement.width,
                maxHeight: placement.maxHeight,
                top: placement.top,
                bottom: placement.bottom,
              }),
          ...style,
        }}
        {...props}
      >
        {children}
      </ul>,
      host.container,
    );
  },
);
PopoverListbox.displayName = 'PopoverListbox';

/** Classes of one option of a `PopoverListbox`, highlighted while active. */
export function popoverOptionClass(highlighted: boolean): string {
  return cn(
    'cursor-pointer rounded-sm px-2 py-1.5 text-sm',
    highlighted && 'bg-accent text-accent-foreground',
  );
}
