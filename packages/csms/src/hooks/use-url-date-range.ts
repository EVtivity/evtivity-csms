// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { dayRangeApiParams, validDay } from '@/lib/date-range';
import { useUserTimezone } from '@/lib/timezone';

export interface UrlDateRange {
  from: string;
  to: string;
  setFrom: (day: string) => void;
  setTo: (day: string) => void;
  clear: () => void;
  /** `from` and `to` as ISO bounds for the API, only those that are set. */
  apiParams: Record<string, string>;
  /**
   * The same days for a session list (`fromDay`, `toDay`): its rows show their start in the time
   * zone of their site, so the API reads the days there.
   */
  dayParams: Record<string, string>;
}

/**
 * A From and To day filter kept in the URL (`from`, `to` as `yyyy-mm-dd`), so
 * it survives Back, a reload and a shared link, and stays when the page
 * switches tabs.
 */
export function useUrlDateRange(): UrlDateRange {
  const timezone = useUserTimezone();
  const [searchParams, setSearchParams] = useSearchParams();
  const from = validDay(searchParams.get('from'));
  const lastDay = validDay(searchParams.get('to'));
  // An address with the days in the wrong order loads the list without the last one.
  const to = lastDay !== '' && lastDay < from ? '' : lastDay;

  const write = useCallback(
    (changes: Record<string, string>) => {
      setSearchParams(
        () => {
          // From the URL as it is now, not `prev` (frontend/ui.md).
          const next = new URLSearchParams(window.location.search);
          for (const [key, value] of Object.entries(changes)) {
            if (value === '') next.delete(key);
            else next.set(key, value);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const setFrom = useCallback(
    (day: string) => {
      write({ from: validDay(day) });
    },
    [write],
  );
  const setTo = useCallback(
    (day: string) => {
      write({ to: validDay(day) });
    },
    [write],
  );
  const clear = useCallback(() => {
    write({ from: '', to: '' });
  }, [write]);

  const apiParams = useMemo(() => dayRangeApiParams(from, to, timezone), [from, to, timezone]);

  const dayParams = useMemo<Record<string, string>>(
    () =>
      from === '' && to === ''
        ? {}
        : {
            ...(from !== '' ? { fromDay: from } : {}),
            ...(to !== '' ? { toDay: to } : {}),
            timeZone: timezone,
          },
    [from, to, timezone],
  );

  return { from, to, setFrom, setTo, clear, apiParams, dayParams };
}
