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

  function show(): void {
    if (triggerRef.current != null) setHost(floatingHost(triggerRef.current));
  }

  React.useEffect(() => {
    if (!open || triggerRef.current == null) return;

    const rect = triggerRef.current.getBoundingClientRect();
    const tooltipEl = tooltipRef.current;
    const tw = tooltipEl?.offsetWidth ?? 0;
    const th = tooltipEl?.offsetHeight ?? 0;
    const gap = 8;

    let top = 0;
    let left = 0;

    switch (side) {
      case 'bottom':
        top = rect.bottom + gap;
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
        top = rect.top - th - gap;
        left = rect.left + rect.width / 2 - tw / 2;
        break;
    }

    setCoords({ top, left });
  }, [open, side]);

  return (
    <>
      <span
        ref={triggerRef}
        className={cn('inline-flex', triggerClassName)}
        onMouseEnter={show}
        onMouseLeave={() => {
          setHost(null);
        }}
        onFocus={show}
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
              'fixed max-w-xs rounded-md bg-foreground px-3 py-1.5 text-xs text-background animate-fade-in',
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
