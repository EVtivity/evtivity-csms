// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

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
