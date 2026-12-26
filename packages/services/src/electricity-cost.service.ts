// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { standingPaymentSql } from '@evtivity/database';
import { and, asc, count, eq, gt, gte, isNotNull, isNull, lt, sql, type SQL } from 'drizzle-orm';
import {
  client,
  db,
  chargingSessions,
  inOperatorStation,
  loadElectricityRatePeriodsForSite,
  sessionElectricityCost,
  settings,
  sites,
} from '@evtivity/database';
import type { ElectricityRatePeriod } from '@evtivity/lib';
import { effectiveRetentionDays } from '@evtivity/lib/data-retention';
import { inCompanyCurrency } from './company-currency.js';
import { nobodyToBillSql } from './session-revenue.js';

// Electricity cost of sessions that ended without one (features/electricity-cost.md,
// "Recalculate"). The one writer of charging_sessions.electricity_cost_cents
// after session end: it fills a missing cost from the site's current rate
// periods through sessionElectricityCost, the computation the session
// end projection uses. It never overwrites a cost, except in
// replaceSiteElectricityCosts, which an operator asks for with its dates.

/**
 * Sessions read per call at most: a session over a rate change also reads its
 * meter readings, so a call stays short whatever the site holds. The caller
 * goes on after `next`.
 */
export const ELECTRICITY_COST_MAX_SESSIONS = 1000;

/**
 * Condition on charging_sessions: the sessions the revenue definition marks
 * cost missing (session-revenue.ts): a billed session (it has a final cost) in
 * the company currency, not an account session still unpaid and not a session
 * nobody can be billed for, that delivered
 * energy and has no electricity cost. The dashboard notice counts these, the
 * sessions list filter (`costMissing=true`) shows them and the recalculation
 * fills them, so the three agree. Sessions of conformance test stations are
 * not revenue, so never cost missing.
 */
export function sessionCostMissing(companyCurrency: string): SQL {
  return and(
    isNotNull(chargingSessions.finalCostCents),
    inCompanyCurrency(chargingSessions.currency, companyCurrency),
    isNull(chargingSessions.electricityCostCents),
    sql`coalesce(${chargingSessions.energyDeliveredWh}, 0) > 0`,
    inOperatorStation(chargingSessions.stationId),
    // Billed on account and not paid yet: not revenue, so not cost missing.
    sql`NOT (${chargingSessions.billingMode} IS NOT DISTINCT FROM 'account'
      AND ${chargingSessions.finalCostCents} > 0
      AND NOT EXISTS (SELECT 1 FROM payment_records pr WHERE pr.session_id = ${chargingSessions.id} AND ${sql.raw(standingPaymentSql('pr'))})
      AND NOT EXISTS (SELECT 1 FROM invoices inv
                      WHERE inv.id = ${chargingSessions.invoiceId} AND inv.status = 'paid'))`,
    // Nobody can be billed for it: not revenue either.
    sql`NOT ${nobodyToBillSql('charging_sessions')}`,
  ) as SQL;
}

/**
 * Sessions that happened at the site (site_id, kept when a station moves)
 * without an electricity cost (sessionCostMissing).
 */
export async function countSiteCostMissingSessions(
  siteId: string,
  companyCurrency: string,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(chargingSessions)
    .where(and(eq(chargingSessions.siteId, siteId), sessionCostMissing(companyCurrency)));
  return row?.n ?? 0;
}

/** The columns a cost is calculated from. */
const PRICED_COLUMNS = {
  id: chargingSessions.id,
  startedAt: chargingSessions.startedAt,
  endedAt: chargingSessions.endedAt,
  energyWh: chargingSessions.energyDeliveredWh,
  storedCents: chargingSessions.electricityCostCents,
};

interface PricedRow {
  id: string;
  startedAt: Date | null;
  endedAt: Date | null;
  energyWh: string | null;
}

/** Sessions calculated side by side: each may wait for two reads of its readings. */
const PRICED_AT_ONCE = 10;

