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
/** Room for a few options: enough for a longer list to stay on its side and scroll. */
const ENOUGH = 160;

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
 * The buttons of the dialog a field is in, when they lie under it: the list ends above them, or it
 * would take the click meant for Cancel.
 */
function buttonsBelow(field: HTMLElement, anchor: DOMRect): number | null {
  const footer = field.closest('[role="dialog"]')?.querySelector('[data-dialog-footer]');
  if (footer == null || footer.contains(field)) return null;
  const { top } = footer.getBoundingClientRect();
  return top >= anchor.bottom ? top : null;
}

/**
 * Where the list of a field opens: under the field, or above it when the room
 * below is shorter than the list and the room above is larger. The height is
 * capped by the room on the chosen side, so the list never runs off screen.
 * In a dialog the room below ends at its buttons (`buttons`), where a few
 * options are room enough; with too little on both sides the buttons do not
 * count. A list that is open above stays there while typing makes it shorter.
 */
function placeBeside(
  anchor: DOMRect,
  listHeight: number,
  viewportHeight: number,
  buttons: number | null,
  isAbove: boolean,
): Placement {
  const above = anchor.top - GAP - EDGE;
  const wanted = Math.min(listHeight, MAX_HEIGHT);
  const few = Math.min(wanted, ENOUGH);
  const toEdge = viewportHeight - anchor.bottom - GAP - EDGE;
  const toButtons = buttons == null ? toEdge : buttons - anchor.bottom - GAP - EDGE;
  const clear = toButtons >= few || above >= few;
  const below = clear ? toButtons : toEdge;
  const needed = clear && buttons != null ? few : wanted;
  const flip = isAbove ? above >= few || above > below : below < needed && above > below;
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
 * opens above the field when there is no room below, and never over the
 * buttons of the dialog the field is in. Inside a dialog it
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
      const box = anchor.getBoundingClientRect();
      const buttons = buttonsBelow(anchor, box);
      setPlacement((prev) => {
        const isAbove = prev?.bottom != null;
        const next = placeBeside(box, list.scrollHeight, window.innerHeight, buttons, isAbove);
        return samePlacement(prev, next) ? prev : next;
      });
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
        // A press in the list (an option, its scrollbar) keeps the focus in the field, which
        // closes the list when it loses it.
        onMouseDown={(e) => {
          e.preventDefault();
        }}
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
