// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { parsePushReason, type PushReason } from '@evtivity/lib/push-reasons';
import { parseRemovedLimit, type RemovedLimit } from '@evtivity/lib/removed-limit';
import { stateText } from '@/lib/state-text';

/** A bare answer of a station, alone or behind the name of a variable: `Interval: Rejected`. */
const ANSWER = /^(?<name>.+: )?(?<state>[A-Z][A-Za-z]+|[a-z]+(?:_[a-z]+)+)$/;

/**
 * An OCPP error a station answered to a command, as the OCPP server stores it:
 * `CALLERROR InternalError: words of the station`, maybe behind the name of a variable.
 */
const CALL_ERROR = /^(?<before>.*?)CALLERROR (?<code>\w+)(?:: ?(?<words>.*))?$/s;

// What the OCPP error codes mean for a command; every other code is a failure at the station.
const CODE_TEXTS = {
  NotImplemented: 'commands.result.notSupported',
  NotSupported: 'commands.result.notSupported',
  SecurityError: 'commands.result.securityReason',
  FormatViolation: 'commands.result.unreadable',
  FormationViolation: 'commands.result.unreadable',
  OccurenceConstraintViolation: 'commands.result.unreadable',
  OccurrenceConstraintViolation: 'commands.result.unreadable',
  PropertyConstraintViolation: 'commands.result.unreadable',
  ProtocolError: 'commands.result.unreadable',
  TypeConstraintViolation: 'commands.result.unreadable',
} as const;

/**
 * The OCPP error a station answered to a command: a plain sentence, and its own words behind it as
 * the reason, null when it gave none. Null for every other text.
 */
export function callErrorText(
  t: TFunction,
  error: string,
): { text: string; reason: string | null } | null {
  const { before = '', code, words = '' } = CALL_ERROR.exec(error)?.groups ?? {};
  if (code == null) return null;
  const key = Object.hasOwn(CODE_TEXTS, code)
    ? CODE_TEXTS[code as keyof typeof CODE_TEXTS]
    : 'commands.result.failed';
  const reason = words.trim();
  return {
    text: `${before}${t(key)}`,
    reason: reason === '' ? null : t('commands.result.reason', { reason }),
  };
}

/** A push that failed after the station gave up its earlier limit: which one, and what that means. */
function removedLimitText(t: TFunction, removed: RemovedLimit): string {
  const { certain, profilePurpose, stackLevel, evseId } = removed;
  return t(certain ? 'commands.removedLimit.removed' : 'commands.removedLimit.maybeRemoved', {
    purpose: t(`smartCharging.purposes.${profilePurpose}`, { defaultValue: profilePurpose }),
    stackLevel,
    place:
      evseId === 0
        ? t('commands.removedLimit.station')
        : t('commands.removedLimit.evse', { id: evseId }),
  });
}

/**
 * Why a push or a command failed at a station, for people. The API stores it in English, several
 * reasons joined by `; `: a missing answer and an offline station in the user's language, an
 * OCPP error as a sentence with the reason of the station, a bare answer as its state, what the
 * CSMS itself found as a sentence, everything else (the words of the station itself) as it came.
 */
export function stationErrorText(t: TFunction, error: string): string {
  // Before the split: earlier versions stored whole sentences with a semicolon.
  const reason = parsePushReason(error);
  if (reason != null) return pushReasonText(t, reason);
  return error
    .split('; ')
    .map((part) => {
      const own = parsePushReason(part);
      if (own != null) return pushReasonText(t, own);
      const removed = parseRemovedLimit(part);
      if (removed != null) return removedLimitText(t, removed);
      const refused = callErrorText(t, part);
      if (refused != null) {
        return refused.reason == null ? refused.text : `${refused.text} ${refused.reason}`;
      }
      const answer = ANSWER.exec(part)?.groups;
      if (answer?.['state'] != null) {
        return `${answer['name'] ?? ''}${stateText(t, answer['state'])}`;
      }
      return part
        .replace(/No response (?:within \d+s|from station)/, () => t('commands.result.noAnswer'))
        .replace(/Station offline, command queued/, () => t('commands.result.queued'))
        .replace(/Station (?:is )?offline(?:, command not queued)?/, () =>
          t('errors.STATION_OFFLINE'),
        );
    })
    .join('; ');
}

const pushReasonText = (t: TFunction, reason: PushReason): string =>
  reason === 'profile_id_reserved'
    ? t('errors.CHARGING_PROFILE_ID_RESERVED')
    : t(`commands.pushReasons.${reason}`);

/** Whether a stored status is a state for a badge, not an error text. */
export function isStateCode(status: string): boolean {
  return /^[A-Za-z]+(?:_[a-z]+)*$/.test(status);
}
