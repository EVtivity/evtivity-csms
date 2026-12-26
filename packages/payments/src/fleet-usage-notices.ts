// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  claimFleetUsageLimitNotice,
  client,
  getCompanyCurrency,
  isFleetEnabled,
  loadFleetManagerRecipients,
  type UsageLimitsCheck,
} from '@evtivity/database';
import { dispatchSystemNotification, notificationMoney } from '@evtivity/lib';
import type { ServiceLogger } from '@evtivity/lib';
import type { StartRefusal } from '@evtivity/database';
import { usageAlertLevel } from '@evtivity/lib/fleet-usage-limits';
import type { UsageLimitKind, UsageLimitState } from '@evtivity/lib/fleet-usage-limits';
import { resolveLocale } from '@evtivity/lib/number';
import { loadFleetOperators, type NoticeRecipient } from './fleet-credit-notices.js';

export const FLEET_USAGE_LIMIT_WARNING_EVENT = 'fleet.UsageLimitWarning';
export const FLEET_USAGE_LIMIT_REACHED_EVENT = 'fleet.UsageLimitReached';

/** A start was refused because a money limit leaves too little for another car (R5). */
export const FLEET_LIMIT_TOO_LITTLE_LEFT_EVENT = 'fleet.LimitTooLittleLeft';

export interface FleetUsageNoticeDeps {
  /** Notification template directories of the calling process. */
  templatesDirs: string[];
}

/** Who the usage check was made for, with the fleet of the card. */
export interface UsageNoticeSubject {
  /** The fleet card of the start, else null. */
  tokenId: string | null;
  /** The fleet that bills the session on account, else null. */
  fleetId: string | null;
  /** The member, set with the billing fleet. */
  driverId: string | null;
  /** The fleet the card belongs to (the fleet of its card limits), else null. */
  cardFleetId: string | null;
}

/** The plain name of each limit kind in the template languages (en is the fallback). */
const LIMIT_LABELS: Record<UsageLimitKind, Record<string, string>> = {
  daily_sessions: {
    en: 'daily session limit',
    de: 'Tageslimit für Ladevorgänge',
    es: 'límite diario de sesiones',
    zh: '每日充电次数限制',
    'zh-TW': '每日充電次數限制',
  },
  concurrent_sessions: {
    en: 'limit of simultaneous sessions',
    de: 'Limit für gleichzeitige Ladevorgänge',
    es: 'límite de sesiones simultáneas',
    zh: '同时充电数限制',
    'zh-TW': '同時充電數限制',
  },
  energy: {
    en: 'monthly energy limit',
    de: 'Monatslimit für Energie',
    es: 'límite mensual de energía',
    zh: '每月电量限制',
    'zh-TW': '每月電量限制',
  },
  pool_spend: {
    en: 'monthly spending limit',
    de: 'Monatslimit für Ausgaben',
    es: 'límite mensual de gasto',
    zh: '每月消费限额',
    'zh-TW': '每月消費限額',
  },
  member_spend: {
    en: 'monthly spending limit per member',
    de: 'Monatslimit für Ausgaben pro Mitglied',
    es: 'límite mensual de gasto por miembro',
    zh: '每位成员每月消费限额',
    'zh-TW': '每位成員每月消費限額',
  },
};

function limitLabel(kind: UsageLimitKind, language: string): string {
  const labels = LIMIT_LABELS[kind];
  return labels[language] ?? labels['en'] ?? kind;
}

/** A limit or use value as the recipient reads it: money, `N kWh` or a count. */
function formatUsageValue(
  kind: UsageLimitKind,
  value: number,
  language: string,
  currency: string,
): unknown {
  if (kind === 'pool_spend' || kind === 'member_spend') return notificationMoney(value, currency);
  const locale = resolveLocale(language);
  if (kind === 'energy') {
    const kwh = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value / 1000);
    return `${kwh} kWh`;
  }
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value);
}

function claimSubject(state: UsageLimitState, subject: UsageNoticeSubject): string | null {
  if (state.scope === 'fleet') return 'fleet';
  if (state.scope === 'member')
    return subject.driverId != null ? `member:${subject.driverId}` : null;
  return subject.tokenId != null ? `card:${subject.tokenId}` : null;
}

function stateFleetId(state: UsageLimitState, subject: UsageNoticeSubject): string | null {
  return state.scope === 'card' ? subject.cardFleetId : subject.fleetId;
}

