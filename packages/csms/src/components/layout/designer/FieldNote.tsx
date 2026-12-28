// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The note of a field typed on the canvas or in a bar (its range, its limit,
// why a value is refused): under the field, or on another side of it where the
// bars at the bottom, the end of the window or the bar of the selection leave
// no room under it.

import { useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { noteSide } from './stage-place';
import { freeBoxRound } from './use-free-area';

const SIDE_CLASS = {
  under: 'top-full left-1/2 mt-1 -translate-x-1/2',
  over: 'bottom-full left-1/2 mb-1 -translate-x-1/2',
  right: 'top-1/2 left-full ml-1 -translate-y-1/2',
  left: 'top-1/2 right-full mr-1 -translate-y-1/2',
} as const;

/** Put it beside the field in the positioned element that holds the field alone. */
export function FieldNote({ children }: { children: React.ReactNode }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState<keyof typeof SIDE_CLASS>('under');
  // Every render: its text changes, and the field moves with the camera.
  useLayoutEffect(() => {
    const el = ref.current;
    const field = el?.offsetParent?.getBoundingClientRect();
    const free = el == null ? null : freeBoxRound(el);
    if (el == null || field == null || free == null) return;
    const bar = el.closest('[data-designer-stage]')?.querySelector('[data-selection-bar]');
    setSide(
      noteSide({
        field,
        size: { width: el.offsetWidth, height: el.offsetHeight },
        free,
        avoid: bar?.getBoundingClientRect() ?? null,
      }),
    );
  });
  return (
    <div
      ref={ref}
      role="status"
      className={cn(
        'pointer-events-none absolute z-10 w-48 rounded-md border bg-card px-2 py-1 text-center shadow-md',
        SIDE_CLASS[side],
      )}
    >
      {children}
    </div>
  );
}
