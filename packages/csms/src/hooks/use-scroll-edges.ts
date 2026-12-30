// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState, type RefObject } from 'react';

/** The sides a box can still scroll toward: the sign that part of its content is out of view. */
export interface ScrollEdges {
  left: boolean;
  right: boolean;
}

/** Follows the sideways scroll of a box, and the size of the box and of its content. */
export function useScrollEdges(ref: RefObject<HTMLElement | null>): ScrollEdges {
  const [left, setLeft] = useState(false);
  const [right, setRight] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (el == null) return undefined;
    const check = (): void => {
      setLeft(el.scrollLeft > 1);
      setRight(el.scrollLeft < el.scrollWidth - el.clientWidth - 1);
    };
    check();
    el.addEventListener('scroll', check, { passive: true });
    // Older browsers and test environments have no ResizeObserver: the scroll listener still works.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check);
    observer?.observe(el);
    if (el.firstElementChild != null) observer?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', check);
      observer?.disconnect();
    };
  }, [ref]);

  return { left, right };
}
