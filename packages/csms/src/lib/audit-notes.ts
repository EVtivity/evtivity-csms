// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { parseMajorInputToCents } from '@evtivity/lib/currency';
import type { TFunction } from 'i18next';
import {
  auditChoiceLabel,
  auditFieldChanges,
  auditFieldLabel,
  controllerFunctionNames,
} from '@/lib/audit-diff';
import { formatCents, formatDecimal } from '@/lib/formatting';
import { commandResultLines, type CommandResponse } from '@/lib/ocpp-command-result';
import { stationErrorText } from '@/lib/station-error-text';
import { providerName } from '@/components/sim/sim-connectivity';
import { detachReasonKey } from '@/components/sims/sim-detail';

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
  // The name is quoted; earlier versions wrote the id, which tells a person nothing.
  [
    '^Config template (?:"(?<ref>.*)"|\\S+) pushed \\((?<accepted>\\d+) of (?<total>\\d+) accepted\\)$',
    'configTemplatePushed',
  ],
  ['^Charging profile template (?:"(?<ref>.*)"|\\S+) pushed$', 'profileTemplatePushed'],
  ['^Pushed to (?<count>\\d+) station\\(s\\)$', 'pushedToStations'],
  ['^Cleared from (?<count>\\d+) station\\(s\\)$', 'clearedFromStations'],
  ['^Duplicated from "(?<ref>.*)"$', 'duplicatedFrom'],
  ['^Duplicated from \\S+$', 'duplicatedFromTemplate'],
  ['^Left local controller (?<ref>\\S+) \\(.*\\)$', 'leftController'],
  ['^Controller URL of local controller (?<ref>\\S+) sent again \\(.*\\)$', 'controllerUrlResent'],
  ['^LCCertificate request \\S+ signed by the operator$', 'certificateUploaded'],
  ['^LCCertificate request \\S+ signed by the operator CA$', 'certificateSigned'],
  ['^LCCertificate replacement requested: accepted$', 'certificateRequested'],
  ['^LCCertificate replacement requested: rejected$', 'certificateRequestRefused'],
  ['^LCCertificate replacement requested: unreachable$', 'certificateRequestUnanswered'],
  [
    '^Local Controller CA installed on members: (?<accepted>\\d+) accepted, (?<rejected>\\d+) rejected, (?<unreachable>\\d+) unreachable$',
    'caInstalled',
  ],
  ['^Local controller functions set to (?<ref>[^:]+): .*$', 'functionsSet'],
  ['^Local controller station certificate organization cleared: .*$', 'organizationCleared'],
  ['^Local controller station certificate organization set to (?<ref>.+): .*$', 'organizationSet'],
  ['^Held messages retry requested: .*$', 'heldMessagesRetry'],
  ['^Setup code created, valid until \\S+$', 'setupCodeCreated'],
  ['^Setup code revoked$', 'setupCodeRevoked'],
  ['^Setup code used from (?<ref>\\S+): .*$', 'setupCodeUsed'],
  ['^Controller update to (?<ref>\\S+) requested(?:, .*)?: .*$', 'controllerUpdate'],
  ['^Local Controller flag cleared: .*$', 'controllerFlagCleared'],
].map(([pattern, key]) => [new RegExp(pattern as string), key as StationNoteKey] as const);

/** The notes of the site changes an operator makes, each with the text that shows it. */
const SITE_NOTES = [
  ['^site type changed$', 'siteTypeChanged'],
  ['^charger placement changed$', 'placementChanged'],
  ['^carbon-region updated$', 'carbonRegionUpdated'],
  ['^electricity rate created: (?<ref>.+)$', 'rateCreated'],
  ['^electricity rate updated: (?<ref>.+)$', 'rateUpdated'],
  ['^electricity rate deleted: (?<ref>.+)$', 'rateDeleted'],
  ['^stored electricity costs replaced$', 'costsReplaced'],
  ['^electricity cost recalculated$', 'costRecalculated'],
  ['^free-vend enabled$', 'freeVendEnabled'],
  ['^free-vend disabled$', 'freeVendDisabled'],
  ['^CSV import$', 'csvImport'],
  ['^site simulation started$', 'simulationStarted'],
  ['^site simulation stopped$', 'simulationStopped'],
  ['^AI insights suppressed$', 'aiInsightsSuppressed'],
  ['^AI insights resumed$', 'aiInsightsResumed'],
].map(([pattern, key]) => [new RegExp(pattern as string), key as SiteNoteKey] as const);

