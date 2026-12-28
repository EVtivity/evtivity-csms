// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { setStationLoadLimitMethod } from '@evtivity/database';
import type { LoadLimitMethod } from '@evtivity/lib';

export type StationLimitMethodChange =
  | { kind: 'not_found' }
  | { kind: 'active_session' }
  | { kind: 'evse_defaults_only' }
  | { kind: 'ok'; before: string | null; stationOcppId: string; changed: boolean };

/**
 * Changes how load management holds a station to its allocation. The method writer decides
 * under the site and station row locks: a change is refused while the station charges, and the
 * Whole-Station Limit (also no pick) on a station with unit box budgets balanced per EVSE. The
 * method, the station's load management entry and the record of the pick on its newest Charging
 * Limit Check change in one transaction, and the old method's profiles stay counted until the
 * cycle clears them.
 */
export async function changeStationLoadLimitMethod(
  sql: postgres.Sql,
  input: {
    siteId: string;
    stationId: string;
    method: LoadLimitMethod | null;
    userId?: string | null;
  },
): Promise<StationLimitMethodChange> {
  const result = await setStationLoadLimitMethod(sql, input);
  if (result == null) return { kind: 'not_found' };
  if (result.needsStationMode === true) return { kind: 'evse_defaults_only' };
  if (result.activeSession === true) return { kind: 'active_session' };
  const changed = result.before !== input.method;
  return { kind: 'ok', before: result.before, stationOcppId: result.stationOcppId, changed };
}
