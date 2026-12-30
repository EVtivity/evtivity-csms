// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The finance figures of the Dashboard (GitHub discussion 80, D11, D14, D15): invoiced,
// received, outstanding and overdue money, revenue per month or billing period, open
// invoices by age, payments with money still to assign, and the refund history. Read only.
//
// Money sums count only rows in the company currency; the refund list shows each row in its own currency. Payment state and outstanding amounts come from
// the SQL mirror of `invoicePaymentState` (`invoiceOutstandingCentsSql`,
// `invoicePaymentStateSql`), never from a second rule. A reversed payment counts nowhere:
// a reversal records that the money never arrived.

import { AGE_BUCKETS, type AgeBucket } from '@evtivity/lib/finance-lists';
import { standingPaymentSql } from '@evtivity/database';
import { and, count, eq, gt, gte, inArray, isNotNull, lt, sql, type SQL } from 'drizzle-orm';
import {
  db,
  drivers,
  fleets,
  invoiceOutstandingCentsSql,
  invoicePaymentStateSql,
  invoiceRecipientNameSql,
  invoices,
  operatorStationIdSql,
} from '@evtivity/database';
import { inCompanyCurrency } from './company-currency.js';

export { AGE_BUCKETS, type AgeBucket };

/** An instant range: `since` inclusive, `until` exclusive; a missing end is open. */
export interface FinanceRange {
  since?: Date | undefined;
  until?: Date | undefined;
}

export interface InvoicedTotals {
  /** Invoices minus credit notes. */
  netCents: number;
  taxCents: number;
  grossCents: number;
}

export interface FinanceSummary {
  currency: string;
  /** Invoices (kind invoice) issued in the range, every status but draft and void. */
  issuedCount: number;
  /** Invoices minus credit notes issued in the range. */
  invoiced: InvoicedTotals;
  /** Credit notes issued in the range; `grossCents` is positive. */
  creditNotes: { count: number; grossCents: number };
  /**
   * Money on the payment ledger. `totalCents` is what arrived in the range (payment date,
   * `arrivedCents`) less the recorded refunds made in the range (`refundedCents`), so a
   * refund never changes the period of its payment; it can be negative. A reversed payment
   * and its refunds count nowhere. The rest says where the money that arrived in the range
   * is now: the active allocations, the unallocated credit of recorded payments and the
   * provider money a credit note released and its re-bill has not taken yet (`heldCents`,
   * never assignable).
   */
  received: {
    arrivedCents: number;
    refundedCents: number;
    totalCents: number;
    allocatedCents: number;
    unallocatedCents: number;
    heldCents: number;
    /** Payments of the range in another currency: in no amount here. */
    otherCurrencyCount: number;
  };
  /** Position now over every period: what open invoices still owe. */
  outstandingCents: number;
  /** Position now: the overdue part of `outstandingCents` and its invoice count. */
  overdue: { cents: number; count: number };
  /** Position now: invoices with money outstanding (unpaid, partially paid or overdue). */
  unpaidCount: number;
  /** Position now: the open invoices in another currency, by currency: in no amount here. */
  otherCurrencies: Array<{ currency: string; openCount: number; overdueCount: number }>;
  /**
   * Position now: invoices in the payment state partially_paid (part paid, not past due)
   * and what they still owe. A partly paid invoice past its due date counts as overdue.
   */
  partiallyPaid: { count: number; cents: number };
  /** Refunds made in the range; null without payments:read. */
  refunds: FinanceRefundTotals | null;
  /**
   * Position now: ended sessions billed on account to a fleet that no invoice holds yet,
   * tax included, before a fleet discount; null without payments:read.
   */
  notInvoiced: { cents: number; count: number } | null;
}

export interface FinanceRefundTotals {
  /** Succeeded provider refunds of card payments (`payment_records.provider_refunds`). */
  providerCents: number;
  providerCount: number;
  /** Refunds of unallocated money recorded on the ledger (`received_payments`). */
  recordedCents: number;
  recordedCount: number;
}

/** Postgres sums and counts can arrive as strings (bigint, numeric); null is 0. */
export function toCents(value: unknown): number {
  if (value == null) return 0;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) throw new Error(`Not a number: ${JSON.stringify(value)}`);
  return n;
}

const sumOf = (expr: SQL): SQL<number> =>
  sql<number>`COALESCE(SUM(${expr}), 0)::bigint`.mapWith(toCents);

/** Invoices that count as issued money: everything but drafts and void invoices. */
const ISSUED_STATUSES = ['issued', 'paid', 'credited'] as const;

