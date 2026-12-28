// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Where a departure came from. `vehicle` comes with a later phase;
 * `depot_system` is a charging request of a bus depot system (VDV 463).
 */
export const DEPARTURE_SOURCES = [
  'manual',
  'schedule',
  'import',
  'vehicle',
  'depot_system',
] as const;
export type DepartureSource = (typeof DEPARTURE_SOURCES)[number];

/** Why a departure was cancelled without a person (null: a person cancelled it). */
export const DEPARTURE_CANCEL_REASONS = [
  'removed_by_depot_system',
  'terminated_by_depot_system',
  'superseded_by_depot_system',
] as const;
export type DepartureCancelReason = (typeof DEPARTURE_CANCEL_REASONS)[number];
