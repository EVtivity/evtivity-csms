// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** The place of a charging profile at a station: a push clears it before it sets the new one. */
export interface ProfileSlot {
  profilePurpose: string;
  stackLevel: number;
  /** 0 is the whole station. */
  evseId: number;
}

/**
 * A push whose new profile did not arrive after the station had removed the old one: the station
 * charges without the limit of the template. `certain` is false when the station did not answer
 * one of the two commands, so it may have removed the old profile, or taken the new one.
 */
export interface RemovedLimit extends ProfileSlot {
  certain: boolean;
}

const REMOVED_LIMIT = /^limit_(removed|maybe_removed) (\w+) (\d+) (\d+)$/;

/** The removed limit as one part of a stored `error_info`, whose parts are joined by `; `. */
export function removedLimitPart(removed: RemovedLimit): string {
  const code = removed.certain ? 'limit_removed' : 'limit_maybe_removed';
  return `${code} ${removed.profilePurpose} ${String(removed.stackLevel)} ${String(removed.evseId)}`;
}

/** Reads `removedLimitPart`; null for any other text. */
export function parseRemovedLimit(part: string): RemovedLimit | null {
  const [, code, profilePurpose, stackLevel, evseId] = REMOVED_LIMIT.exec(part) ?? [];
  if (profilePurpose == null) return null;
  return {
    certain: code === 'removed',
    profilePurpose,
    stackLevel: Number(stackLevel),
    evseId: Number(evseId),
  };
}