function issuedRange(range: FinanceRange): SQL[] {
  const conditions: SQL[] = [isNotNull(invoices.issuedAt)];
  if (range.since != null) conditions.push(gte(invoices.issuedAt, range.since));
  if (range.until != null) conditions.push(lt(invoices.issuedAt, range.until));
  return conditions;
}

function instantRangeSql(column: SQL, range: FinanceRange): SQL {
  const parts: SQL[] = [sql`TRUE`];
  if (range.since != null) parts.push(sql`${column} >= ${range.since.toISOString()}::timestamptz`);
  if (range.until != null) parts.push(sql`${column} < ${range.until.toISOString()}::timestamptz`);
  return sql.join(parts, sql` AND `);
}

/** Invoiced totals: invoices plus credit notes (whose amounts are negative). */
export function combineInvoiced(
  invoiceRow: { netCents: number; taxCents: number; grossCents: number },
  creditRow: { netCents: number; taxCents: number; grossCents: number },
): InvoicedTotals {
  return {
    netCents: invoiceRow.netCents + creditRow.netCents,
    taxCents: invoiceRow.taxCents + creditRow.taxCents,
    grossCents: invoiceRow.grossCents + creditRow.grossCents,
  };
}

async function invoicedIn(range: FinanceRange, currency: string) {
  const rows = await db
    .select({
      kind: invoices.kind,
      count: count(),
      netCents: sumOf(sql`${invoices.subtotalCents}`),
      taxCents: sumOf(sql`${invoices.taxCents}`),
      grossCents: sumOf(sql`${invoices.totalCents}`),
    })
    .from(invoices)
    .where(
      and(
        inArray(invoices.status, [...ISSUED_STATUSES]),
        inCompanyCurrency(invoices.currency, currency),
        ...issuedRange(range),
      ),
    )
    .groupBy(invoices.kind);
  const zero = { count: 0, netCents: 0, taxCents: 0, grossCents: 0 };
  const invoiceRow = rows.find((r) => r.kind === 'invoice') ?? zero;
  const creditRow = rows.find((r) => r.kind === 'credit_note') ?? zero;
  return {
    issuedCount: invoiceRow.count,
    invoiced: combineInvoiced(invoiceRow, creditRow),
    creditNotes: { count: creditRow.count, grossCents: -creditRow.grossCents },
  };
}

async function positionNow(now: Date, currency: string) {
  const outstanding = invoiceOutstandingCentsSql();
  const state = invoicePaymentStateSql(now);
  const rowCurrency = sql<string>`upper(${invoices.currency})`;
  const rows = await db
    .select({
      currency: rowCurrency,
      outstandingCents: sumOf(outstanding),
      overdueCents: sumOf(sql`CASE WHEN ${state} = 'overdue' THEN ${outstanding} ELSE 0 END`),
      overdueCount: sql<number>`COUNT(*) FILTER (WHERE ${state} = 'overdue')`.mapWith(toCents),
      unpaidCount: sql<number>`COUNT(*) FILTER (WHERE ${outstanding} > 0)`.mapWith(toCents),
      partiallyPaidCents: sumOf(
        sql`CASE WHEN ${state} = 'partially_paid' THEN ${outstanding} ELSE 0 END`,
      ),
      partiallyPaidCount: sql<number>`COUNT(*) FILTER (WHERE ${state} = 'partially_paid')`.mapWith(
        toCents,
      ),
    })
    .from(invoices)
    .where(eq(invoices.status, 'issued'))
    .groupBy(rowCurrency)
    .orderBy(rowCurrency);
  const row = rows.find((r) => r.currency === currency);
  return {
    outstandingCents: row?.outstandingCents ?? 0,
    overdue: { cents: row?.overdueCents ?? 0, count: row?.overdueCount ?? 0 },
    unpaidCount: row?.unpaidCount ?? 0,
    otherCurrencies: rows
      .filter((r) => r.currency !== currency && r.unpaidCount > 0)
      .map((r) => ({
        currency: r.currency,
        openCount: r.unpaidCount,
        overdueCount: r.overdueCount,
      })),
    partiallyPaid: {
      count: row?.partiallyPaidCount ?? 0,
      cents: row?.partiallyPaidCents ?? 0,
    },
  };
}

/** The SQL sum of a payment's active allocations, for a payment aliased `rp`. */
export const RP_ALLOCATED = sql`COALESCE((SELECT SUM(rpa.amount_cents) FROM received_payment_allocations rpa
  WHERE rpa.payment_id = rp.id AND rpa.released_at IS NULL), 0)`;

/** The recorded refunds that count: each one a row, those of a reversed payment left out. */
const RECORDED_REFUNDS = sql`received_payment_refunds rpr
    JOIN received_payments rp ON rp.id = rpr.payment_id AND rp.reversed_at IS NULL`;