/** The cost of each session in cents, null for one that cannot be calculated. */
async function priceSessions<T extends PricedRow>(
  rows: readonly T[],
  timezone: string,
  periods: ElectricityRatePeriod[],
  options: { readingsSince?: Date | null } = {},
): Promise<{ row: T; costCents: number | null }[]> {
  const priced: { row: T; costCents: number | null }[] = [];
  for (let i = 0; i < rows.length; i += PRICED_AT_ONCE) {
    priced.push(
      ...(await Promise.all(
        rows.slice(i, i + PRICED_AT_ONCE).map(async (row) => {
          if (row.endedAt == null) return { row, costCents: null };
          const session = {
            id: row.id,
            startedAt: row.startedAt,
            endedAt: row.endedAt,
            energyWh: Number(row.energyWh ?? 0),
            timezone,
          };
          const cost = await sessionElectricityCost(client, session, periods, options);
          return { row, costCents: cost.costCents };
        }),
      )),
    );
  }
  return priced;
}

/** Where the next call goes on; null when every session was read. */
function nextOf(rows: readonly { id: string }[], limit: number): string | null {
  return rows.length === limit ? (rows[rows.length - 1]?.id ?? null) : null;
}

export interface RecalculateElectricityCostResult {
  /** Sessions without an electricity cost before the call. */
  before: number;
  /** Sessions that got an electricity cost in this call. */
  updated: number;
  /** Sessions still without an electricity cost: not read yet, or no rate covers all of their energy. */
  remaining: number;
  next: string | null;
}

/**
 * Fills the electricity cost of the site's billed sessions that have none
 * (sessionCostMissing), from the site's current rate periods, each part of the
 * energy at the rate in force when it was delivered (site timezone). Never
 * overwrites a cost (the UPDATE is guarded by `electricity_cost_cents IS
 * NULL`), so a rerun or a concurrent call writes each cost once.
 */
export async function recalculateSiteElectricityCost(
  siteId: string,
  options: { companyCurrency: string; after?: string | undefined; maxSessions?: number },
): Promise<RecalculateElectricityCostResult> {
  const limit = options.maxSessions ?? ELECTRICITY_COST_MAX_SESSIONS;
  const before = await countSiteCostMissingSessions(siteId, options.companyCurrency);
  if (before === 0) return { before, updated: 0, remaining: 0, next: null };

  // The operator may have just edited the rates: read them without the cache.
  const [periods, [site]] = await Promise.all([
    loadElectricityRatePeriodsForSite(siteId),
    db.select({ timezone: sites.timezone }).from(sites).where(eq(sites.id, siteId)),
  ]);
  if (periods.length === 0 || site == null) {
    return { before, updated: 0, remaining: before, next: null };
  }

  const rows = await db
    .select(PRICED_COLUMNS)
    .from(chargingSessions)
    .where(
      and(
        eq(chargingSessions.siteId, siteId),
        sessionCostMissing(options.companyCurrency),
        isNotNull(chargingSessions.endedAt),
        options.after != null ? gt(chargingSessions.id, options.after) : undefined,
      ),
    )
    .orderBy(asc(chargingSessions.id))
    .limit(limit);
  const costs = (await priceSessions(rows, site.timezone, periods)).flatMap(({ row, costCents }) =>
    costCents == null ? [] : [sql`(${row.id}::text, ${costCents}::integer)`],
  );
  let updated = 0;
  if (costs.length > 0) {
    const written = await db.execute(sql`
      UPDATE charging_sessions cs
      SET electricity_cost_cents = v.cost, updated_at = now()
      FROM (VALUES ${sql.join(costs, sql`, `)}) AS v(id, cost)
      WHERE cs.id = v.id AND cs.electricity_cost_cents IS NULL
      RETURNING cs.id
    `);
    updated = written.length;
  }
  const remaining = await countSiteCostMissingSessions(siteId, options.companyCurrency);
  return { before, updated, remaining, next: nextOf(rows, limit) };
}

export interface ElectricityCostPeriod {
  /** Instants of whole days in the site timezone, `until` exclusive. */
  since: Date;
  until: Date;
}

/** Ended sessions of the site, started in the period, whose stored cost can be replaced. */
function sessionCostStored(
  siteId: string,
  companyCurrency: string,
  period: ElectricityCostPeriod,
): SQL {
  return and(
    eq(chargingSessions.siteId, siteId),
    isNotNull(chargingSessions.electricityCostCents),
    isNotNull(chargingSessions.endedAt),
    inCompanyCurrency(chargingSessions.currency, companyCurrency),
    inOperatorStation(chargingSessions.stationId),
    gte(chargingSessions.startedAt, period.since),
    lt(chargingSessions.startedAt, period.until),
  ) as SQL;
}

