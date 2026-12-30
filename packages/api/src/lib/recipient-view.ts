// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyRequest } from 'fastify';
import { hasEmailShape } from '@evtivity/lib/email-address';
import { storedRecipientOf, webAddressHasSignIn } from '@evtivity/lib/recipient-address';
import { requestHasPermission } from '../middleware/rbac.js';
import { isAllSiteUser } from './site-access.js';

function isWebCallAddress(value: string): boolean {
  const url = URL.parse(value);
  return url != null && (url.protocol === 'http:' || url.protocol === 'https:');
}

/**
 * Why a recipient cannot be saved for the channel, or null: the one check of the OCPP event
 * settings and the station event alert rules. `field` is its name in the request. The host a
 * reader gets instead of a web address is refused too, so it never replaces the stored address.
 */
export function recipientRefusal(
  channel: string,
  recipient: string,
  field: string,
): { error: string; code: 'VALIDATION_ERROR' | 'WEB_ADDRESS_HAS_SIGN_IN' } | null {
  if (recipient === '') return null;
  if (channel === 'email' && !hasEmailShape(recipient)) {
    return {
      error: `${field} must be a valid email address for email channel`,
      code: 'VALIDATION_ERROR',
    };
  }
  if (channel === 'webhook' && !isWebCallAddress(recipient)) {
    return {
      error: `${field} must be a valid http(s) URL for webhook channel`,
      code: 'VALIDATION_ERROR',
    };
  }
  // No web call can be sent to such an address (`fetch` refuses it).
  return webAddressHasSignIn(recipient) ? WEB_ADDRESS_HAS_SIGN_IN : null;
}

/** The recipient fields in the history of each kind of setting, and the field of the channel. */
const HISTORY_RECIPIENTS: ReadonlyMap<string, readonly [recipient: string, channel: string]> =
  new Map([
    ['notification_template', ['recipient', 'channel']],
    ['event_alert_rule', ['notifyRecipient', 'notifyChannel']],
  ]);

/**
 * Shortens the web addresses in history rows as they are read, for every viewer: a release before
 * v0.1.57 stored them whole, also while an upgrade runs.
 */
export function shortenHistoryRecipients(
  rows: ReadonlyArray<{ entityType: string; before: unknown; after: unknown }>,
): void {
  for (const row of rows) {
    const fields = HISTORY_RECIPIENTS.get(row.entityType);
    if (fields == null) continue;
    const [recipient, channel] = fields;
    const shorten = (snapshot: unknown): unknown => {
      const stored = snapshot as Record<string, unknown> | null;
      const value = stored?.[recipient];
      if (typeof value !== 'string') return snapshot;
      const kind = stored?.[channel];
      return {
        ...stored,
        [recipient]: storedRecipientOf(typeof kind === 'string' ? kind : null, value),
      };
    };
    row.before = shorten(row.before);
    row.after = shorten(row.after);
  }
}

/** The refusal of a web address with a user name or password: no web call can be sent to it. */
export const WEB_ADDRESS_HAS_SIGN_IN = {
  error: 'The web address must not contain a user name or a password. Enter it without them',
  code: 'WEB_ADDRESS_HAS_SIGN_IN',
} as const;

/**
 * Whether the caller reads the full address of a web call in company-wide settings. It can hold a
 * secret, so only who may save it does: the write permission of the route that saves it, and
 * access to all sites. Everybody else gets `shownRecipientOf`.
 */
export async function readsFullRecipients(
  request: FastifyRequest,
  writePermission: string,
): Promise<boolean> {
  const user = request.user;
  return (
    'userId' in user &&
    (await requestHasPermission(request, writePermission)) &&
    (await isAllSiteUser(user.userId))
  );
}
