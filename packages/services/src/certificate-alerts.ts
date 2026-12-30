// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The emails about charger certificates. One worker at a time sends them (`underAlertClaim`), and an
// alert is noted as sent only after its emails went out, so one that stops in between loses none.

import type postgres from 'postgres';
import { dispatchSystemNotification } from '@evtivity/lib';
import { URGENT_RENEWAL_DAYS } from '@evtivity/lib/certificate-renewal';
import { underAlertClaim } from './alert-claim.js';
import { MAX_LISTED, chargerLines } from './certificate-alert-texts.js';
import type { AlertCharger, AlertReason } from './certificate-alert-texts.js';
import { CERTIFICATE_DEVICES_SQL, NO_CONTROLLERS_SQL } from './certificate-devices.js';
import { confirmBatchAlert, readBatchAlerts } from './certificate-batch.js';
import { confirmLossAlerts, readInstallStarts, readLossAlerts } from './certificate-install.js';
import type { InstallLogger } from './certificate-install.js';
import { maySeeSite, readOperatorRecipients } from './operator-recipients.js';
import type { OperatorRecipient } from './operator-recipients.js';

/** System event, daily at most: chargers whose certificate was not renewed. */
export const CERTIFICATE_RENEWAL_FAILED_EVENT = 'certificate.RenewalFailed';
/** System event, at once: a charger did not come back, so batches and renewals wait. */
export const CERTIFICATE_CHARGER_LOST_EVENT = 'certificate.ChargerLost';
/** System event, at once: a batch stopped or paused by itself. */
export const CERTIFICATE_BATCH_STOPPED_EVENT = 'certificate.BatchStopped';
/** System event: the authority that signs the certificates of the chargers ends. */
export const CERTIFICATE_AUTHORITY_EXPIRING_EVENT = 'certificate.AuthorityExpiring';

