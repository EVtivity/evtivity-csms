// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { type CircuitStationStatus, type LimitRecordsView } from './CircuitStationTable';

/** How often the page reloads the load management reply while it waits. */
export const LIMIT_SEND_POLL_MS = 2000;
/** How long it waits for the station to answer before it shows the still-on-its-way note. */
export const LIMIT_SEND_TIMEOUT_MS = 60_000;

export interface LimitSendWait {
  /** The records of the saved method: one station limit, or one default per EVSE. */
  kind: LimitRecordsView['kind'];
  /** `limitAppliedAt` before the save: the new limits go out after it. */
  previousAppliedAt: string | null;
}

const ANSWERED = new Set(['accepted', 'refused', 'lost']);

/**
 * The new limits are in place: sent after the save, held by the records of
 * the saved method, and every record answered (accepted, refused or lost).
 */
export function limitsSettled(station: CircuitStationStatus, wait: LimitSendWait): boolean {
  const applied = station.limitAppliedAt ?? null;
  if (applied == null) return false;
  if (wait.previousAppliedAt != null && Date.parse(applied) <= Date.parse(wait.previousAppliedAt)) {
    return false;
  }
  const records = station.limitRecords;
  if (records?.kind !== wait.kind || records.records.length === 0) return false;
  return records.records.every((r) => ANSWERED.has(r.status));
}

export type LimitSendState = 'idle' | 'waiting' | 'timed_out';

/**
 * Waits after a Save of the balancing and limit method until the station's
 * new limits are in place: reloads the load management reply every 2 s and
 * gives up after 60 s.
 */
export function useLimitSendWait(
  siteId: string,
  station: CircuitStationStatus,
): { state: LimitSendState; start: (kind: LimitSendWait['kind']) => void } {
  const queryClient = useQueryClient();
  const [wait, setWait] = useState<LimitSendWait | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const settled = wait != null && limitsSettled(station, wait);

  useEffect(() => {
    if (wait == null || settled || timedOut) return undefined;
    const poll = setInterval(() => {
      void queryClient.invalidateQueries({
        queryKey: ['sites', siteId, 'load-management'],
        exact: true,
      });
    }, LIMIT_SEND_POLL_MS);
    const timeout = setTimeout(() => {
      setTimedOut(true);
    }, LIMIT_SEND_TIMEOUT_MS);
    return () => {
      clearInterval(poll);
      clearTimeout(timeout);
    };
  }, [wait, settled, timedOut, queryClient, siteId]);

  useEffect(() => {
    if (settled) setWait(null);
  }, [settled]);

  const previousAppliedAt = station.limitAppliedAt ?? null;
  const start = useCallback(
    (kind: LimitSendWait['kind']) => {
      setTimedOut(false);
      setWait({ kind, previousAppliedAt });
    },
    [previousAppliedAt],
  );

  const state: LimitSendState =
    wait == null || settled ? 'idle' : timedOut ? 'timed_out' : 'waiting';
  return { state, start };
}
