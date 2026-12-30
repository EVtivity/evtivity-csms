// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { getCompanyCurrency, getSystemTimezone } from './system-settings.js';
import { standingPaymentSql } from './standing-payment.js';
import { resolveAccountBilling, resolveFleetCardBilling } from './fleet-billing.js';
import { FLEET_CREDIT_LIMIT_NOTICE_KINDS } from '../schema/drivers.js';
import type { FleetCreditLimitNoticeKind } from '../schema/drivers.js';

/** The default warning percent of a fleet credit limit (fleets.credit_limit_warning_percent). */
export const DEFAULT_CREDIT_LIMIT_WARNING_PERCENT = 80;

/**
 * What a fleet owes or will owe on account, in cents of the company currency
 * (sessions in another currency are left out). Only sessions billed on
 * account count: stamped `account` for the fleet and without a payment record
 * (`features/fleet-billing.md`, billing state).
 */
export interface FleetCreditExposure {
  /** Ended sessions on no invoice yet: their final cost. */
  unbilledCents: number;
  /** Sessions on an unpaid invoice (issued, or a draft): their final cost. */
  invoicedCents: number;
  /** Active sessions: their running cost. */
  runningCents: number;
  /** The sum of the three. */
  totalCents: number;
  currency: string;
}

/** Where a fleet's exposure stands against its limit. */
export type FleetCreditLevel = 'ok' | 'warning' | 'reached';

/** A fleet's credit limit and its exposure, read under the fleet row lock at a start. */
export interface FleetCreditCheck {
  fleetId: string;
  fleetName: string;
  limitCents: number;
  warningPercent: number;
  exposure: FleetCreditExposure;
  level: FleetCreditLevel;
  /**
   * What the limit leaves: the limit minus the exposure, running sessions at their cost so
   * far, never below 0. A start needs room beside the running ones too (startUnderLimits).
   */
  remainingCents: number;
}

type Sql = postgres.Sql | postgres.TransactionSql;

/**
 * The level of an exposure against a limit: `reached` at or above the limit
 * (a start is refused), `warning` at or above `warningPercent` of it, else
 * `ok`. Integer math, so 80 % of 1001 cents is reached at 801 cents.
 */
export function fleetCreditLevel(
  exposureCents: number,
  limitCents: number,
  warningPercent: number,
): FleetCreditLevel {
  if (exposureCents >= limitCents) return 'reached';
  if (exposureCents * 100 >= limitCents * warningPercent) return 'warning';
  return 'ok';
}

/**
 * A station's transaction by its OCPP ids. It is matched in the exposure query
 * itself, so its session is left out even when it is written just before the
 * query runs.
 */
export interface FleetCreditTransaction {
  /** The station's OCPP id (charging_stations.station_id). */
  stationId: string;
  transactionId: string;
}

/** The exposure in one query; the export serves running-session-limits.ts. */
export async function queryFleetExposure(
  sql: Sql,
  fleetId: string,
  excludeSessionId: string | null,
  excludeTransaction: FleetCreditTransaction | null = null,
): Promise<FleetCreditExposure> {
  const currency = await getCompanyCurrency();
  const excludeStationId = excludeTransaction?.stationId ?? null;
  const excludeTransactionId = excludeTransaction?.transactionId ?? null;
  const rows = await sql<
    Array<{
      unbilled: string | null;
      invoiced: string | null;
      running: string | null;
    }>
  >`
    SELECT
      SUM(CASE WHEN cs.status <> 'active' AND cs.invoice_id IS NULL
                 -- A session released by crediting a paid invoice was paid:
                 -- it stays out of the exposure. One released from an unpaid invoice
                 -- counts.
                 AND NOT EXISTS (
                   SELECT 1 FROM invoice_line_items li
                   JOIN invoices ci ON ci.id = li.invoice_id
                   WHERE li.session_id = cs.id AND ci.status = 'credited'
                     AND ci.paid_at IS NOT NULL)
               THEN COALESCE(cs.final_cost_cents, cs.current_cost_cents, 0) ELSE 0 END) AS unbilled,
      SUM(CASE WHEN cs.status <> 'active' AND i.status IN ('draft', 'issued')
               THEN COALESCE(cs.final_cost_cents, cs.current_cost_cents, 0) ELSE 0 END) AS invoiced,
      SUM(CASE WHEN cs.status = 'active'
               THEN GREATEST(COALESCE(cs.current_cost_cents, 0), 0) ELSE 0 END) AS running
    FROM charging_sessions cs
    LEFT JOIN invoices i ON i.id = cs.invoice_id
    WHERE cs.billing_fleet_id = ${fleetId}
      AND cs.billing_mode = 'account'
      AND upper(cs.currency) = ${currency}
      AND (${excludeSessionId}::text IS NULL OR cs.id <> ${excludeSessionId}::text)
      AND (${excludeStationId}::text IS NULL OR NOT EXISTS (
        SELECT 1 FROM charging_stations st
        WHERE st.id = cs.station_id
          AND st.station_id = ${excludeStationId}::text
          AND cs.transaction_id = ${excludeTransactionId}::text
      ))
      AND NOT EXISTS (SELECT 1 FROM payment_records pr WHERE pr.session_id = cs.id AND ${sql.unsafe(standingPaymentSql('pr'))})
  `;
  const row = rows[0];
  const unbilledCents = Number(row?.unbilled ?? 0);
  const invoicedCents = Number(row?.invoiced ?? 0);
  const runningCents = Number(row?.running ?? 0);
  return {
    unbilledCents,
    invoicedCents,
    runningCents,
    totalCents: unbilledCents + invoicedCents + runningCents,
    currency,
  };
}

