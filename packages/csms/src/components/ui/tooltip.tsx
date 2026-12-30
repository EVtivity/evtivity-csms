// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { createPortal } from 'react-dom';
import { floatingHost, type FloatingHost } from '@/lib/floating-host';
import { cn } from '@/lib/utils';

export interface TooltipProps {
  content: React.ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  children: React.ReactNode;
  className?: string;
  /** Layout classes for the trigger wrapper (margin, position), never colors or size. */
  triggerClassName?: string | undefined;
}

/** A finger presses these to use them; the text on anything else is what a tap asks for. */
const CONTROLS =
  'a[href], button:enabled, input:enabled, select:enabled, textarea:enabled, summary, [role="button"], [role="switch"], [role="tab"]';

function pressesControl(target: EventTarget, trigger: HTMLElement): boolean {
  const control = target instanceof Element ? target.closest(CONTROLS) : null;
  return (
    control !== null &&
    trigger.contains(control) &&
    control.getAttribute('aria-disabled') !== 'true'
  );
}

/**
 * Opens while a mouse is on the trigger or the keyboard is in it. A finger opens it with a tap,
 * until the next touch elsewhere, except on a control: the tap uses the control, and its name
 * would stay behind over the page.
 */
function Tooltip({
  content,
  side = 'top',
  children,
  className,
  triggerClassName,
}: TooltipProps): React.JSX.Element {
  // Where it is drawn, from the moment it opens; null while closed.
  const [host, setHost] = React.useState<FloatingHost | null>(null);
  const open = host != null;
  const [coords, setCoords] = React.useState({ top: 0, left: 0 });
  const triggerRef = React.useRef<HTMLSpanElement>(null);
  const tooltipRef = React.useRef<HTMLDivElement>(null);
  // A tap sends mouse events of its own afterwards; they are no mouse.
  const byFinger = React.useRef(false);

  function show(): void {
    if (triggerRef.current != null) setHost(floatingHost(triggerRef.current));
  }

  // A finger never leaves the trigger as a mouse does, and not every tap elsewhere takes the focus.
  React.useEffect(() => {
    if (!open) return;
    function closeElsewhere(event: PointerEvent): void {
      if (event.target instanceof Node && triggerRef.current?.contains(event.target) === true) {
        return;
      }
      setHost(null);
    }
    document.addEventListener('pointerdown', closeElsewhere, true);
    return () => {
      document.removeEventListener('pointerdown', closeElsewhere, true);
    };
  }, [open]);

  React.useEffect(() => {
    if (!open || triggerRef.current == null) return;

    const rect = triggerRef.current.getBoundingClientRect();
    const tooltipEl = tooltipRef.current;
    const tw = tooltipEl?.offsetWidth ?? 0;
    const th = tooltipEl?.offsetHeight ?? 0;
    const gap = 8;
    // The space above and below the trigger decides which side a long text opens on.
    const fitsAbove = rect.top - th - gap >= gap;
    const fitsBelow = rect.bottom + gap + th <= window.innerHeight - gap;

    let top = 0;
    let left = 0;

    switch (side) {
      case 'bottom':
        top = fitsBelow || !fitsAbove ? rect.bottom + gap : rect.top - th - gap;
        left = rect.left + rect.width / 2 - tw / 2;
        break;
      case 'left':
        top = rect.top + rect.height / 2 - th / 2;
        left = rect.left - tw - gap;
        break;
      case 'right':
        top = rect.top + rect.height / 2 - th / 2;
        left = rect.right + gap;
        break;
      default:
        top = fitsAbove || !fitsBelow ? rect.top - th - gap : rect.bottom + gap;
        left = rect.left + rect.width / 2 - tw / 2;
        break;
    }

    // Never past an edge of the window: its first lines or words would be lost.
    setCoords({
      top: Math.max(gap, Math.min(top, window.innerHeight - th - gap)),
      left: Math.max(gap, Math.min(left, window.innerWidth - tw - gap)),
    });
  }, [open, side]);

  return (
    <>
      <span
        ref={triggerRef}
        className={cn('inline-flex', triggerClassName)}
        onPointerEnter={(event) => {
          byFinger.current = event.pointerType === 'touch';
        }}
        onPointerUp={(event) => {
          if (event.pointerType === 'touch' && !pressesControl(event.target, event.currentTarget)) {
            show();
          }
        }}
        onMouseEnter={() => {
          if (!byFinger.current) show();
        }}
        onMouseLeave={() => {
          if (!byFinger.current) setHost(null);
        }}
        onFocus={(event) => {
          // Neither a tap nor a dialog that gives the focus back after one is the keyboard.
          if (!byFinger.current || event.target.matches(':focus-visible')) show();
        }}
        onBlur={() => {
          setHost(null);
        }}
      >
        {children}
      </span>
      {host != null &&
        createPortal(
          <div
            ref={tooltipRef}
            role="tooltip"
            className={cn(
              'fixed max-w-xs rounded-md bg-foreground px-3 py-1.5 text-xs text-background animate-fade-in dark:border dark:border-border dark:bg-popover dark:text-popover-foreground dark:shadow-md',
              className,
            )}
            style={{ zIndex: host.layer, top: coords.top, left: coords.left }}
          >
            {content}
          </div>,
          host.container,
        )}
    </>
  );
}

export { Tooltip };
