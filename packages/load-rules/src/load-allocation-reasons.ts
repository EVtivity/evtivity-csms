// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

export const LOAD_ALLOCATION_REASONS = [
  'tariff_limit',
  'unit_budget',
  'station_share',
  'circuit_limit',
  'panel_limit',
  'transformer_limit',
  'ac_min_pause',
  'min_power_stop',
  'depot_plan',
  'station_max',
  'connector_max',
  'reserved',
  'idle',
  'measured_draw',
] as const;

export type LoadAllocationReason = (typeof LOAD_ALLOCATION_REASONS)[number];

const REASONS: ReadonlySet<string> = new Set(LOAD_ALLOCATION_REASONS);

export function isLoadAllocationReason(value: string): value is LoadAllocationReason {
  return REASONS.has(value);
}

/**
 * Why a limit the allocation log lists was not sent: `awaiting_reading`, a
 * raise held beside a lowered limit that no meter reading proves yet.
 */
export const LOAD_ALLOCATION_NOT_SENT_CAUSES = ['awaiting_reading'] as const;

export type LoadAllocationNotSentCause = (typeof LOAD_ALLOCATION_NOT_SENT_CAUSES)[number];

/** A stored not-sent cause; an unknown one (a newer release's) reads as none. */
export function notSentCauseOf(cause: string | null): LoadAllocationNotSentCause | null {
  return LOAD_ALLOCATION_NOT_SENT_CAUSES.find((c) => c === cause) ?? null;
}