/**
 * The fleet's exposure (FleetCreditExposure). `excludeSessionId` leaves out
 * the session being started, so its own check sees what the fleet owed
 * before it.
 */
export async function loadFleetCreditExposure(
  sql: Sql,
  fleetId: string,
  options: { excludeSessionId?: string | undefined } = {},
): Promise<FleetCreditExposure> {
  return queryFleetExposure(sql, fleetId, options.excludeSessionId ?? null);
}

interface FleetLimitRow {
  name: string;
  credit_limit_cents: number | null;
  credit_limit_warning_percent: number;
}

async function creditCheckFor(
  sql: Sql,
  fleetId: string,
  fleet: FleetLimitRow | undefined,
  excludeSessionId: string | null,
  excludeTransaction: FleetCreditTransaction | null = null,
): Promise<FleetCreditCheck | null> {
  if (fleet?.credit_limit_cents == null) return null;
  const limitCents = fleet.credit_limit_cents;
  const warningPercent = fleet.credit_limit_warning_percent;
  const exposure = await queryFleetExposure(sql, fleetId, excludeSessionId, excludeTransaction);
  return {
    fleetId,
    fleetName: fleet.name,
    limitCents,
    warningPercent,
    exposure,
    level: fleetCreditLevel(exposure.totalCents, limitCents, warningPercent),
    remainingCents: Math.max(limitCents - exposure.totalCents, 0),
  };
}

/**
 * The credit limit and exposure of a fleet at a start, under its row lock (`FOR UPDATE`), so
 * they are read against a limit no concurrent change is writing. The start itself is decided
 * by startUnderLimits; this names the level for the fleet's notices
 * and the refusal. Null when the fleet has no limit (or no longer exists). Errors propagate: the
 * caller refuses or stops the start on its own terms (P9, the limit check is critical).
 */
export async function checkFleetCreditLimit(
  sql: postgres.Sql,
  fleetId: string,
  options: { excludeSessionId?: string | undefined } = {},
): Promise<FleetCreditCheck | null> {
  return sql.begin(async (tx) => {
    const [fleet] = await tx<FleetLimitRow[]>`
      SELECT name, credit_limit_cents, credit_limit_warning_percent
      FROM fleets WHERE id = ${fleetId}
      FOR UPDATE
    `;
    return creditCheckFor(tx, fleetId, fleet, options.excludeSessionId ?? null);
  });
}

/**
 * Whether the fleet's warning and reached notices of the current calendar
 * month (system timezone) are both claimed for its limit of now: reads the primary-key rows of
 * fleet_credit_limit_notices, so the running notice check skips the fleet's
 * exposure aggregate once nothing is left to send this month (P6).
 */
export async function fleetCreditNoticesClaimed(sql: Sql, fleetId: string): Promise<boolean> {
  const timezone = await getSystemTimezone();
  const rows = await sql<Array<{ claimed: number | string }>>`
    SELECT count(*)::int AS claimed
    FROM fleet_credit_limit_notices
    WHERE fleet_id = ${fleetId}
      AND limit_cents = (SELECT credit_limit_cents FROM fleets WHERE id = ${fleetId})
      AND period_start = date_trunc('month', now() AT TIME ZONE ${timezone})::date
  `;
  return Number(rows[0]?.claimed ?? 0) >= FLEET_CREDIT_LIMIT_NOTICE_KINDS.length;
}

