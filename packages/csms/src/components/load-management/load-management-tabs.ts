// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** The tabs of the site Load Management page, in order, as the `sub` URL parameter. */
export const LOAD_MANAGEMENT_TABS = ['infrastructure', 'live', 'energy', 'allocations'] as const;

export type LoadManagementTab = (typeof LOAD_MANAGEMENT_TABS)[number];

export const DEFAULT_LOAD_MANAGEMENT_TAB: LoadManagementTab = 'infrastructure';

/**
 * The tab to show: a known `sub` value, else the default. A link to a station
 * (`station`) or its Charging Limit Check (`check`) opens the tree it lives in.
 */
export function resolveLoadManagementTab(
  sub: string | null,
  search: URLSearchParams,
): LoadManagementTab {
  if (search.has('station') || search.has('check')) return DEFAULT_LOAD_MANAGEMENT_TAB;
  // The chart moved into the Allocation tab; an old link to it opens that tab.
  if (sub === 'chart') return 'allocations';
  return (LOAD_MANAGEMENT_TABS as readonly string[]).includes(sub ?? '')
    ? (sub as LoadManagementTab)
    : DEFAULT_LOAD_MANAGEMENT_TAB;
}
