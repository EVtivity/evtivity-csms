// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * `error_info` of a station whose push stopped before it answered: the process that ran the push
 * ended, or a newer push replaced it. The dashboard shows a sentence for it.
 */
export const PUSH_INTERRUPTED = 'push_interrupted';

/** The station answered a command without a status. */
export const PUSH_NO_STATUS = 'no_status_in_answer';
/** A clear found nothing to remove: the station is as the operator wants it. */
export const PUSH_NO_MATCHING_PROFILE = 'no_matching_profile';
/** A profile purpose the CSMS must not clear (2.1 K10.FR.06). */
export const PUSH_PURPOSE_NOT_CLEARABLE = 'purpose_not_clearable';
/** Free vend was switched again before this push was sent. */
export const PUSH_REPLACED = 'replaced_by_newer_switch';
/** The station moved to another site before the push reached it. */
export const PUSH_STATION_MOVED = 'station_moved_site';
/** The profile ID is one the station or the Charging Limit Check keeps for itself. */
export const PUSH_PROFILE_ID_RESERVED = 'profile_id_reserved';
/** A profile or clear load management refuses, when no narrower code fits. */
const PUSH_LOAD_MANAGED = 'load_managed';

/** Every reason the CSMS itself stores for a station of a push. */
export type PushReason =
  | typeof PUSH_INTERRUPTED
  | typeof PUSH_NO_STATUS
  | typeof PUSH_NO_MATCHING_PROFILE
  | typeof PUSH_PURPOSE_NOT_CLEARABLE
  | typeof PUSH_REPLACED
  | typeof PUSH_STATION_MOVED
  | typeof PUSH_PROFILE_ID_RESERVED
  | typeof PUSH_LOAD_MANAGED
  | 'load_managed_station_max'
  | 'load_managed_tx_default'
  | 'load_managed_clear'
  | 'charging_plan'
  | 'controller_zone'
  | 'internal_error';

const REASONS: ReadonlySet<string> = new Set<PushReason>([
  PUSH_INTERRUPTED,
  PUSH_NO_STATUS,
  PUSH_NO_MATCHING_PROFILE,
  PUSH_PURPOSE_NOT_CLEARABLE,
  PUSH_REPLACED,
  PUSH_STATION_MOVED,
  PUSH_PROFILE_ID_RESERVED,
  PUSH_LOAD_MANAGED,
  'load_managed_station_max',
  'load_managed_tx_default',
  'load_managed_clear',
  'charging_plan',
  'controller_zone',
  'internal_error',
]);

/**
 * The refusals of the load management rule (`loadManagementProfileConflict` in the API, which
 * answers the command routes with these words) as a reason. The first match counts.
 */
const CONFLICTS: ReadonlyArray<readonly [RegExp, PushReason]> = [
  [/^A local controller shares the power of this station/, 'controller_zone'],
  [/follows the depot charging plan/, 'charging_plan'],
  [/^The clear could remove |a manual clear would remove that limit$/, 'load_managed_clear'],
  [/^Charging profile \d* ?would override the load management limit/, 'load_managed_station_max'],
  [/a TxDefaultProfile may only use stack level 0/, 'load_managed_tx_default'],
  [
    /^Load management limits |load management default limit|which load management limits/,
    'load_managed',
  ],
];

/** The words earlier versions stored. */
const EARLIER_WORDS: ReadonlyArray<readonly [RegExp, PushReason]> = [
  [/^(?:Push interrupted|Interrupted)$/, PUSH_INTERRUPTED],
  [/^Internal error$/, 'internal_error'],
  [/^No status in response$/, PUSH_NO_STATUS],
  [/^\w+ profiles cannot be cleared by the CSMS$/, PUSH_PURPOSE_NOT_CLEARABLE],
  [/^Replaced by a newer switch$/, PUSH_REPLACED],
  [/^The station moved to another site before the push reached it$/, PUSH_STATION_MOVED],
  [
    /^Charging profile id \d+ (?:must be above the station's|is reserved for the test profiles)/,
    PUSH_PROFILE_ID_RESERVED,
  ],
];

const firstMatch = (
  table: ReadonlyArray<readonly [RegExp, PushReason]>,
  text: string,
): PushReason | null => table.find(([words]) => words.test(text))?.[1] ?? null;

/** The reason a push stores when load management refuses its profile or clear with `message`. */
export function profileConflictReason(message: string): PushReason {
  return firstMatch(CONFLICTS, message) ?? PUSH_LOAD_MANAGED;
}

/** A stored `error_info` as a reason: the code, or the words of an earlier version. Else null. */
export function parsePushReason(errorInfo: string): PushReason | null {
  if (REASONS.has(errorInfo)) return errorInfo as PushReason;
  return firstMatch(EARLIER_WORDS, errorInfo) ?? firstMatch(CONFLICTS, errorInfo);
}
