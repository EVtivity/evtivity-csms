// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { statusLabelKey } from '@evtivity/lib/charger-status';
import { stateText } from '@/lib/state-text';

// The text of each value a list column shows, so `useListSort` sorts the column by its texts.

/** The text of each value, by value. */
export type ValueTexts = Record<string, string>;

/** The text of each of these values, written by the function that writes the cell. */
export function textsOf(values: readonly string[], text: (value: string) => string): ValueTexts {
  return Object.fromEntries(values.map((value) => [value, text(value)]));
}

/** The texts of a group of the locale file whose keys are the stored values (`invoices.status`). */
export function textsAt(t: TFunction, group: string): ValueTexts {
  const texts: unknown = t(group as 'common.na', { returnObjects: true });
  if (typeof texts !== 'object' || texts == null) return {};
  return Object.fromEntries(
    Object.entries(texts).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

/** The texts of stored states a list shows with `stateText`. */
export function stateTexts(t: TFunction, states: readonly string[]): ValueTexts {
  return textsOf(states, (state) => stateText(t, state));
}

/** The two texts of a yes or no column. */
export function booleanTexts(whenTrue: string, whenFalse: string): ValueTexts {
  return { true: whenTrue, false: whenFalse };
}

export function activeTexts(t: TFunction): { status: ValueTexts } {
  return { status: booleanTexts(t('common.active'), t('common.inactive')) };
}

export function onlineTexts(t: TFunction): ValueTexts {
  return booleanTexts(t('status.online'), t('status.offline'));
}

/** The statuses `stationStatusSql` knows. */
const STATION_STATUSES = [
  'available',
  'charging',
  'ev_connected',
  'reserved',
  'faulted',
  'unavailable',
  'unknown',
] as const;

/** The status and connection of a station list (`StationStatusBadge`, `StationOnlineBadge`). */
export function stationSortTexts(t: TFunction): { status: ValueTexts; online: ValueTexts } {
  return {
    status: textsOf(STATION_STATUSES, (status) =>
      t(`status.${status}` as 'status.available', { defaultValue: status }),
    ),
    online: onlineTexts(t),
  };
}

/** The status of a session list (`operatorSessionLabel`), a paused session by who paused it. */
export function sessionSortTexts(t: TFunction): { status: ValueTexts } {
  return {
    status: {
      ...textsOf(['active', 'completed', 'invalid', 'faulted', 'failed'], (status) =>
        t(`status.${status}` as 'status.active', { defaultValue: status }),
      ),
      suspended_evse: t(statusLabelKey('suspended_evse')),
      idle: t('status.idle'),
    },
  };
}