/** How many stored costs replaceSiteElectricityCosts looks at. */
export async function countStoredElectricityCosts(
  siteId: string,
  companyCurrency: string,
  period: ElectricityCostPeriod,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(chargingSessions)
    .where(sessionCostStored(siteId, companyCurrency, period));
  return row?.n ?? 0;
}

export type ElectricityCostTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** From when on every meter reading is still stored; null: they are kept forever. */
async function meterReadingsKeptSince(): Promise<Date | null> {
  const key = 'logs.meterValues.retentionDays';
  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, key));
  const days = effectiveRetentionDays(key, row?.value);
  return days > 0 ? new Date(Date.now() - days * 86_400_000) : null;
}

export interface ReplaceElectricityCostResult {
  /** Stored costs that changed. */
  replaced: number;
  /** Costs left as they were because they cannot be calculated again: no rate or no readings. */
  kept: number;
  /** The sum of the replaced costs before and after, in cents. */
  centsBefore: number;
  centsAfter: number;
  /** Where the next call goes on; null when every session of the period was read. */
  next: string | null;
}

/**
 * Replaces stored electricity costs with the same calculation at the site's
 * current rates. Writes `electricity_cost_cents` and nothing else, and only
 * where it still holds the value that was read, so a repeat or a concurrent
 * call changes nothing twice. A session that cannot be calculated again keeps
 * its cost: no rate covers it, or the rate changed during it and some of its
 * readings may be gone (it started before the reading retention, or none is
 * left). `audit` runs in the transaction of the change: both are stored or
 * neither.
 */
export async function replaceSiteElectricityCosts(
  siteId: string,
  options: {
    companyCurrency: string;
    period: ElectricityCostPeriod;
    after?: string | undefined;
    maxSessions?: number;
    audit: (tx: ElectricityCostTransaction, result: ReplaceElectricityCostResult) => Promise<void>;
  },
): Promise<ReplaceElectricityCostResult> {
  const limit = options.maxSessions ?? ELECTRICITY_COST_MAX_SESSIONS;
  const [periods, readingsSince, [site], rows] = await Promise.all([
    loadElectricityRatePeriodsForSite(siteId),
    meterReadingsKeptSince(),
    db.select({ timezone: sites.timezone }).from(sites).where(eq(sites.id, siteId)),
    db
      .select(PRICED_COLUMNS)
      .from(chargingSessions)
      .where(
        and(
          sessionCostStored(siteId, options.companyCurrency, options.period),
          options.after != null ? gt(chargingSessions.id, options.after) : undefined,
        ),
      )
      .orderBy(asc(chargingSessions.id))
      .limit(limit),
  ]);

  if (site == null) return { replaced: 0, kept: 0, centsBefore: 0, centsAfter: 0, next: null };
  const priced = await priceSessions(rows, site.timezone, periods, { readingsSince });
  const kept = priced.filter((p) => p.costCents == null).length;
  const changes = priced.flatMap(({ row, costCents }) =>
    costCents == null || costCents === row.storedCents
      ? []
      : [sql`(${row.id}::text, ${row.storedCents}::integer, ${costCents}::integer)`],
  );
  const next = nextOf(rows, limit);
  if (changes.length === 0) return { replaced: 0, kept, centsBefore: 0, centsAfter: 0, next };
  return db.transaction(async (tx) => {
    const written = (await tx.execute(sql`
      UPDATE charging_sessions cs
      SET electricity_cost_cents = v.cost
      FROM (VALUES ${sql.join(changes, sql`, `)}) AS v(id, stored, cost)
      WHERE cs.id = v.id AND cs.electricity_cost_cents = v.stored
      RETURNING v.stored, v.cost
    `)) as unknown as { stored: number; cost: number }[];
    const result = {
      replaced: written.length,
      kept,
      centsBefore: written.reduce((sum, r) => sum + r.stored, 0),
      centsAfter: written.reduce((sum, r) => sum + r.cost, 0),
      next,
    };
    if (result.replaced > 0) {
      await options.audit(tx, result);
      // The audit writer logs a failed insert and returns; the transaction is broken then,
      // and this statement throws, so the change is rolled back and the caller told.
      await tx.execute(sql`SELECT 1`);
    }
    return result;
  });
}
