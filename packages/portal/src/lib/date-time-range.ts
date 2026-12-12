// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

/** A Date as a datetime-local value (`YYYY-MM-DDTHH:mm`) in the browser time zone. */
export function formatDateTimeLocal(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The value one hour after a `YYYY-MM-DDTHH:mm` start, or '' when the start is not readable. */
export function oneHourAfter(from: string): string {
  const start = new Date(from).getTime();
  if (from === '' || !Number.isFinite(start)) return '';
  return formatDateTimeLocal(new Date(start + 60 * 60 * 1000));
}

/**
 * True when both ends of a `YYYY-MM-DDTHH:mm` window are set and the end is
 * not after the start. An empty or unreadable end is not an order error: each
 * screen keeps its own required check.
 */
export function endNotAfterStart(from: string, to: string): boolean {
  if (from === '' || to === '') return false;
  const start = new Date(from).getTime();
  const end = new Date(to).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  return end <= start;
}

/** The end-after-start error of a date-time window, or undefined when the order is fine. */
export function dateTimeRangeError(from: string, to: string, t: TFunction): string | undefined {
  return endNotAfterStart(from, to) ? t('validation.endAfterStart') : undefined;
}