async function recordedRefundsIn(range: FinanceRange, currency: string) {
  const rows = await db.execute<{ cents: unknown; n: unknown }>(sql`
    SELECT COALESCE(SUM(rpr.amount_cents), 0)::bigint AS cents, COUNT(*) AS n
    FROM ${RECORDED_REFUNDS}
    WHERE ${inCompanyCurrency(sql`rp.currency`, currency)}
      AND ${instantRangeSql(sql`rpr.refunded_at`, range)}`);
  return { cents: toCents(rows[0]?.cents), count: toCents(rows[0]?.n) };
}

async function receivedIn(range: FinanceRange, currency: string, refundedCents: number) {
  const own = inCompanyCurrency(sql`rp.currency`, currency);
  const rows = await db.execute<{
    arrived: unknown;
    allocated: unknown;
    held: unknown;
    unallocated: unknown;
    other_currency: unknown;
  }>(sql`
    SELECT COALESCE(SUM(rp.amount_cents) FILTER (WHERE ${own}), 0)::bigint AS arrived,
      COALESCE(SUM(${RP_ALLOCATED}) FILTER (WHERE ${own}), 0)::bigint AS allocated,
      COALESCE(SUM(${RP_REMAINDER}) FILTER (WHERE ${own} AND rp.method = 'provider'), 0)::bigint AS held,
      COALESCE(SUM(${RP_REMAINDER}) FILTER (WHERE ${own} AND rp.method <> 'provider'), 0)::bigint AS unallocated,
      COUNT(*) FILTER (WHERE NOT ${own}) AS other_currency
    FROM received_payments rp
    WHERE rp.reversed_at IS NULL
      AND ${instantRangeSql(sql`rp.received_at`, range)}`);
  const arrivedCents = toCents(rows[0]?.arrived);
  return {
    arrivedCents,
    refundedCents,
    totalCents: arrivedCents - refundedCents,
    allocatedCents: toCents(rows[0]?.allocated),
    unallocatedCents: toCents(rows[0]?.unallocated),
    heldCents: toCents(rows[0]?.held),
    otherCurrencyCount: toCents(rows[0]?.other_currency),
  };
}

/** A provider refund's date: when it settled, else when it was requested. */
const PROVIDER_REFUND_AT = sql`COALESCE(r.entry->>'settledAt', r.entry->>'requestedAt')::timestamptz`;

/**
 * Few payments have refunds. Without this filter PostgreSQL expects 100 of each payment and
 * spends more than a second on compiling the query (JIT), most of the Payments page's wait.
 */
const HAS_PROVIDER_REFUNDS = sql`pr.provider_refunds <> '[]'::jsonb`;

async function providerRefundsIn(range: FinanceRange, currency: string) {
  const provider = await db.execute<{ cents: unknown; n: unknown }>(sql`
    SELECT COALESCE(SUM((r.entry->>'amountCents')::bigint), 0)::bigint AS cents, COUNT(*) AS n
    FROM payment_records pr
    CROSS JOIN LATERAL jsonb_array_elements(pr.provider_refunds) AS r(entry)
    WHERE ${HAS_PROVIDER_REFUNDS} AND r.entry->>'state' = 'succeeded'
      AND ${inCompanyCurrency(sql`pr.currency`, currency)}
      AND ${instantRangeSql(PROVIDER_REFUND_AT, range)}`);
  return { cents: toCents(provider[0]?.cents), count: toCents(provider[0]?.n) };
}

/** Ended account sessions with a cost that no invoice holds yet (as the fleet's own open amount). */
async function notInvoicedNow(currency: string): Promise<{ cents: number; count: number }> {
  const rows = await db.execute<{ cents: unknown; n: unknown }>(sql`
    SELECT COALESCE(SUM(cs.final_cost_cents), 0)::bigint AS cents, COUNT(*) AS n
    FROM charging_sessions cs
    WHERE cs.billing_mode = 'account' AND cs.status <> 'active' AND cs.invoice_id IS NULL
      AND cs.final_cost_cents > 0
      AND ${inCompanyCurrency(sql`cs.currency`, currency)}
      AND ${sql.raw(operatorStationIdSql('cs.station_id'))}
      AND NOT EXISTS (SELECT 1 FROM payment_records pr WHERE pr.session_id = cs.id AND ${sql.raw(standingPaymentSql('pr'))})`);
  return { cents: toCents(rows[0]?.cents), count: toCents(rows[0]?.n) };
}

export interface FinanceSummaryInput {
  range: FinanceRange;
  now: Date;
  currency: string;
  /** The caller holds payments:read: refunds and the sessions not invoiced yet, else null. */
  includeRefunds: boolean;
}

