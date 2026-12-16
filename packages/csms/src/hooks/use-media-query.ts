// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import {
  LIST_PAGE_SIZE_DESKTOP_MIN_WIDTH,
  LIST_PAGE_SIZE_TABLET_MIN_WIDTH,
} from '@evtivity/lib/list-page-size';

function mediaMatches(query: string): boolean {
  return typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false;
}

/**
 * Whether the media query matches, kept current as the window changes. False
 * where the browser has no `matchMedia` (a test DOM without a stub).
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => mediaMatches(query));
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const update = (): void => {
      setMatches(list.matches);
    };
    update();
    list.addEventListener('change', update);
    return () => {
      list.removeEventListener('change', update);
    };
  }, [query]);
  return matches;
}

/** The Tailwind `md` breakpoint (768 px): tablet and up. */
export const MD_MEDIA_QUERY = `(min-width: ${String(LIST_PAGE_SIZE_TABLET_MIN_WIDTH)}px)`;

/** The Tailwind `lg` breakpoint (1024 px). */
export const LG_MEDIA_QUERY = '(min-width: 1024px)';

/** The Tailwind `xl` breakpoint (1280 px): desktop. */
export const XL_MEDIA_QUERY = `(min-width: ${String(LIST_PAGE_SIZE_DESKTOP_MIN_WIDTH)}px)`;
