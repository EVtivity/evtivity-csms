// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** When a maintenance window that ran really ended, else its planned end. */
export function maintenanceWindowEnd(event: {
  plannedEndAt: string;
  startedAt: string | null;
  endedAt: string | null;
}): string {
  // A window cancelled before its start has an end time too, but never ran.
  return event.startedAt != null && event.endedAt != null ? event.endedAt : event.plannedEndAt;
}
