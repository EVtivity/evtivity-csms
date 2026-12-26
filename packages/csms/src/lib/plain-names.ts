// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';

// Plain names for the codes the system stores: notification events, stop and
// trigger reasons, access log actions. Show one with `PlainName`, which keeps
// the code small beside it. A code without a name (a manufacturer's own) reads
// as its words.

/** `EVDisconnected` as `EV Disconnected`, `smart_charging` as `Smart charging`. */
export function codeWords(code: string): string {
  const words = code
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function named(t: TFunction, key: string, fallback: string): string {
  return t(key as 'common.na', { defaultValue: fallback });
}

/** The name of a notification event (`payment.CaptureFailed`): its key holds a dot. */
export function eventName(t: TFunction, eventType: string): string {
  const names: unknown = t('notifications.eventNames', { returnObjects: true });
  const name =
    typeof names === 'object' && names != null
      ? (names as Record<string, unknown>)[eventType]
      : undefined;
  return typeof name === 'string' ? name : codeWords(eventType.split('.').pop() ?? eventType);
}

/** Why a session ended (`stopped_reason`: OCPP reasons and the CSMS's own). */
export function stopReasonName(t: TFunction, reason: string): string {
  return named(t, `sessions.stopReasons.${reason}`, codeWords(reason));
}

/** Why a station sent a TransactionEvent. */
export function triggerReasonName(t: TFunction, reason: string): string {
  return named(t, `transactions.triggers.${reason}`, codeWords(reason));
}

/** Changes of the own account, which the action (`user.create`) does not tell apart. */
const ACCOUNT_ACTIONS: readonly [method: string, path: RegExp, key: string][] = [
  ['POST', /\/users\/me\/webauthn\/registration$/, 'passkeyAdded'],
  ['DELETE', /\/users\/me\/webauthn\/[^/]+$/, 'passkeyRemoved'],
  ['POST', /\/users\/me\/change-password$/, 'passwordChanged'],
  ['POST', /\/users\/me\/mfa\/confirm$/, 'twoFactorOn'],
  ['DELETE', /\/users\/me\/mfa$/, 'twoFactorOff'],
  ['POST', /\/users\/[^/]+\/unlock$/, 'signInUnlocked'],
  ['POST', /\/(users|drivers)\/[^/]+\/mfa\/reset$/, 'twoFactorReset'],
];

/** What a user did, from the access log action (`station.create`, `login`) and its request. */
export function accessLogActionName(
  t: TFunction,
  action: string,
  request?: { method?: string | null; path?: string | null },
): string {
  const path = (request?.path ?? '').split('?')[0] ?? '';
  const own = ACCOUNT_ACTIONS.find(([method, at]) => method === request?.method && at.test(path));
  if (own != null) return named(t, `logs.account.${own[2]}`, codeWords(action));
  const [resource = action, verb] = action.split('.');
  if (verb == null) return named(t, `logs.verbs.${action}`, codeWords(action));
  const entity = named(t, `audit.entities.${resource}`, codeWords(resource));
  return t('logs.actionLabel', {
    resource: named(t, `logs.resources.${resource}`, entity),
    verb: named(t, `logs.verbs.${verb}`, codeWords(verb)),
  });
}

/** Why an RFID card was accepted or refused; a code may carry an id after a space (`concurrent_session ses_1`). */
export function authorizeReasonName(t: TFunction, reason: string): string {
  const [code = reason] = reason.split(' ');
  return named(t, `tokens.reasons.${code}`, codeWords(code));
}
