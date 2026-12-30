// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { ACCESS_LOG_SEARCH_ACTIONS_MAX } from '@evtivity/lib/access-log-search';
import { ACCOUNT_RESOURCE, accountAction } from '@/lib/account-actions';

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

/** The request behind an action the browser logged before it stored the change itself. */
const VERB_METHODS: Readonly<Record<string, string>> = { create: 'POST', delete: 'DELETE' };

/** The path in the metadata of a log entry, where the browser keeps it. */
function metadataPath(metadata: unknown): string | null {
  const path =
    typeof metadata === 'object' && metadata != null
      ? (metadata as Record<string, unknown>)['path']
      : null;
  return typeof path === 'string' ? path : null;
}

/** What a user did, from the access log action (`station.create`, `login`) and its request. */
export function accessLogActionName(
  t: TFunction,
  action: string,
  request?: { method?: string | null; path?: string | null; metadata?: unknown },
): string {
  const [resource = action, verb] = action.split('.');
  const own =
    resource === ACCOUNT_RESOURCE && verb != null
      ? verb
      : accountAction(
          request?.method ?? VERB_METHODS[verb ?? ''] ?? '',
          request?.path ?? metadataPath(request?.metadata) ?? '',
        );
  if (own != null) return named(t, `logs.account.${own}`, codeWords(own));
  if (verb == null) return named(t, `logs.verbs.${action}`, codeWords(action));
  const entity = named(t, `audit.entities.${resource}`, codeWords(resource));
  return t('logs.actionLabel', {
    resource: named(t, `logs.resources.${resource}`, entity),
    verb: named(t, `logs.verbs.${verb}`, codeWords(verb)),
  });
}

function keysOf(t: TFunction, key: string): string[] {
  const names: unknown = t(key as 'common.na', { returnObjects: true });
  return typeof names === 'object' && names != null ? Object.keys(names) : [];
}

/** Every action code of the access log that has a name. */
function accessLogActions(t: TFunction): string[] {
  const resources = [
    ...new Set([...keysOf(t, 'logs.resources'), ...keysOf(t, 'audit.entities')]),
  ].filter((resource) => resource !== ACCOUNT_RESOURCE);
  return [
    'login',
    'logout',
    ...keysOf(t, 'logs.account').map((key) => `${ACCOUNT_RESOURCE}.${key}`),
    ...resources.flatMap((resource) =>
      ['create', 'update', 'delete'].map((verb) => `${resource}.${verb}`),
    ),
  ];
}

/** The name of every action, so the access log sorts by the names it shows. */
export function accessLogActionTexts(t: TFunction): Record<string, string> {
  return Object.fromEntries(
    accessLogActions(t).map((code) => [code, accessLogActionName(t, code)]),
  );
}

/**
 * The action codes whose shown name holds the text, so a search in the language of the page finds
 * them (`searchActions` of `GET /v1/access-logs`).
 */
export function accessLogActionsNamed(t: TFunction, text: string): string[] {
  const wanted = text.trim().toLowerCase();
  if (wanted.length < 2) return [];
  return accessLogActions(t)
    .filter((code) => accessLogActionName(t, code).toLowerCase().includes(wanted))
    .slice(0, ACCESS_LOG_SEARCH_ACTIONS_MAX);
}

/** Why an RFID card was accepted or refused; a code may carry an id after a space (`concurrent_session ses_1`). */
export function authorizeReasonName(t: TFunction, reason: string): string {
  const [code = reason] = reason.split(' ');
  return named(t, `tokens.reasons.${code}`, codeWords(code));
}
