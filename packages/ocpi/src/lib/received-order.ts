// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Ordering of what a CPO partner sends us. Requests cross (retries, parallel
// workers at the partner, a pull beside a push), so an object whose
// `last_updated` is older than the stored one never replaces it. An object
// without a readable time is applied as it comes.

function timeOf(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/** A partner's clock may run this far ahead of ours. */
const MAX_CLOCK_AHEAD_MS = 5 * 60_000;

/**
 * True when `incoming` was changed before the stored `current`. A stored time
 * in our future is a wrong clock, not a newer object: it would keep every
 * update out until that time comes.
 */
export function isOlderThanStored(
  current: { last_updated?: unknown },
  incoming: { last_updated?: unknown },
): boolean {
  const currentTime = timeOf(current.last_updated);
  const incomingTime = timeOf(incoming.last_updated);
  if (currentTime == null || incomingTime == null) return false;
  if (currentTime > Date.now() + MAX_CLOCK_AHEAD_MS) return false;
  return incomingTime < currentTime;
}
