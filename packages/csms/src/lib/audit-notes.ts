// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { parseMajorInputToCents } from '@evtivity/lib/currency';
import type { TFunction } from 'i18next';
import { formatCents, formatDecimal } from '@/lib/formatting';

/** `2.34 USD` as stored now, or `234` and `234 USD` (cents) as stored by earlier versions. */
const MONEY = String.raw`(?<amount>\d+(?:\.\d{2})?)(?: (?<currency>[A-Z]{3}))?`;

/** The money notes the CSMS writes, each with the text that shows it. */
const MONEY_NOTES = [
  [`^${MONEY} from payment (?<ref>\\S+?)(?<other>, another payer confirmed)?$`, 'fromPayment'],
  [`^${MONEY} to invoice (?<ref>.+?)(?<other>, another payer confirmed)?$`, 'toInvoice'],
  [`^${MONEY} refunded, reference (?<ref>.+)$`, 'refundedWithReference'],
  [`^${MONEY} refunded, reason: (?<ref>.+)$`, 'refundedWithReason'],
  [`^${MONEY} refunded$`, 'refunded'],
  [`^Prepaid debit of ${MONEY} for session (?<ref>\\S+)$`, 'prepaidDebit'],
  [`^Prepaid refund of ${MONEY} for session (?<ref>\\S+)$`, 'prepaidRefund'],
  [`^Prepaid money added: ${MONEY}$`, 'prepaidAdded'],
  [`^no-show fee ${MONEY}, payment record (?<ref>\\d+)$`, 'noShowFee'],
  [`^cancellation fee ${MONEY}, payment record (?<ref>\\d+)$`, 'cancellationFee'],
].map(([pattern, key]) => [new RegExp(pattern as string), key as MoneyNoteKey] as const);

/** The notes of the station actions an operator takes, each with the text that shows it. */
const STATION_NOTES = [
  ['^load management configuration created$', 'loadManagementCreated'],
  ['^load management configuration updated$', 'loadManagementUpdated'],
  ['^Station approved$', 'stationApproved'],
  ['^Station rejected$', 'stationRejected'],
  ['^Station blocked$', 'stationBlocked'],
  ['^Station unblocked$', 'stationUnblocked'],
  ['^Station credentials rotated$', 'credentialsRotated'],
  ['^Security profile set to (?<ref>\\d) \\(station offline\\)$', 'securityProfileOffline'],
  ['^Member (?<ref>.+) added$', 'memberAdded'],
  ['^Member (?<ref>.+) removed$', 'memberRemoved'],
  ['^Joined local controller (?<ref>\\S+) \\(.*\\)$', 'joinedController'],
  ['^Left local controller (?<ref>\\S+) \\(.*\\)$', 'leftController'],
].map(([pattern, key]) => [new RegExp(pattern as string), key as StationNoteKey] as const);

type StationNoteKey =
  | 'loadManagementCreated'
  | 'loadManagementUpdated'
  | 'stationApproved'
  | 'stationRejected'
  | 'stationBlocked'
  | 'stationUnblocked'
  | 'credentialsRotated'
  | 'securityProfileOffline'
  | 'memberAdded'
  | 'memberRemoved'
  | 'joinedController'
  | 'leftController';

type MoneyNoteKey =
  | 'fromPayment'
  | 'toInvoice'
  | 'refunded'
  | 'refundedWithReference'
  | 'refundedWithReason'
  | 'prepaidDebit'
  | 'prepaidRefund'
  | 'prepaidAdded'
  | 'noShowFee'
  | 'cancellationFee';

function money(amount: string, currency: string | undefined): string {
  const cents = amount.includes('.') ? (parseMajorInputToCents(amount) ?? 0) : Number(amount);
  return currency != null ? formatCents(cents, currency) : formatDecimal((cents / 100).toFixed(2));
}

/** The note of an audit entry in the user's language and with readable amounts, else as stored. */
export function auditNote(t: TFunction, note: string): string {
  for (const [pattern, key] of MONEY_NOTES) {
    const groups = pattern.exec(note)?.groups;
    if (groups == null) continue;
    const text = t(`audit.moneyNotes.${key}`, {
      amount: money(groups['amount'] ?? '', groups['currency']),
      ref: groups['ref'] ?? '',
    });
    return groups['other'] != null ? `${text} ${t('audit.moneyNotes.otherPayer')}` : text;
  }
  for (const [pattern, key] of STATION_NOTES) {
    const match = pattern.exec(note);
    if (match != null) return t(`audit.stationNotes.${key}`, { ref: match.groups?.['ref'] ?? '' });
  }
  return note;
}
