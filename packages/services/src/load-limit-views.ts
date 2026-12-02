// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { limitCleared, type LimitRecord } from '@evtivity/lib/load-limit-state';
import type { ChargingRateUnit } from './load-management-model.js';
import { LOAD_MANAGEMENT_STACK_LEVEL } from './load-management-profiles.js';
import { onEvseDefaults } from './load-limit-evse-records.js';
import { type AppliedAllocation } from './load-limit-records.js';

// The views of a station's limit records for the API replies.

/** What a view shows of one limit record. */
export type LimitRecordStatus = 'accepted' | 'awaiting' | 'refused' | 'lost' | 'unknown';

export interface StationLimitRecordView {
  kind: 'evse_defaults' | 'station_limit';
  /** The records of the station's method: the station limit (EVSE 0), else one per connector default. */
  records: Array<{ evseNumber: number; status: LimitRecordStatus }>;
  /** Retired records of the earlier method still to clear: the station limit (EVSE 0) or EVSE defaults. */
  retired: Array<{ evseNumber: number }>;
}

/** A record's status for the views. */
export function limitRecordStatus(record: LimitRecord | undefined): LimitRecordStatus {
  switch (record?.state) {
    case 'accepted':
      return 'accepted';
    case 'awaiting':
      return 'awaiting';
    case 'refused':
      return 'refused';
    case 'lost':
      return 'lost';
    default:
      return 'unknown';
  }
}

/** The view of a station's limit records, for the switch-over of a Charging Limit Check. */
export function stationLimitRecordView(entry: AppliedAllocation): StationLimitRecordView {
  if (onEvseDefaults(entry)) {
    return {
      kind: 'evse_defaults',
      records: (entry.evseDefaults ?? []).map((d) => ({
        evseNumber: d.evseNumber,
        status: limitRecordStatus(d.limit),
      })),
      // The station limit of the earlier method, until its clear is accepted.
      retired:
        entry.limit.state !== 'unknown' && !limitCleared(entry.limit) ? [{ evseNumber: 0 }] : [],
    };
  }
  return {
    kind: 'station_limit',
    records: [{ evseNumber: 0, status: limitRecordStatus(entry.limit) }],
    retired: (entry.retiredDefaults ?? []).map((d) => ({ evseNumber: d.evseNumber })),
  };
}

/** The value of one EVSE default of a station on EVSE defaults, for the views. */
export interface EvseDefaultView {
  evseNumber: number;
  unitId: string | null;
  kind: 'ac' | 'dc';
  limitA: number | null;
  limitKw: number;
  rateUnit: ChargingRateUnit;
  /** The stack level the default goes out at (0: Relative, 1: Absolute). */
  stackLevel: 0 | 1;
  /** What held the default when it was sent; null for a record without one. */
  reason: string | null;
}

/** The EVSE defaults of a station on EVSE defaults; empty on a station limit. */
export function evseDefaultViews(entry: AppliedAllocation | undefined): EvseDefaultView[] {
  if (entry == null || !onEvseDefaults(entry)) return [];
  return (entry.evseDefaults ?? []).map((d) => ({
    evseNumber: d.evseNumber,
    unitId: d.unitId,
    kind: d.kind,
    limitA: d.limitA,
    limitKw: d.limitKw,
    rateUnit: d.rateUnit,
    stackLevel: d.stackLevel ?? LOAD_MANAGEMENT_STACK_LEVEL,
    reason: d.reason ?? null,
  }));
}
