// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import {
  continuousLoad,
  countryContinuousLoadPercent,
  isContinuousLoadPercentAllowed,
  type ContinuousLoad,
} from '@evtivity/load-rules/load-allocation';
import { api } from '@/lib/api';
import { formatPercentUpTo } from '@/lib/formatting';

/**
 * The Continuous Load (%) default of a site's country, read from the site
 * (the same query as the site page, so they share it). The NEC default while
 * the site is loading, as for an unknown country.
 */
export function useSiteContinuousLoadDefault(siteId: string): number {
  const { data } = useQuery({
    queryKey: ['sites', siteId],
    queryFn: () => api.get<{ country?: string | null }>(`/v1/sites/${siteId}`),
  });
  return countryContinuousLoadPercent(data?.country ?? null);
}

/**
 * The form text of a stored Continuous Load (%): the percent set on the item
 * (`continuousLoadPercent`, or a `continuousLoad` the reply marks set), empty
 * for the country default.
 */
export function continuousLoadInput(
  item: { continuousLoadPercent?: number | null; continuousLoad?: ContinuousLoad | null } | null,
): string {
  const set =
    item?.continuousLoadPercent ??
    (item?.continuousLoad?.source === 'set' ? item.continuousLoad.percent : null);
  return set == null ? '' : String(set);
}

/** The value a form sends: null for empty (the country default), else the number typed. */
export function continuousLoadValue(input: string): number | null {
  return input.trim() === '' ? null : Number(input);
}

/** The validation error of a Continuous Load (%) field, or null when it is valid. */
export function continuousLoadError(input: string, t: TFunction): string | null {
  const value = continuousLoadValue(input);
  return value == null || isContinuousLoadPercentAllowed(value)
    ? null
    : t('loadManagement.continuousLoadInvalid');
}

/** The Continuous Load (%) a form preview uses: the field, else the country default. */
export function continuousLoadOfInput(input: string, defaultPercent: number): ContinuousLoad {
  const value = continuousLoadValue(input);
  if (value != null && isContinuousLoadPercentAllowed(value)) {
    return { percent: value, source: 'set' };
  }
  return { percent: defaultPercent, source: 'country' };
}

/** A Continuous Load (%) the reply left out counts as an unknown country (the NEC default). */
export function continuousLoadOrDefault(cl: ContinuousLoad | null | undefined): ContinuousLoad {
  return cl ?? continuousLoad(null, null);
}

/** Where a Continuous Load (%) comes from: "set on this item" or "default for the site's country". */
export function continuousLoadSourceText(t: TFunction, cl: ContinuousLoad): string {
  return cl.source === 'set'
    ? t('loadManagement.continuousLoadSourceSet')
    : t('loadManagement.continuousLoadSourceCountry');
}

/** "80% (default for the site's country)", the percent and where it comes from. */
export function continuousLoadTerm(t: TFunction, cl: ContinuousLoad): string {
  return `${formatPercentUpTo(cl.percent, 2)} (${continuousLoadSourceText(t, cl)})`;
}
