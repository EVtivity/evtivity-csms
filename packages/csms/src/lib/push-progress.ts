// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** The counted results of a push, one for each station that still exists. */
export interface PushCounts {
  acceptedCount: number;
  rejectedCount: number;
  failedCount: number;
  pendingCount: number;
}

/**
 * How far a push is, in percent. The results of a deleted station are deleted with it, so the
 * stations that are left count, not those of the start. Null when none is left: no bar.
 */
export function pushProgress(push: PushCounts): number | null {
  const processed = push.acceptedCount + push.rejectedCount + push.failedCount;
  const total = processed + push.pendingCount;
  return total === 0 ? null : (processed / total) * 100;
}
