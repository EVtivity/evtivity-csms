// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { stateTexts, textsAt, type ValueTexts } from '@/lib/sort-texts';
import { notificationStatusBadgeClass } from '@/lib/status-variants';
import { formatDateTime } from '@/lib/timezone';

export interface NotificationRecord {
  id: number;
  channel: string;
  recipient: string;
  subject: string | null;
  body: string;
  status: string;
  eventType: string | null;
  sentAt: string | null;
  createdAt: string;
  metadata?: { failureReason?: string } | null;
}

export const statusBadgeClass = notificationStatusBadgeClass;

/**
 * The sort keys of `GET /v1/notifications` (`notificationListSort` in the API). The SMS and
 * push tabs show no subject, so they offer the other keys only.
 */
export const NOTIFICATION_SORT_KEYS = [
  'timestamp',
  'recipient',
  'subject',
  'eventType',
  'status',
] as const;
export const NOTIFICATION_SORT_KEYS_NO_SUBJECT = [
  'timestamp',
  'recipient',
  'eventType',
  'status',
] as const;

/** The texts of the event and status columns, so the lists sort by them. */
export function notificationSortTexts(t: TFunction): { eventType: ValueTexts; status: ValueTexts } {
  return {
    eventType: textsAt(t, 'notifications.eventNames'),
    status: stateTexts(t, ['pending', 'sent', 'failed']),
  };
}

export function formatTimestamp(
  sentAt: string | null,
  createdAt: string,
  timezone: string,
): string {
  return formatDateTime(sentAt ?? createdAt, timezone);
}

/** Render the recipient column. Empty strings come from dispatch attempts
 * where no address was on file (the failureReason carries that signal). */
export function formatRecipient(recipient: string): string {
  return recipient === '' ? '-' : recipient;
}

/** The reasons of the dispatchers, each with its text (`notifications.failureReasons`). */
const FAILURE_REASONS = [
  'recipient_missing',
  'smtp_not_configured',
  'twilio_not_configured',
  'credentials_decrypt_failed',
  'smtp_send_failed',
  'twilio_send_failed',
  'webhook_send_failed',
  'webhook_blocked_private_url',
  'webhook_http_error',
  'webhook_network_error',
  'webhook_timeout',
] as const;

/** Why a message failed, in words. A reason without a text shows as it is stored. */
export function formatFailureReason(
  t: TFunction,
  reason: string | undefined | null,
): string | null {
  if (reason == null || reason === '') return null;
  const known = FAILURE_REASONS.find((code) => code === reason);
  return known == null ? reason : t(`notifications.failureReasons.${known}`);
}
