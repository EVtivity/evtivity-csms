// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Rows per page of every paged list in the CSMS and the driver portal, one
 * company setting per device class (Settings > System > List Page Size).
 * The device class follows the viewport width at the Tailwind breakpoints
 * both apps use: below `md` (768 px) mobile, from `md` to below `xl`
 * (1280 px) tablet, from `xl` desktop.
 */

export const LIST_PAGE_SIZE_DEVICES = ['desktop', 'tablet', 'mobile'] as const;

export type ListPageSizeDevice = (typeof LIST_PAGE_SIZE_DEVICES)[number];

export type ListPageSizes = Record<ListPageSizeDevice, number>;

/** The setting key of each device class. */
export const LIST_PAGE_SIZE_SETTING_KEYS: Readonly<Record<ListPageSizeDevice, string>> = {
  desktop: 'system.listPageSize.desktop',
  tablet: 'system.listPageSize.tablet',
  mobile: 'system.listPageSize.mobile',
};

export const LIST_PAGE_SIZE_MIN = 5;
/** Every list route accepts `limit` up to 100 (`paginationQuery`). */
export const LIST_PAGE_SIZE_MAX = 100;
export const LIST_PAGE_SIZE_DEFAULT = 10;

/** The smallest viewport width of a tablet, the Tailwind `md` breakpoint. */
export const LIST_PAGE_SIZE_TABLET_MIN_WIDTH = 768;
/** The smallest viewport width of a desktop, the Tailwind `xl` breakpoint. */
export const LIST_PAGE_SIZE_DESKTOP_MIN_WIDTH = 1280;

export const LIST_PAGE_SIZE_DEFAULTS: Readonly<ListPageSizes> = {
  desktop: LIST_PAGE_SIZE_DEFAULT,
  tablet: LIST_PAGE_SIZE_DEFAULT,
  mobile: LIST_PAGE_SIZE_DEFAULT,
};

/** True for a whole number from 5 to 100, the values each setting takes. */
export function isListPageSize(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= LIST_PAGE_SIZE_MIN &&
    value <= LIST_PAGE_SIZE_MAX
  );
}

/** True for one of the three setting keys. */
export function isListPageSizeSettingKey(key: string): boolean {
  return LIST_PAGE_SIZE_DEVICES.some((device) => LIST_PAGE_SIZE_SETTING_KEYS[device] === key);
}

/**
 * The three sizes from an object keyed by device class (the `listPageSize`
 * of `GET /v1/portal/features`). A missing or invalid value reads as 10, so
 * an older API or a broken value never breaks a list.
 */
export function resolveListPageSizes(raw: unknown): ListPageSizes {
  const source =
    raw != null && typeof raw === 'object' ? (raw as Partial<Record<string, unknown>>) : {};
  const sizes = { ...LIST_PAGE_SIZE_DEFAULTS };
  for (const device of LIST_PAGE_SIZE_DEVICES) {
    const value = source[device];
    if (isListPageSize(value)) sizes[device] = value;
  }
  return sizes;
}

/** The device class of a viewport width in CSS pixels. */
export function listPageSizeDevice(width: number): ListPageSizeDevice {
  if (width >= LIST_PAGE_SIZE_DESKTOP_MIN_WIDTH) return 'desktop';
  if (width >= LIST_PAGE_SIZE_TABLET_MIN_WIDTH) return 'tablet';
  return 'mobile';
}

/**
 * The page that keeps the first row of the current page on screen after the
 * page size changes (a window resized across a breakpoint, a new setting).
 */
export function pageKeepingFirstRow(page: number, fromSize: number, toSize: number): number {
  if (fromSize === toSize || page <= 1) return Math.max(1, page);
  return Math.floor(((page - 1) * fromSize) / toSize) + 1;
}