/** The notes of a reservation or a session that the CSMS writes by itself. */
const CHARGING_NOTES: Readonly<Record<string, ChargingNoteKey>> = {
  'station offline': 'stationOffline',
  'station faulted': 'stationFaulted',
  'station-reported expiry': 'stationExpiry',
  'scheduled activation': 'scheduledStart',
  'expired before scheduled activation': 'expiredBeforeStart',
  'billed to the driver': 'billedToDriver',
  'billed to the fleet': 'billedToFleet',
};

/** The SIM notes of a station (`sim_attached (hologram)`), with the provider when it is known. */
const SIM_NOTE =
  /^(?<kind>sim_attached|sim_detached|sim_attachment_confirmed)(?: \((?<ref>\S+)\))?$/;

/** Why a sign-in was refused: `AUTH_FAILURE_REASONS` of the API, those written to the history. */
const SIGN_IN_REASONS = [
  'unknown_account',
  'bad_password',
  'inactive',
  'locked',
  'device_locked',
  'no_portal_access',
  'reset_not_required',
  'sso_account',
  'sso_link_required',
  'sso_subject_mismatch',
  'domain_not_allowed',
  'mfa_code_invalid',
  'mfa_challenge_exhausted',
  'mfa_method_disabled',
  'mfa_policy_unavailable',
  'mfa_setup_unavailable',
  'mfa_enrollment_required',
  'mfa_factor_unsupported',
  'webauthn_unknown_credential',
  'webauthn_verification_failed',
] as const;

/** `Reset (Accepted)`: an OCPP command and what became of it. */
const COMMAND_NOTE =
  /^(?<command>[A-Z][A-Za-z0-9]+) \((?<outcome>.+?)\)(?<ghost>, ghost session end requested)?$/;

type SiteNoteKey =
  | 'siteTypeChanged'
  | 'placementChanged'
  | 'carbonRegionUpdated'
  | 'rateCreated'
  | 'rateUpdated'
  | 'rateDeleted'
  | 'costsReplaced'
  | 'costRecalculated'
  | 'freeVendEnabled'
  | 'freeVendDisabled'
  | 'csvImport'
  | 'simulationStarted'
  | 'simulationStopped'
  | 'aiInsightsSuppressed'
  | 'aiInsightsResumed';

type ChargingNoteKey =
  | 'stationOffline'
  | 'stationFaulted'
  | 'stationExpiry'
  | 'scheduledStart'
  | 'expiredBeforeStart'
  | 'billedToDriver'
  | 'billedToFleet';

type SimNoteKind = 'sim_attached' | 'sim_detached' | 'sim_attachment_confirmed';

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
  | 'leftController'
  | 'controllerUrlResent'
  | 'certificateUploaded'
  | 'certificateSigned'
  | 'certificateRequested'
  | 'certificateRequestRefused'
  | 'certificateRequestUnanswered'
  | 'caInstalled'
  | 'functionsSet'
  | 'organizationCleared'
  | 'organizationSet'
  | 'heldMessagesRetry'
  | 'setupCodeCreated'
  | 'setupCodeRevoked'
  | 'setupCodeUsed'
  | 'controllerUpdate'
  | 'controllerFlagCleared'
  | 'configTemplatePushed'
  | 'profileTemplatePushed'
  | 'pushedToStations'
  | 'clearedFromStations'
  | 'duplicatedFrom'
  | 'duplicatedFromTemplate';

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

