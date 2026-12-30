// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useCallback } from 'react';
import { presetRange } from '@/lib/date-range';
import { useCompanyTimezone } from '@/hooks/use-company-timezone';

interface DateRangeState {
  /** The time zone the days are counted in; `DateRangeControl` takes it. */
  timezone: string;
  days: number;
  customFrom: string | null;
  customTo: string | null;
  dateQuery: string;
  /** Concrete range the current selection covers, custom or preset-derived. */
  effectiveFrom: string;
  effectiveTo: string;
  handlePreset: (days: number) => void;
  handleCustom: (from: string, to: string) => void;
}

/**
 * The days of a chart. `zone` is the time zone its API counts days in, the company's by
 * default (`resolveCalendarRange`): with the user's own, a day ahead of the API's today is
 * refused and the fields stand a day off from the chart.
 */
export function useDateRange(defaultDays = 7, zone?: string): DateRangeState {
  const companyTimezone = useCompanyTimezone();
  const timezone = zone ?? companyTimezone;
  const [days, setDays] = useState(defaultDays);
  const [customFrom, setCustomFrom] = useState<string | null>(null);
  const [customTo, setCustomTo] = useState<string | null>(null);

  const dateQuery =
    customFrom && customTo ? `from=${customFrom}&to=${customTo}` : `days=${String(days)}`;

  const derived = presetRange(days, timezone);
  const effectiveFrom = customFrom ?? derived.from;
  const effectiveTo = customTo ?? derived.to;

  const handlePreset = useCallback((d: number) => {
    setDays(d);
    setCustomFrom(null);
    setCustomTo(null);
  }, []);

  const handleCustom = useCallback((from: string, to: string) => {
    setCustomFrom(from);
    setCustomTo(to);
  }, []);

  return {
    timezone,
    days,
    customFrom,
    customTo,
    dateQuery,
    effectiveFrom,
    effectiveTo,
    handlePreset,
    handleCustom,
  };
}