/**
 * The fleet's credit limit and exposure without the row lock: for the
 * fleet's notices while a session runs and the Authorize check, which reserve
 * nothing. `excludeTransaction` leaves the session of a start message's own
 * transaction out of the exposure, as a start of that session sees it. Null
 * when the fleet has no limit (or no longer exists).
 */
export async function readFleetCreditLimit(
  sql: Sql,
  fleetId: string,
  options: { excludeTransaction?: FleetCreditTransaction | undefined } = {},
): Promise<FleetCreditCheck | null> {
  const [fleet] = await sql<FleetLimitRow[]>`
    SELECT name, credit_limit_cents, credit_limit_warning_percent
    FROM fleets WHERE id = ${fleetId}
  `;
  return creditCheckFor(sql, fleetId, fleet, null, options.excludeTransaction ?? null);
}

/** A driver's account billing with a credit limit: the fleet and the credit left for a start. */
export interface DriverAccountCredit {
  fleetId: string;
  remainingCents: number;
}

/**
 * The credit a driver who charges on account can still start with: null when
 * the driver pays by card (`resolveAccountBilling`) or the billing fleet has
 * no limit. Read without the fleet row lock: the Authorize answer (plan S8,
 * NoCredit) reserves nothing; the payment gate decides at Started.
 */
export async function loadDriverAccountCredit(
  sql: postgres.Sql,
  driverId: string,
  options: { excludeTransaction?: FleetCreditTransaction | undefined } = {},
): Promise<DriverAccountCredit | null> {
  const billing = await resolveAccountBilling(sql, driverId);
  if (billing == null) return null;
  const check = await readFleetCreditLimit(sql, billing.fleetId, options);
  return check == null ? null : { fleetId: check.fleetId, remainingCents: check.remainingCents };
}

/**
 * The credit a fleet card no member holds can still start with, read like
 * loadDriverAccountCredit: `unbillable` when the fleet cannot bill the card
 * (Fleets off, the fleet's account billing off, or the fleet gone), else the
 * credit left, null when the fleet has no limit.
 */
export async function loadFleetCardAccountCredit(
  sql: postgres.Sql,
  fleetId: string,
  options: { excludeTransaction?: FleetCreditTransaction | undefined } = {},
): Promise<'unbillable' | DriverAccountCredit | null> {
  if ((await resolveFleetCardBilling(sql, fleetId)) == null) return 'unbillable';
  const check = await readFleetCreditLimit(sql, fleetId, options);
  return check == null ? null : { fleetId: check.fleetId, remainingCents: check.remainingCents };
}

/**
 * Claims a credit limit notice of the fleet for the current calendar month in
 * the system timezone: true for the one call that inserted the claim row,
 * false when the notice of this kind went out this month already (P7: once
 * per fleet, month, kind and limit, so a changed limit notifies again, as the
 * usage limits do).
 */
export async function claimFleetCreditLimitNotice(
  sql: postgres.Sql,
  check: Pick<FleetCreditCheck, 'fleetId' | 'limitCents' | 'exposure'>,
  kind: FleetCreditLimitNoticeKind,
): Promise<boolean> {
  const timezone = await getSystemTimezone();
  const rows = await sql`
    INSERT INTO fleet_credit_limit_notices (fleet_id, period_start, kind, exposure_cents, limit_cents)
    VALUES (
      ${check.fleetId},
      date_trunc('month', now() AT TIME ZONE ${timezone})::date,
      ${kind},
      ${check.exposure.totalCents},
      ${check.limitCents}
    )
    ON CONFLICT (fleet_id, period_start, kind, limit_cents) DO NOTHING
    RETURNING fleet_id
  `;
  return rows.length > 0;
}

/** A fleet's billing contacts and the language of their notices. */
export interface FleetBillingContacts {
  /** `fleets.billing_contact_emails`: stored trimmed, lowercased, without duplicates. */
  emails: string[];
  /** `fleets.invoice_language`; null when the fleet does not exist. */
  language: string | null;
}

/**
 * The fleet billing profile's contacts, who get the credit limit notices in
 * the fleet's invoice language. A fleet without contacts (or one that no
 * longer exists) has none: the notices then go to the operators who manage
 * fleets (`fleets:write`).
 */
export async function loadFleetBillingContacts(
  sql: Sql,
  fleetId: string,
): Promise<FleetBillingContacts> {
  const rows = await sql<Array<{ billing_contact_emails: string[]; invoice_language: string }>>`
    SELECT billing_contact_emails, invoice_language
    FROM fleets
    WHERE id = ${fleetId}
  `;
  const row = rows[0];
  if (row == null) return { emails: [], language: null };
  return { emails: row.billing_contact_emails, language: row.invoice_language };
}