/** What became of a sent command, in the words the command window uses for it. */
function commandOutcomeText(t: TFunction, action: string, outcome: string): string {
  // The SIM provider answers this one, not the station.
  if (action === 'SimNetworkReset') {
    return t(outcome === 'accepted' ? 'audit.simNotes.resetSent' : 'audit.simNotes.resetFailed');
  }
  const refused = /^refused: (.+)$/.exec(outcome)?.[1];
  if (refused != null) return refused;
  // Why it failed, as the API stored it: `error: No response within 35s`.
  const failure = /^(?:error|failed): (.+)$/s.exec(outcome)?.[1];
  if (failure != null) return stationErrorText(t, failure);
  if (outcome.startsWith('offline')) return t('errors.STATION_OFFLINE');
  if (outcome === 'PartlyAccepted') return t('audit.commandPartlyAccepted');
  let result: CommandResponse = { status: 'accepted', action };
  if (outcome.startsWith('queued')) result = { status: 'queued' };
  else if (/^timeout$/i.test(outcome)) result = { status: 'timeout' };
  else if (/^(error|failed)\b/.test(outcome)) result = { status: 'error' };
  // `accepted` is the note of earlier versions for every command the station answered, also a
  // refused one: it says no more than that an answer came.
  else if (outcome === 'accepted' || outcome === 'answered' || /^unknown$/i.test(outcome)) {
    return t('audit.commandAnswered');
  } else result.response = { status: outcome };
  return commandResultLines(result, t)[0]?.text ?? outcome;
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
    if (match == null) continue;
    const {
      ref,
      accepted = '',
      total = '',
      rejected = '',
      unreachable = '',
      count = '',
    } = match.groups ?? {};
    // The name of a template is quoted, as the note has it. An empty one leaves a double space behind.
    const quoted = pattern.source.includes('"(?<ref>');
    const name = key === 'functionsSet' ? controllerFunctionNames(t, ref ?? '') : ref;
    return t(`audit.stationNotes.${key}`, {
      ref: name == null || name === '' ? '' : quoted ? `"${name}"` : name,
      accepted,
      total,
      rejected,
      unreachable,
      ...(count === '' ? {} : { count: Number(count) }),
    }).replace(/ {2,}/g, ' ');
  }
  for (const [pattern, key] of SITE_NOTES) {
    const match = pattern.exec(note);
    if (match != null) return t(`audit.siteNotes.${key}`, { ref: match.groups?.['ref'] ?? '' });
  }
  const charging = CHARGING_NOTES[note];
  if (charging != null) return t(`audit.chargingNotes.${charging}`);
  const sim = SIM_NOTE.exec(note)?.groups;
  if (sim != null) {
    const text = t(`audit.simNotes.${sim['kind'] as SimNoteKind}`);
    const provider = sim['ref'] ?? 'none';
    return provider === 'none' ? text : `${text} (${providerName(provider)})`;
  }
  const detachReason = detachReasonKey(note);
  if (detachReason != null) return t(detachReason);
  if (note === 'payment_terminal') return t('audit.simNotes.paymentTerminal');
  if (note === 'data_plan_changed') return t('audit.actions.data_plan_changed');
  const stations = /^stationsChanged: (\d+)$/.exec(note)?.[1];
  if (stations != null) return t('audit.stationsChanged', { count: Number(stations) });
  if (/^cascade from pricing_group \S+$/.test(note)) return t('audit.pricingGroupCascade');
  const signInReason = SIGN_IN_REASONS.find((reason) => reason === note);
  if (signInReason != null) return t(`audit.signInReasons.${signInReason}`);
  const sent = COMMAND_NOTE.exec(note)?.groups;
  if (sent != null) {
    const command = sent['command'] ?? '';
    // No command of OCPP, whose names a person can look up: the text says it all.
    if (command === 'SimNetworkReset') return commandOutcomeText(t, command, sent['outcome'] ?? '');
    const text = `${command}: ${commandOutcomeText(t, command, sent['outcome'] ?? '')}`;
    return sent['ghost'] != null ? `${text} ${t('audit.commandGhostEnd')}` : text;
  }
  // The OCPP error a station answered, such as to a reservation.
  if (note.startsWith('CALLERROR ')) return stationErrorText(t, note);
  return note;
}

/** Fields the action names already (Archived, Restored), and an id, which tells a person nothing. */
const SAID_BY_THE_ACTION = new Set(['archivedAt', 'revisionId']);

/** An entry stored without a note: which fields the edit changed, a few choices with their new value. */
function changedFieldsNote(t: TFunction, before: unknown, after: unknown): string | null {
  if (before == null || after == null) return null;
  const changed = auditFieldChanges(before, after).filter(
    (field) => field.changed && !SAID_BY_THE_ACTION.has(field.key),
  );
  if (changed.length === 0) return null;
  return changed
    .map(({ key, after: value }) => {
      const label = auditFieldLabel(t, key);
      if (key === 'revision' && typeof value === 'number') return `${label} ${String(value)}`;
      // Of several fields a "Yes" says little, a named choice what the change was.
      const shown = changed.length === 1 || (changed.length <= 3 && typeof value === 'string');
      const choice = shown ? auditChoiceLabel(t, key, value) : null;
      return choice != null ? `${label}: ${choice}` : label;
    })
    .join(', ');
}

/** The Notes cell of a history: the stored note, else what the entry changed, else "-". */
export function auditEntryNote(
  t: TFunction,
  entry: { notes: string | null; before: unknown; after: unknown },
): string {
  if (entry.notes != null) return auditNote(t, entry.notes);
  return changedFieldsNote(t, entry.before, entry.after) ?? '-';
}