export interface AlertOptions {
  /** The address of the CSMS dashboard, for the links. */
  csmsUrl: string;
  templatesDirs: readonly string[];
  log: InstallLogger;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Days before the end at which a charger is told of again. */
const CHARGER_STEPS = [14, 7, 1, 0] as const;
/** The first alert: Renewal Failed, however long it still has. */
const FIRST_STEP = 999;
/** 18, 12, 6 and 3 months before the end of the authority, then every week. */
const AUTHORITY_STEPS = [548, 365, 183, 91, 84, 77, 70, 63, 56, 49, 42, 35, 28, 21, 14, 7, 0];

/** The smallest step the time left is within. */
export function alertStep(msLeft: number, steps: readonly number[]): number | null {
  const reached = steps.filter((days) => msLeft <= days * DAY_MS);
  return reached.length === 0 ? null : Math.min(...reached);
}

const link = (csmsUrl: string, path: string): string => `${csmsUrl.replace(/\/$/, '')}${path}`;

/** Fail-open for each recipient: one that fails stops no other. */
async function send(
  sql: postgres.Sql,
  event: string,
  user: OperatorRecipient,
  variables: Record<string, unknown>,
  { templatesDirs }: AlertOptions,
): Promise<void> {
  await dispatchSystemNotification(sql, event, user, variables, [...templatesDirs]);
}

interface FailingCharger {
  id: string;
  certificate_id: number;
  name: string;
  site_id: string | null;
  site_name: string | null;
  health: string;
  online: boolean;
  failed: number;
  waits_for_signature: boolean;
  valid_to: Date | string;
  step: number | null;
}

/**
 * One email a user with every charger at the sites of the user that has no new certificate: when
 * one became Renewal Failed, and at 14, 7, 1 and 0 days before its end. The daily cron calls it.
 */
export const sendRenewalAlerts = async (
  sql: postgres.Sql,
  options: AlertOptions,
  now: Date = new Date(),
): Promise<number> =>
  (await underAlertClaim(sql, 'renewals', () => sendDueRenewalAlerts(sql, options, now))) ?? 0;

async function sendDueRenewalAlerts(
  sql: postgres.Sql,
  options: AlertOptions,
  now: Date,
): Promise<number> {
  const failing = await sql<FailingCharger[]>`
    WITH ${sql.unsafe(NO_CONTROLLERS_SQL)}
    SELECT d.id, d."certificateId" AS certificate_id, d.name, d."siteId" AS site_id,
           d."siteName" AS site_name, d.health, d.online, d."failedRenewals" AS failed,
           EXISTS (SELECT 1 FROM certificate_installs i
                   WHERE i.station_id = d.id AND i.reason = 'waiting_for_signature'
                     AND i.state NOT IN ('done', 'failed', 'cancelled')) AS waits_for_signature,
           d."validTo" AS valid_to, d."alertStep" AS step
    FROM ${sql.unsafe(CERTIFICATE_DEVICES_SQL)}
    WHERE d.renewal = 'csms' AND d."validTo" IS NOT NULL
      -- With Renew Automatically off nothing fails, but the certificate ends all the same.
      AND (d.health IN ('renewal_failed', 'expired')
        OR d."validTo" <= now() + make_interval(days => ${URGENT_RENEWAL_DAYS}))
    ORDER BY d."validTo", d.name
  `;
  const news = new Map<string, { id: number; step: number }>();
  for (const charger of failing) {
    const msLeft = new Date(charger.valid_to).getTime() - now.getTime();
    const step = alertStep(msLeft, CHARGER_STEPS) ?? FIRST_STEP;
    if (charger.step == null || charger.step > step)
      news.set(charger.id, { id: charger.certificate_id, step });
  }
  if (news.size === 0) return 0;

  const starts = new Map(
    (
      await readInstallStarts(
        sql,
        failing.map(({ id }) => id),
      )
    ).map((start) => [start.stationId, start.problem]),
  );
  const reasonOf = (charger: FailingCharger): AlertReason => {
    if (charger.health === 'expired') return 'ended';
    if (charger.waits_for_signature) return 'signature';
    if (!charger.online) return 'offline';
    if (starts.get(charger.id) != null) return 'cannot_start';
    return charger.failed > 0 ? 'failed' : 'waits';
  };
  let sent = 0;
  for (const user of await readOperatorRecipients(sql, 'stations:write')) {
    const own = failing.filter((charger) => maySeeSite(user, charger.site_id));
    const [first] = own;
    if (first == null || !own.some(({ id }) => news.has(id))) continue;
    const list: AlertCharger[] = own.map((charger) => ({
      name: charger.name,
      siteName: charger.site_name,
      validTo: new Date(charger.valid_to),
      reason: reasonOf(charger),
    }));
    await send(
      sql,
      CERTIFICATE_RENEWAL_FAILED_EVENT,
      user,
      {
        chargerCount: own.length,
        chargers: chargerLines(list, user),
        moreCount: Math.max(0, own.length - MAX_LISTED) || '',
        expiresAt: new Date(first.valid_to).toISOString(),
        chargersUrl: link(options.csmsUrl, '/certificates'),
      },
      options,
    );
    sent += 1;
  }
  for (const { id, step } of news.values()) {
    await sql`
      UPDATE station_certificates SET renewal_alert_step = ${step}
      WHERE id = ${id} AND (renewal_alert_step IS NULL OR renewal_alert_step > ${step})
    `;
  }
  options.log.info({ chargers: failing.length, news: news.size, sent }, 'Renewal alerts sent');
  return sent;
}

/**
 * At once: a batch that stopped or paused by itself, and a charger that did not come back. The
 * worker calls it every minute.
 */
export async function sendStopAlerts(sql: postgres.Sql, options: AlertOptions): Promise<number> {
  const batches = await underAlertClaim(sql, 'batches', () => sendBatchAlerts(sql, options));
  const lost = await underAlertClaim(sql, 'lost', () => sendLossAlerts(sql, options));
  return (batches ?? 0) + (lost ?? 0);
}

/** To the one who started the batch; to the operators of its chargers when that user is gone. */
async function sendBatchAlerts(sql: postgres.Sql, options: AlertOptions): Promise<number> {
  const batches = await readBatchAlerts(sql);
  if (batches.length === 0) return 0;
  const users = await readOperatorRecipients(sql, 'stations:write');
  let sent = 0;
  for (const batch of batches) {
    const starter = users.filter(({ userId }) => userId === batch.created_by);
    const recipients =
      starter.length > 0
        ? starter
        : users.filter((user) => batch.site_ids.every((siteId) => maySeeSite(user, siteId)));
    for (const user of recipients) {
      await send(
        sql,
        CERTIFICATE_BATCH_STOPPED_EVENT,
        user,
        {
          isStopped: batch.status === 'stopped',
          // Counted, never named, when it moved to a site the user may not see.
          stationId: maySeeSite(user, batch.station_site) ? (batch.station_name ?? '') : '',
          batchUrl: link(options.csmsUrl, `/certificates/batches/${batch.id}`),
        },
        options,
      );
      sent += 1;
    }
    await confirmBatchAlert(sql, batch);
  }
  return sent;
}

/**
 * To everybody who gets the emails about renewals, because all renewals wait; once a day at most,
 * however many follow. A charger at a site the user may not see is told without its name.
 */
async function sendLossAlerts(sql: postgres.Sql, options: AlertOptions): Promise<number> {
  const lost = await readLossAlerts(sql);
  if (lost.length === 0) return 0;
  let sent = 0;
  for (const user of await readOperatorRecipients(sql, 'stations:write')) {
    const own = lost.filter((row) => maySeeSite(user, row.site_id));
    const names = own.slice(0, MAX_LISTED).map(({ name }) => name);
    await send(
      sql,
      CERTIFICATE_CHARGER_LOST_EVENT,
      user,
      {
        // Empty: the template says that it is at another site.
        chargerCount: own.length,
        // Empty while batches and renewals wait too.
        onlyControllers: lost.every((row) => row.only_controllers) || '',
        chargers: names.join('\n'),
        moreCount: Math.max(0, own.length - MAX_LISTED) || '',
        chargersUrl: link(options.csmsUrl, '/certificates'),
      },
      options,
    );
    sent += 1;
  }
  await confirmLossAlerts(sql, lost);
  return sent;
}

interface ExpiringAuthority {
  id: string;
  valid_to: Date | string;
  created_at: Date | string;
  step: number | null;
}

/** 18, 12, 6 and 3 months before the end of an authority that signs, then every week. */
export const sendAuthorityAlerts = async (
  sql: postgres.Sql,
  options: AlertOptions,
  now: Date = new Date(),
): Promise<number> =>
  (await underAlertClaim(sql, 'authorities', () => sendDueAuthorityAlerts(sql, options, now))) ?? 0;

async function sendDueAuthorityAlerts(
  sql: postgres.Sql,
  options: AlertOptions,
  now: Date,
): Promise<number> {
  const authorities = await sql<ExpiringAuthority[]>`
    SELECT id, valid_to, created_at, alert_step AS step FROM charger_certificate_authorities
    WHERE status = 'signing'
  `;
  let sent = 0;
  for (const authority of authorities)
    sent += await sendAuthorityAlert(sql, authority, options, now);
  return sent;
}

async function sendAuthorityAlert(
  sql: postgres.Sql,
  authority: ExpiringAuthority,
  options: AlertOptions,
  now: Date,
): Promise<number> {
  const validTo = new Date(authority.valid_to);
  const step = alertStep(validTo.getTime() - now.getTime(), AUTHORITY_STEPS);
  if (step == null || (authority.step != null && authority.step <= step)) return 0;
  const confirm = () => sql`
    UPDATE charger_certificate_authorities SET alert_step = ${step}
    WHERE id = ${authority.id} AND (alert_step IS NULL OR alert_step > ${step})
  `;
  // Who just imported one that ends soon was told on that page.
  const isNew = now.getTime() - new Date(authority.created_at).getTime() < 2 * DAY_MS;
  if (authority.step == null && isNew) {
    await confirm();
    return 0;
  }
  // Only somebody who can replace it: the page of the authority needs all sites.
  const users = (await readOperatorRecipients(sql, 'settings.system:write')).filter(
    ({ siteIds }) => siteIds == null,
  );
  for (const user of users) {
    await send(
      sql,
      CERTIFICATE_AUTHORITY_EXPIRING_EVENT,
      user,
      {
        expiresAt: validTo.toISOString(),
        authorityUrl: link(options.csmsUrl, '/settings?tab=security&sub=charger-certificates'),
      },
      options,
    );
  }
  await confirm();
  return users.length;
}