interface FleetRow {
  id: string;
  name: string;
  usage_alert_percent: number;
}

/**
 * The fleet managers (payments:read) of the fleet, then the all-site
 * operators with fleets:write, one entry per address.
 */
function mergeRecipients(
  managers: readonly NoticeRecipient[],
  operators: readonly NoticeRecipient[],
): NoticeRecipient[] {
  const seen = new Set<string>();
  const result: NoticeRecipient[] = [];
  for (const r of [...managers, ...operators]) {
    const key = r.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(r);
  }
  return result;
}

/**
 * Sends the usage limit alerts a usage check calls for: for each limit of
 * the card, the billing fleet or its member at the fleet's alert percent
 * (`fleet.UsageLimitWarning`, never for count limits) or at the limit
 * (`fleet.UsageLimitReached`), once per fleet, subject, limit, level, period
 * and limit value (the claim in `fleet_usage_limit_notices`, taken before the
 * send, P7). Recipients: the fleet's fleet managers with payments:read and
 * the all-site operators with fleets:write, each in their language and time
 * zone. Nothing while Fleets is off. Fail-open (P9): a failure is logged at
 * warn per notice and the start decision stands.
 */
export async function dispatchUsageLimitNotices(
  check: UsageLimitsCheck,
  subject: UsageNoticeSubject,
  deps: FleetUsageNoticeDeps,
  log: ServiceLogger,
): Promise<void> {
  try {
    if (check.states.length === 0) return;
    if (!(await isFleetEnabled())) return;
    const fleetIds = [
      ...new Set(
        check.states.map((s) => stateFleetId(s, subject)).filter((id): id is string => id != null),
      ),
    ];
    if (fleetIds.length === 0) return;
    const fleets = await client<FleetRow[]>`
      SELECT id, name, usage_alert_percent FROM fleets WHERE id = ANY(${fleetIds})
    `;
    const fleetById = new Map(fleets.map((f) => [f.id, f]));
    let operators: NoticeRecipient[] | null = null;
    let currency: string | null = null;

    for (const state of check.states) {
      const fleet = fleetById.get(stateFleetId(state, subject) ?? '');
      const claimKey = claimSubject(state, subject);
      if (fleet == null || claimKey == null) continue;
      const level = usageAlertLevel(state, fleet.usage_alert_percent);
      if (level == null) continue;
      try {
        const claimed = await claimFleetUsageLimitNotice(client, {
          fleetId: fleet.id,
          subject: claimKey,
          kind: state.kind,
          level,
          limitValue: state.limit,
        });
        if (!claimed) continue;
        operators ??= await loadFleetOperators();
        currency ??= await getCompanyCurrency();
        const managers = await loadFleetManagerRecipients(client, fleet.id);
        const recipients = mergeRecipients(managers, operators);
        if (recipients.length === 0) {
          log.warn(
            { fleetId: fleet.id, kind: state.kind, level },
            'No recipient for the fleet usage limit notice',
          );
          continue;
        }
        const cardLabel =
          state.scope === 'card' && subject.tokenId != null
            ? await loadCardLabel(subject.tokenId)
            : '';
        const memberName =
          state.scope === 'member' && subject.driverId != null
            ? await loadMemberName(subject.driverId)
            : '';
        const eventType =
          level === 'reached' ? FLEET_USAGE_LIMIT_REACHED_EVENT : FLEET_USAGE_LIMIT_WARNING_EVENT;
        for (const recipient of recipients) {
          const language = recipient.language ?? 'en';
          const variables = {
            fleetName: fleet.name,
            limitKind: state.kind,
            limitLabel: limitLabel(state.kind, language),
            scope: state.scope,
            isCardLimit: state.scope === 'card',
            isMemberLimit: state.scope === 'member',
            cardLabel,
            memberName,
            limitFormatted: formatUsageValue(state.kind, state.limit, language, currency),
            usedFormatted: formatUsageValue(state.kind, state.used, language, currency),
            warningPercent: fleet.usage_alert_percent,
          };
          await dispatchSystemNotification(
            client,
            eventType,
            memberName !== '' && subject.driverId != null
              ? { ...recipient, aboutDriverId: subject.driverId }
              : recipient,
            variables,
            deps.templatesDirs,
          );
        }
      } catch (err) {
        log.warn(
          { err, fleetId: fleet.id, kind: state.kind, scope: state.scope, level },
          'Fleet usage limit notice failed; continuing',
        );
      }
    }
  } catch (err) {
    log.warn({ err, fleetId: subject.fleetId }, 'Fleet usage limit notices failed; continuing');
  }
}