export async function financeSummary(input: FinanceSummaryInput): Promise<FinanceSummary> {
  const { range, now, currency } = input;
  const recorded = await recordedRefundsIn(range, currency);
  const [issued, position, received, provider, notInvoiced] = await Promise.all([
    invoicedIn(range, currency),
    positionNow(now, currency),
    receivedIn(range, currency, recorded.cents),
    input.includeRefunds ? providerRefundsIn(range, currency) : Promise.resolve(null),
    input.includeRefunds ? notInvoicedNow(currency) : Promise.resolve(null),
  ]);
  const refunds: FinanceRefundTotals | null =
    provider == null
      ? null
      : {
          providerCents: provider.cents,
          providerCount: provider.count,
          recordedCents: recorded.cents,
          recordedCount: recorded.count,
        };
  return { currency, ...issued, received, ...position, refunds, notInvoiced };
}

// --- Revenue per month or billing period ---

export interface RevenueRow {
  /** `YYYY-MM` for a month; `YYYY-MM-DD..YYYY-MM-DD` for a billing period. */
  key: string;
  periodStart: string | null;
  periodEnd: string | null;
  netCents: number;
  taxCents: number;
  grossCents: number;
  creditedCents: number;
  receivedCents: number;
}

/** Revenue rows stay bounded: at most five years of months or billing periods. */
export const MAX_REVENUE_MONTHS = 60;

/** How many calendar months the days `from` to `to` touch (`YYYY-MM-DD`). */
export function monthsSpanned(from: string, to: string): number {
  const months = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
  return months(to) - months(from) + 1;
}

/** The first day of the month `back` months before the month of `date`. */
export function monthStartBefore(date: string, back: number): string {
  const total = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 - back;
  const year = Math.floor(total / 12);
  return `${String(year)}-${String((total % 12) + 1).padStart(2, '0')}-01`;
}

