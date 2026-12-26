// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where the bars and panels of the site layout designer sit in the phone layout.

/**
 * The phone layout: phones in portrait and landscape and tablets
 * up to 1023 px wide. From 1024 px wide and 521 px high the desktop frame shows.
 */
export const COMPACT_QUERY = '(max-width: 1023px), (max-height: 520px)';
// The phone layout's bars keep the safe areas clear (zero without `viewport-fit=cover`).
// Whole class names, so Tailwind finds them.
/** The top bar row. */
export const COMPACT_TOP =
  'top-[max(0.75rem,env(safe-area-inset-top))] left-[max(0.5rem,env(safe-area-inset-left))] right-[max(0.5rem,env(safe-area-inset-right))]';
/** Under the top bar (at most 54 px high) at the right: the view cube, which reaches past its box when turned. */
export const COMPACT_UNDER_TOP =
  'top-[calc(max(0.75rem,env(safe-area-inset-top))+4.75rem)] right-[max(0.75rem,env(safe-area-inset-right))]';
/** Under the top bar at the left: the mark that changes are not saved. */
export const COMPACT_NOT_SAVED =
  'top-[calc(max(0.75rem,env(safe-area-inset-top))+4rem)] left-[max(0.5rem,env(safe-area-inset-left))]';
/** The Browser drawer: from under the top bar to the bottom edge, at the left. */
export const COMPACT_DRAWER =
  'top-[calc(max(0.75rem,env(safe-area-inset-top))+4rem)] bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] max-w-[calc(100%-1.5rem)]';
/** The navigation bar at the bottom. */
export const COMPACT_BOTTOM =
  'bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] right-[max(0.75rem,env(safe-area-inset-right))]';
/** The notes, over the navigation bar (at most 54 px high) at the left. */
export const COMPACT_ABOVE_NAV =
  'bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+4rem)] left-[max(0.75rem,env(safe-area-inset-left))] right-[max(0.75rem,env(safe-area-inset-right))]';
