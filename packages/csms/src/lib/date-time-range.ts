// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { fromZonedInput } from '@evtivity/lib/timezone';

/**
 * True when both ends of a `YYYY-MM-DDTHH:mm` window in the time zone are set
 * and the end is not after the start. An empty or unreadable end is not an order error: each
 * screen keeps its own required check.
 */
export function endNotAfterStart(from: string, to: string, timezone: string): boolean {
  if (from === '' || to === '') return false;
  const start = fromZonedInput(from, timezone).getTime();
  const end = fromZonedInput(to, timezone).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  return end <= start;
}

/** The end-after-start error of a date-time window, or undefined when the order is fine. */
export function dateTimeRangeError(
  from: string,
  to: string,
  timezone: string,
  t: TFunction,
): string | undefined {
  return endNotAfterStart(from, to, timezone) ? t('validation.endAfterStart') : undefined;
}