/** Every month (`YYYY-MM`) from the month of `fromDate` to the month of `toDate`. */
export function monthKeys(fromDate: string, toDate: string): string[] {
  const keys: string[] = [];
  let year = Number(fromDate.slice(0, 4));
  let month = Number(fromDate.slice(5, 7));
  const endYear = Number(toDate.slice(0, 4));
  const endMonth = Number(toDate.slice(5, 7));
  while (year < endYear || (year === endYear && month <= endMonth)) {
    keys.push(`${String(year)}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return keys;
}

type IssuedBucket = {
  key: string;
  kind: string;
  net: unknown;
  tax: unknown;
  gross: unknown;
};

/** Folds invoice and credit note sums and received money into one row per key. */
export function foldRevenue(
  keys: readonly string[],
  issued: readonly IssuedBucket[],
  received: ReadonlyArray<{ key: string; cents: unknown }>,
  periodOf: (key: string) => { periodStart: string | null; periodEnd: string | null },
): RevenueRow[] {
  const rows = new Map<string, RevenueRow>();
  for (const key of keys) {
    rows.set(key, {
      key,
      ...periodOf(key),
      netCents: 0,
      taxCents: 0,
      grossCents: 0,
      creditedCents: 0,
      receivedCents: 0,
    });
  }
  const rowOf = (key: string): RevenueRow | undefined => rows.get(key);
  for (const bucket of issued) {
    const row = rowOf(bucket.key);
    if (row == null) continue;
    row.netCents += toCents(bucket.net);
    row.taxCents += toCents(bucket.tax);
    row.grossCents += toCents(bucket.gross);
    if (bucket.kind === 'credit_note') row.creditedCents -= toCents(bucket.gross);
  }
  for (const bucket of received) {
    const row = rowOf(bucket.key);
    if (row != null) row.receivedCents += toCents(bucket.cents);
  }
  return [...rows.values()];
}

export interface RevenueInput {
  groupBy: 'month' | 'period';
  /** Calendar dates (YYYY-MM-DD, inclusive) in `timeZone`. */
  fromDate: string;
  toDate: string;
  /** The instant bounds of those dates. */
  since: Date;
  until: Date;
  timeZone: string;
  currency: string;
}

/**
 * Revenue per month (by issue date in the system timezone; received by payment date, less
 * the recorded refunds made in the month) or per billing period (fleet and member
 * invoices whose period overlaps the dates; received is the money allocated to that
 * period's invoices). Net, tax and gross are invoices minus credit notes.
 */
export async function financeRevenue(input: RevenueInput): Promise<RevenueRow[]> {
  return input.groupBy === 'month' ? revenueByMonth(input) : revenueByPeriod(input);
}

async function revenueByMonth(input: RevenueInput): Promise<RevenueRow[]> {
  const { timeZone, currency } = input;
  const range = { since: input.since, until: input.until };
  const monthOf = (column: SQL): SQL => sql`to_char(${column} AT TIME ZONE ${timeZone}, 'YYYY-MM')`;
  const issued = await db.execute<IssuedBucket>(sql`
    SELECT ${monthOf(sql`i.issued_at`)} AS key, i.kind,
      SUM(i.subtotal_cents)::bigint AS net, SUM(i.tax_cents)::bigint AS tax,
      SUM(i.total_cents)::bigint AS gross
    FROM invoices i
    WHERE i.status IN ('issued', 'paid', 'credited') AND i.issued_at IS NOT NULL
      AND ${inCompanyCurrency(sql`i.currency`, currency)}
      AND ${instantRangeSql(sql`i.issued_at`, range)}
    GROUP BY 1, 2`);
  const received = await db.execute<{ key: string; cents: unknown }>(sql`
    SELECT ${monthOf(sql`rp.received_at`)} AS key, SUM(rp.amount_cents)::bigint AS cents
    FROM received_payments rp
    WHERE rp.reversed_at IS NULL
      AND ${inCompanyCurrency(sql`rp.currency`, currency)}
      AND ${instantRangeSql(sql`rp.received_at`, range)}
    GROUP BY 1
    UNION ALL
    SELECT ${monthOf(sql`rpr.refunded_at`)} AS key, -SUM(rpr.amount_cents)::bigint AS cents
    FROM ${RECORDED_REFUNDS}
    WHERE ${inCompanyCurrency(sql`rp.currency`, currency)}
      AND ${instantRangeSql(sql`rpr.refunded_at`, range)}
    GROUP BY 1`);
  return foldRevenue(monthKeys(input.fromDate, input.toDate), [...issued], [...received], () => ({
    periodStart: null,
    periodEnd: null,
  }));
}

async function revenueByPeriod(input: RevenueInput): Promise<RevenueRow[]> {
  const { currency } = input;
  const periodKey = sql`(i.period_start::text || '..' || i.period_end::text)`;
  const overlap = sql`i.period_start IS NOT NULL AND i.period_start <= ${input.toDate}::date
    AND i.period_end >= ${input.fromDate}::date`;
  const issued = await db.execute<IssuedBucket>(sql`
    SELECT ${periodKey} AS key, i.kind,
      SUM(i.subtotal_cents)::bigint AS net, SUM(i.tax_cents)::bigint AS tax,
      SUM(i.total_cents)::bigint AS gross
    FROM invoices i
    WHERE i.status IN ('issued', 'paid', 'credited') AND ${overlap}
      AND ${inCompanyCurrency(sql`i.currency`, currency)}
    GROUP BY 1, 2`);
  const received = await db.execute<{ key: string; cents: unknown }>(sql`
    SELECT ${periodKey} AS key, SUM(rpa.amount_cents)::bigint AS cents
    FROM received_payment_allocations rpa
    JOIN received_payments rp ON rp.id = rpa.payment_id
    JOIN invoices i ON i.id = rpa.invoice_id
    WHERE rpa.released_at IS NULL AND rp.reversed_at IS NULL AND ${overlap}
      AND ${inCompanyCurrency(sql`i.currency`, currency)}
    GROUP BY 1`);
  const keys = [...new Set(issued.map((r) => r.key))].sort();
  return foldRevenue(keys, [...issued], [...received], (key) => {
    const [periodStart, periodEnd] = key.split('..');
    return { periodStart: periodStart ?? null, periodEnd: periodEnd ?? null };
  });
}

// --- Outstanding by age (D14) ---

const DAY_MS = 24 * 3600_000;

/**
 * The age bucket of an open invoice at `now`. Not due while `now` is at or before the due
 * date (or there is none), matching `invoicePaymentState`: overdue starts the instant after
 * `due_at`. 1 to 30 days covers up to and including `due_at + 30 days`, and so on.
 */
export function ageBucketOf(dueAt: Date | null, now: Date): AgeBucket {
  if (dueAt == null) return 'notDue';
  const late = now.getTime() - dueAt.getTime();
  if (late <= 0) return 'notDue';
  if (late <= 30 * DAY_MS) return 'days1To30';
  if (late <= 60 * DAY_MS) return 'days31To60';
  if (late <= 90 * DAY_MS) return 'days61To90';
  return 'over90';
}

export interface OutstandingByAge {
  currency: string;
  buckets: Array<{ bucket: AgeBucket; cents: number; count: number }>;
  totalCents: number;
  totalCount: number;
  /** Who owes the most now, every open invoice of a customer added up. */
  customers: OutstandingCustomer[];
}

export interface OutstandingCustomer {
  /** The fleet of a fleet invoice, else the driver (member invoices included). */
  driverId: string | null;
  fleetId: string | null;
  name: string | null;
  cents: number;
  count: number;
}

/** How many customers `outstandingByAge` names. */
const OUTSTANDING_CUSTOMERS = 5;

/** The SQL form of `ageBucketOf` for invoices whose state is overdue. */
function ageBucketSql(now: Date): SQL<AgeBucket> {
  const at = sql`${now.toISOString()}::timestamptz`;
  const state = invoicePaymentStateSql(now);
  return sql<AgeBucket>`(CASE
    WHEN ${state} <> 'overdue' THEN 'notDue'
    WHEN ${at} <= ${invoices.dueAt} + interval '30 days' THEN 'days1To30'
    WHEN ${at} <= ${invoices.dueAt} + interval '60 days' THEN 'days31To60'
    WHEN ${at} <= ${invoices.dueAt} + interval '90 days' THEN 'days61To90'
    ELSE 'over90'
  END)`;
}

/** Folds bucket rows into every bucket in order, empty ones at 0. */
export function foldAgeBuckets(
  rows: ReadonlyArray<{ bucket: string; cents: number; count: number }>,
): Pick<OutstandingByAge, 'buckets' | 'totalCents' | 'totalCount'> {
  const buckets = AGE_BUCKETS.map((bucket) => {
    const row = rows.find((r) => r.bucket === bucket);
    return { bucket, cents: row?.cents ?? 0, count: row?.count ?? 0 };
  });
  return {
    buckets,
    totalCents: buckets.reduce((sum, b) => sum + b.cents, 0),
    totalCount: buckets.reduce((sum, b) => sum + b.count, 0),
  };
}

/** Open invoices (money outstanding) of every period by how long they are past due. */
export async function outstandingByAge(input: {
  now: Date;
  currency: string;
}): Promise<OutstandingByAge> {
  const outstanding = invoiceOutstandingCentsSql();
  const bucket = ageBucketSql(input.now);
  const open = and(
    eq(invoices.status, 'issued'),
    inCompanyCurrency(invoices.currency, input.currency),
    gt(outstanding, 0),
  );
  const rows = await db
    .select({ bucket, cents: sumOf(outstanding), count: count() })
    .from(invoices)
    .where(open)
    .groupBy(sql`1`);
  // A fleet invoice is owed by the fleet; a member or driver invoice by its driver.
  const customers = await db
    .select({
      driverId: sql<string | null>`CASE WHEN ${invoices.fleetId} IS NULL OR ${invoices.memberBilled}
        THEN ${invoices.driverId} END`,
      fleetId: sql<
        string | null
      >`CASE WHEN NOT ${invoices.memberBilled} THEN ${invoices.fleetId} END`,
      name: sql<string | null>`max(${invoiceRecipientNameSql})`,
      cents: sumOf(outstanding),
      count: count(),
    })
    .from(invoices)
    .leftJoin(fleets, eq(fleets.id, invoices.fleetId))
    .leftJoin(drivers, eq(drivers.id, invoices.driverId))
    .where(open)
    .groupBy(sql`1`, sql`2`)
    .orderBy(sql`4 DESC`, sql`3`)
    .limit(OUTSTANDING_CUSTOMERS);
  return { currency: input.currency, ...foldAgeBuckets(rows), customers };
}

// --- Payments to assign (D14) ---

export interface PaymentToAssign {
  id: string;
  currency: string;
  amountCents: number;
  remainderCents: number;
  receivedAt: Date;
  method: string;
  reference: string | null;
  payerDriverId: string | null;
  payerFleetId: string | null;
  payerName: string | null;
}

export interface PaymentsToAssign {
  currency: string;
  data: PaymentToAssign[];
  total: number;
  totalUnassignedCents: number;
  /** Payments in another currency with money to assign: not in the list or its total. */
  otherCurrencyCount: number;
}

/**
 * A payment's unallocated money: amount less the recorded refund and the active allocations.
 * For a `provider` payment it is held for the re-bill of its sessions, never credit to assign.
 */
export const RP_REMAINDER = sql`(rp.amount_cents - rp.refunded_cents - ${RP_ALLOCATED})`;

/**
 * Recorded payments in the company currency, not reversed, with unallocated money
 * (amount less the recorded refund and the active allocations), newest first. Provider
 * payments are left out: their money is never assignable by people.
 */
export async function paymentsToAssign(input: {
  currency: string;
  page: number;
  limit: number;
}): Promise<PaymentsToAssign> {
  const open = sql`rp.reversed_at IS NULL AND rp.method <> 'provider' AND ${RP_REMAINDER} > 0`;
  const own = inCompanyCurrency(sql`rp.currency`, input.currency);
  const where = sql`${open} AND ${own}`;
  const totals = await db.execute<{ n: unknown; cents: unknown; other: unknown }>(sql`
    SELECT COUNT(*) FILTER (WHERE ${own}) AS n,
      COALESCE(SUM(${RP_REMAINDER}) FILTER (WHERE ${own}), 0)::bigint AS cents,
      COUNT(*) FILTER (WHERE NOT ${own}) AS other
    FROM received_payments rp WHERE ${open}`);
  const rows = await db.execute<{
    id: string;
    currency: string;
    amount_cents: number;
    remainder: unknown;
    received_at: Date | string;
    method: string;
    reference: string | null;
    payer_driver_id: string | null;
    payer_fleet_id: string | null;
    payer_name: string | null;
  }>(sql`
    SELECT rp.id, upper(rp.currency) AS currency, rp.amount_cents, ${RP_REMAINDER} AS remainder,
      rp.received_at, rp.method, rp.reference, rp.payer_driver_id, rp.payer_fleet_id,
      COALESCE(f.name, NULLIF(trim(d.first_name || ' ' || d.last_name), '')) AS payer_name
    FROM received_payments rp
    LEFT JOIN drivers d ON d.id = rp.payer_driver_id
    LEFT JOIN fleets f ON f.id = rp.payer_fleet_id
    WHERE ${where}
    ORDER BY rp.received_at DESC, rp.id DESC
    LIMIT ${input.limit} OFFSET ${(input.page - 1) * input.limit}`);
  return {
    currency: input.currency,
    total: toCents(totals[0]?.n),
    totalUnassignedCents: toCents(totals[0]?.cents),
    otherCurrencyCount: toCents(totals[0]?.other),
    data: rows.map((r) => ({
      id: r.id,
      currency: r.currency,
      amountCents: toCents(r.amount_cents),
      remainderCents: toCents(r.remainder),
      receivedAt: new Date(r.received_at),
      method: r.method,
      reference: r.reference,
      payerDriverId: r.payer_driver_id,
      payerFleetId: r.payer_fleet_id,
      payerName: r.payer_name,
    })),
  };
}

// --- Refund history (D15) ---

export const REFUND_SOURCES = ['provider', 'recorded'] as const;
export type RefundSource = (typeof REFUND_SOURCES)[number];

export interface RefundRow {
  /** `provider:<payment record id>:<provider refund id>` or `recorded:<refund row id>`. */
  id: string;
  source: RefundSource;
  refundedAt: Date;
  amountCents: number;
  currency: string;
  /** Provider refunds: pending, succeeded or failed. Recorded refunds: succeeded. */
  state: 'pending' | 'succeeded' | 'failed';
  /** Payment provider of a provider refund; null for a recorded refund. */
  provider: string | null;
  /** Ledger method of a recorded refund's payment; null for a provider refund. */
  method: string | null;
  reference: string | null;
  paymentRecordId: number | null;
  sessionId: string | null;
  reservationId: string | null;
  receivedPaymentId: string | null;
  invoiceId: string | null;
  driverId: string | null;
}

export interface RefundListInput {
  range: FinanceRange;
  source?: RefundSource | undefined;
  /** Only the provider refunds of the sessions and fees on this invoice. */
  invoiceId?: string | undefined;
  page: number;
  limit: number;
}

/**
 * The refund rows as one SQL union (the single refund rule of D15): one row per provider
 * refund entry of a payment record, any state, and one per recorded refund of a received
 * payment (`received_payment_refunds`), reversed payments left out. Columns: id, source, refunded_at,
 * amount_cents, currency, state, provider, method, reference, payment_record_id,
 * session_id, reservation_id, received_payment_id, invoice_id, driver_id.
 */
export function refundRowsSql(input: {
  range: FinanceRange;
  source?: RefundSource | undefined;
  invoiceId?: string | undefined;
}): SQL {
  // Read through the session and invoice indexes; the caller still compares invoice_id.
  const ofInvoice =
    input.invoiceId == null
      ? sql``
      : sql`AND (pr.invoice_id = ${input.invoiceId} OR pr.session_id IN (
          SELECT li.session_id FROM invoice_line_items li WHERE li.invoice_id = ${input.invoiceId}))`;
  const providerPart = sql`
    SELECT 'provider:' || pr.id::text || ':' || (r.entry->>'refundId') AS id,
      'provider' AS source, ${PROVIDER_REFUND_AT} AS refunded_at,
      (r.entry->>'amountCents')::bigint AS amount_cents, upper(pr.currency) AS currency,
      r.entry->>'state' AS state, pr.provider AS provider,
      CASE WHEN pr.payment_source = 'prepaid' THEN 'prepaid' END AS method,
      -- The id of an amount refunded before v0.1.57 is made up.
      CASE WHEN r.entry->>'kind' IS NULL THEN r.entry->>'refundId' END AS reference, pr.id AS payment_record_id, pr.session_id,
      pr.reservation_id, NULL::text AS received_payment_id,
      -- The invoice the session is on now; after a credit note without a new one, the last it was on.
      COALESCE(pr.invoice_id,
        (SELECT ics.invoice_id FROM charging_sessions ics WHERE ics.id = pr.session_id),
        (SELECT ili.invoice_id FROM invoice_line_items ili
          JOIN invoices iv ON iv.id = ili.invoice_id
          WHERE ili.session_id = pr.session_id AND iv.kind = 'invoice'
          ORDER BY iv.issued_at DESC NULLS LAST, iv.id DESC LIMIT 1)) AS invoice_id,
      pr.driver_id, NULL::text AS payer_fleet_id, NULL::text AS payment_reference
    FROM payment_records pr
    CROSS JOIN LATERAL jsonb_array_elements(pr.provider_refunds) AS r(entry)
    WHERE ${HAS_PROVIDER_REFUNDS} AND ${instantRangeSql(PROVIDER_REFUND_AT, input.range)} ${ofInvoice}`;
  const recordedPart = sql`
    SELECT 'recorded:' || rpr.id::text AS id, 'recorded' AS source, rpr.refunded_at,
      rpr.amount_cents::bigint AS amount_cents, upper(rp.currency) AS currency,
      'succeeded' AS state, NULL::text AS provider, rp.method::text AS method,
      rpr.reference::text AS reference, NULL::int AS payment_record_id,
      NULL::text AS session_id, NULL::text AS reservation_id, rp.id AS received_payment_id,
      NULL::text AS invoice_id, rp.payer_driver_id AS driver_id,
      rp.payer_fleet_id AS payer_fleet_id, rp.reference::text AS payment_reference
    FROM ${RECORDED_REFUNDS}
    WHERE ${instantRangeSql(sql`rpr.refunded_at`, input.range)}`;
  const parts: SQL[] = [];
  if (input.source !== 'recorded') parts.push(providerPart);
  if (input.source !== 'provider' && input.invoiceId == null) parts.push(recordedPart);
  return sql.join(parts, sql` UNION ALL `);
}

/**
 * Every refund, newest first: the provider refunds of card payments (one row per
 * `provider_refunds` entry, any state) and the refunds of unallocated money recorded on
 * the ledger (one row per refund; reversed payments left out). Each row keeps its own currency.
 */
export async function listRefunds(
  input: RefundListInput,
): Promise<{ data: RefundRow[]; total: number }> {
  const unioned = refundRowsSql(input);
  const where = input.invoiceId == null ? sql`` : sql`WHERE invoice_id = ${input.invoiceId}`;
  const totals = await db.execute<{ n: unknown }>(
    sql`SELECT COUNT(*) AS n FROM (${unioned}) AS refunds ${where}`,
  );
  const rows = await db.execute<{
    id: string;
    source: RefundSource;
    refunded_at: Date | string;
    amount_cents: unknown;
    currency: string;
    state: RefundRow['state'];
    provider: string | null;
    method: string | null;
    reference: string | null;
    payment_record_id: number | null;
    session_id: string | null;
    reservation_id: string | null;
    received_payment_id: string | null;
    invoice_id: string | null;
    driver_id: string | null;
  }>(sql`
    SELECT * FROM (${unioned}) AS refunds ${where}
    ORDER BY refunded_at DESC, id DESC
    LIMIT ${input.limit} OFFSET ${(input.page - 1) * input.limit}`);
  return {
    total: toCents(totals[0]?.n),
    data: rows.map((r) => ({
      id: r.id,
      source: r.source,
      refundedAt: new Date(r.refunded_at),
      amountCents: toCents(r.amount_cents),
      currency: r.currency,
      state: r.state,
      provider: r.provider,
      method: r.method,
      reference: r.reference,
      paymentRecordId: r.payment_record_id == null ? null : toCents(r.payment_record_id),
      sessionId: r.session_id,
      reservationId: r.reservation_id,
      receivedPaymentId: r.received_payment_id,
      invoiceId: r.invoice_id,
      driverId: r.driver_id,
    })),
  };
}