/** The card's label, never its value; empty without a label. */
async function loadCardLabel(tokenId: string): Promise<string> {
  const [row] = await client<Array<{ label: string | null }>>`
    SELECT label FROM driver_tokens WHERE id = ${tokenId}
  `;
  return row?.label ?? '';
}

async function loadMemberName(driverId: string): Promise<string> {
  const [row] = await client<Array<{ first_name: string; last_name: string }>>`
    SELECT first_name, last_name FROM drivers WHERE id = ${driverId}
  `;
  return row != null ? `${row.first_name} ${row.last_name}`.trim() : '';
}

const START_LIMIT_LABELS: Record<StartRefusal['kind'], Record<string, string>> = {
  fleet_spend: LIMIT_LABELS.pool_spend,
  member_spend: LIMIT_LABELS.member_spend,
  card_spend: LIMIT_LABELS.pool_spend,
  fleet_credit: {
    en: 'credit limit',
    de: 'Kreditlimit',
    es: 'límite de crédito',
    zh: '信用额度',
    'zh-TW': '信用額度',
  },
};

/** The limit is not used up: it only leaves too little for another car. */
export function tooLittleLeft(refusal: StartRefusal | null | undefined): boolean {
  return refusal != null && refusal.usedCents < refusal.limitCents;
}

/**
 * Tells the fleet managers and the operators that a start was refused although the limit is not
 * used up: what is left is less than another car needs (R5, `features/fleet-billing.md`). Once
 * per fleet, limit and month (the claim of the usage alerts with the level `too_low`); a changed
 * limit tells again. Nothing for a limit that is used up, which has its own notice. Fail-open.
 */
export async function dispatchTooLittleLeftNotice(
  refusal: StartRefusal,
  subject: UsageNoticeSubject,
  deps: FleetUsageNoticeDeps,
  log: ServiceLogger,
): Promise<void> {
  const { kind, limitCents, usedCents } = refusal;
  const fleetId = kind === 'card_spend' ? subject.cardFleetId : subject.fleetId;
  try {
    if (!tooLittleLeft(refusal) || fleetId == null || !(await isFleetEnabled())) return;
    const isCardLimit = kind === 'card_spend';
    const isMemberLimit = kind === 'member_spend';
    const claimed = await claimFleetUsageLimitNotice(client, {
      fleetId,
      subject: isCardLimit
        ? `card:${subject.tokenId ?? ''}`
        : isMemberLimit
          ? `member:${subject.driverId ?? ''}`
          : 'fleet',
      kind,
      level: 'too_low',
      limitValue: limitCents,
    });
    if (!claimed) return;
    const [[fleet], currency, managers, operators, cardLabel, memberName] = await Promise.all([
      client<Array<{ name: string }>>`SELECT name FROM fleets WHERE id = ${fleetId}`,
      getCompanyCurrency(),
      loadFleetManagerRecipients(client, fleetId),
      loadFleetOperators(),
      isCardLimit && subject.tokenId != null ? loadCardLabel(subject.tokenId) : '',
      isMemberLimit && subject.driverId != null ? loadMemberName(subject.driverId) : '',
    ]);
    for (const recipient of mergeRecipients(managers, operators)) {
      const labels = START_LIMIT_LABELS[kind];
      await dispatchSystemNotification(
        client,
        FLEET_LIMIT_TOO_LITTLE_LEFT_EVENT,
        memberName !== '' && subject.driverId != null
          ? { ...recipient, aboutDriverId: subject.driverId }
          : recipient,
        {
          fleetName: fleet?.name ?? '',
          limitLabel: labels[recipient.language ?? 'en'] ?? labels['en'],
          isCardLimit,
          isMemberLimit,
          cardLabel,
          memberName,
          limitFormatted: notificationMoney(limitCents, currency),
          leftFormatted: notificationMoney(limitCents - usedCents, currency),
        },
        deps.templatesDirs,
      );
    }
  } catch (err) {
    log.warn({ err, fleetId, kind }, 'Fleet notice of a refused start failed; continuing');
  }
}
