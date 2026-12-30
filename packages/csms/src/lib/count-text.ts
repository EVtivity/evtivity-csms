// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { formatNumber } from '@/lib/formatting';

/**
 * A count with its noun ("1 site", "1,200 stations"). A text with two counts takes them as two
 * of these: i18next picks one plural form per text, so one of the two nouns would be wrong.
 */
export function countText(
  t: TFunction,
  noun: 'stations' | 'sites' | 'evses' | 'connectors',
  count: number,
): string {
  return t(`dashboard.counts.${noun}`, { count, formatted: formatNumber(count, 0) });
}

/** The note under Total Stations: the stations no count holds. Undefined when there are none. */
export function notAcceptedText(
  t: TFunction,
  pending: number,
  blocked: number,
): string | undefined {
  if (pending + blocked === 0) return undefined;
  return t('dashboard.stationsNotAccepted', {
    pending: formatNumber(pending, 0),
    blocked: formatNumber(blocked, 0),
  });
}
