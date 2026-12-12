// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Payments page list (GitHub discussion 80, D13 and D15): every payment in one list.
// Ledger rows are the received payments (recorded money and provider payments that paid an
// invoice), provider rows the payment records of sessions, reservation fees and guest
// checkout, and refund rows the refund history of `refundRowsSql` (the one refund rule).
// Each row keeps its own currency; the list has no totals. Read only.

import { sql, type SQL } from 'drizzle-orm';
import { db } from '@evtivity/database';
import { RP_ALLOCATED, RP_REMAINDER, refundRowsSql, toCents } from './finance-summary.service.js';

export const FINANCE_PAYMENT_SOURCES = ['ledger', 'provider', 'refund'] as const;
export type FinancePaymentSource = (typeof FINANCE_PAYMENT_SOURCES)[number];

/** The state of a received payment from its allocations, refund and reversal. */
export const LEDGER_PAYMENT_STATUSES = [
  'held',
  'unallocated',
  'partially_allocated',
  'allocated',
  'refunded',
  'reversed',
] as const;
/** The status of a payment record (`payment_status`). */
export const PROVIDER_PAYMENT_STATUSES = [
  'pending',
  'pre_authorized',
  'captured',
  'partially_refunded',
  'refunded',
  'failed',
  'cancelled',
] as const;
/** The state of a refund row. */
export const REFUND_STATUSES = ['pending', 'succeeded', 'failed'] as const;

/** Every status value of the list, each source's values together. */
export const FINANCE_PAYMENT_STATUSES = [
  ...new Set([...LEDGER_PAYMENT_STATUSES, ...PROVIDER_PAYMENT_STATUSES, ...REFUND_STATUSES]),
] as [string, ...string[]];

export interface FinancePaymentRow {
  /** `ledger:<received payment>`, `provider:<payment record>` or `refund:<refund row id>`. */
  id: string;
  source: FinancePaymentSource;
  /** Received (ledger), created (provider) or refunded (refund). */
  occurredAt: Date;
  /** Positive; a refund row's amount is money paid back. */
  amountCents: number;
  currency: string;
  status: string;
  /** The ledger method; `provider` for payment records and their refunds. */
  method: string;
  reference: string | null;
  payerName: string | null;
  payerDriverId: string | null;
  payerFleetId: string | null;
  /** Ledger rows only. */
  allocatedCents: number | null;
  /** Ledger rows only: money still to assign (0 when reversed); held, not assignable, for a provider payment. */
  remainderCents: number | null;
  provider: string | null;
  paymentSource: string | null;
  receivedPaymentId: string | null;
  paymentRecordId: number | null;
  sessionId: string | null;
  reservationId: string | null;
  invoiceId: string | null;
}

export interface FinancePaymentFilters {
  source?: FinancePaymentSource | undefined;
  method?: string | undefined;
  status?: string | undefined;
  /** Inclusive instants on `occurredAt`. */
  from?: Date | undefined;
  to?: Date | undefined;
  /** Part of the payer name or the reference, ignoring case (already escaped for LIKE). */
  searchPattern?: string | undefined;
  /** Recorded ledger rows (not provider) that are not reversed and hold money to assign. */
  unassigned?: boolean | undefined;
}

export interface FinancePaymentListInput extends FinancePaymentFilters {
  page: number;
  limit: number;
  /** ORDER BY terms over the list alias `p` (`financePaymentListSort`). */
  orderBy: SQL[];
  /** Which payment records count (conformance stations left out), over unaliased `payment_records`. */
  providerScope: SQL;
}

const PAYER_DRIVER_NAME = sql`NULLIF(trim(concat_ws(' ', d.first_name, d.last_name)), '')`;

const LEDGER_PART = sql`
  SELECT 'ledger:' || rp.id AS id, 'ledger'::text AS source, rp.received_at AS occurred_at,
    rp.amount_cents::bigint AS amount_cents, upper(rp.currency) AS currency,
    CASE
      WHEN rp.reversed_at IS NOT NULL THEN 'reversed'
      WHEN rp.method = 'provider' AND ${RP_REMAINDER} > 0 THEN 'held'
      WHEN ${RP_REMAINDER} > 0 AND ${RP_ALLOCATED} = 0 THEN 'unallocated'
      WHEN ${RP_REMAINDER} > 0 THEN 'partially_allocated'
      WHEN ${RP_ALLOCATED} = 0 THEN 'refunded'
      ELSE 'allocated'
    END AS status,
    rp.method::text AS method, rp.reference::text AS reference,
    COALESCE(f.name, ${PAYER_DRIVER_NAME})::text AS payer_name,
    rp.payer_driver_id AS payer_driver_id, rp.payer_fleet_id AS payer_fleet_id,
    ${RP_ALLOCATED}::bigint AS allocated_cents,
    (CASE WHEN rp.reversed_at IS NULL THEN ${RP_REMAINDER} ELSE 0 END)::bigint AS remainder_cents,
    NULL::text AS provider, NULL::text AS payment_source, rp.id AS received_payment_id,
    NULL::int AS payment_record_id, NULL::text AS session_id, NULL::text AS reservation_id,
    NULL::text AS invoice_id
  FROM received_payments rp
  LEFT JOIN drivers d ON d.id = rp.payer_driver_id
  LEFT JOIN fleets f ON f.id = rp.payer_fleet_id`;

function providerPart(scope: SQL): SQL {
  // The scope reads the unaliased table, so it filters inside the subquery.
  return sql`
  SELECT 'provider:' || pr.id::text AS id, 'provider'::text AS source, pr.created_at AS occurred_at,
    COALESCE(pr.captured_amount_cents, pr.pre_auth_amount_cents, 0)::bigint AS amount_cents,
    upper(pr.currency) AS currency, pr.status::text AS status, 'provider'::text AS method,
    pr.provider_payment_id::text AS reference, ${PAYER_DRIVER_NAME}::text AS payer_name,
    pr.driver_id AS payer_driver_id, NULL::text AS payer_fleet_id,
    NULL::bigint AS allocated_cents, NULL::bigint AS remainder_cents,
    pr.provider::text AS provider, pr.payment_source::text AS payment_source,
    NULL::text AS received_payment_id, pr.id AS payment_record_id, pr.session_id,
    pr.reservation_id, pr.invoice_id
  FROM (SELECT * FROM payment_records WHERE ${scope}) pr
  LEFT JOIN drivers d ON d.id = pr.driver_id`;
}

function refundPart(): SQL {
  return sql`
  SELECT 'refund:' || r.id AS id, 'refund'::text AS source, r.refunded_at AS occurred_at,
    r.amount_cents::bigint AS amount_cents, r.currency, r.state::text AS status,
    COALESCE(r.method, 'provider')::text AS method, r.reference::text AS reference,
    ${PAYER_DRIVER_NAME}::text AS payer_name, r.driver_id AS payer_driver_id,
    NULL::text AS payer_fleet_id, NULL::bigint AS allocated_cents,
    NULL::bigint AS remainder_cents, r.provider::text AS provider, NULL::text AS payment_source,
    r.received_payment_id, r.payment_record_id::int AS payment_record_id, r.session_id,
    r.reservation_id, r.invoice_id
  FROM (${refundRowsSql({ range: {} })}) r
  LEFT JOIN drivers d ON d.id = r.driver_id`;
}

/** The union of the sources a request can match, or null when none can. */
function unionFor(input: FinancePaymentListInput): SQL | null {
  const sources: FinancePaymentSource[] = input.unassigned === true ? ['ledger'] : [];
  const wanted = (source: FinancePaymentSource): boolean =>
    (input.source == null || input.source === source) &&
    (sources.length === 0 || sources.includes(source));
  const parts: SQL[] = [];
  if (wanted('ledger')) parts.push(LEDGER_PART);
  if (wanted('provider')) parts.push(providerPart(input.providerScope));
  if (wanted('refund')) parts.push(refundPart());
  return parts.length === 0 ? null : sql.join(parts, sql` UNION ALL `);
}

function whereOf(filters: FinancePaymentFilters): SQL {
  const parts: SQL[] = [sql`TRUE`];
  if (filters.method != null) parts.push(sql`p.method = ${filters.method}`);
  if (filters.status != null) parts.push(sql`p.status = ${filters.status}`);
  if (filters.from != null) {
    parts.push(sql`p.occurred_at >= ${filters.from.toISOString()}::timestamptz`);
  }
  if (filters.to != null) {
    parts.push(sql`p.occurred_at <= ${filters.to.toISOString()}::timestamptz`);
  }
  if (filters.searchPattern != null) {
    parts.push(
      sql`(p.payer_name ILIKE ${filters.searchPattern} OR p.reference ILIKE ${filters.searchPattern})`,
    );
  }
  if (filters.unassigned === true) {
    parts.push(sql`p.source = 'ledger' AND p.method <> 'provider' AND p.remainder_cents > 0`);
  }
  return sql.join(parts, sql` AND `);
}

type RawRow = {
  id: string;
  source: FinancePaymentSource;
  occurred_at: Date | string;
  amount_cents: unknown;
  currency: string;
  status: string;
  method: string;
  reference: string | null;
  payer_name: string | null;
  payer_driver_id: string | null;
  payer_fleet_id: string | null;
  allocated_cents: unknown;
  remainder_cents: unknown;
  provider: string | null;
  payment_source: string | null;
  received_payment_id: string | null;
  payment_record_id: unknown;
  session_id: string | null;
  reservation_id: string | null;
  invoice_id: string | null;
};

const nullableCents = (value: unknown): number | null => (value == null ? null : toCents(value));

/** One page of the Payments list with the total of every page. */
export async function listFinancePayments(
  input: FinancePaymentListInput,
): Promise<{ data: FinancePaymentRow[]; total: number }> {
  const unioned = unionFor(input);
  if (unioned == null) return { data: [], total: 0 };
  const where = whereOf(input);
  const totals = await db.execute<{ n: unknown }>(
    sql`SELECT COUNT(*) AS n FROM (${unioned}) AS p WHERE ${where}`,
  );
  const rows = await db.execute<RawRow>(sql`
    SELECT * FROM (${unioned}) AS p
    WHERE ${where}
    ORDER BY ${sql.join(input.orderBy, sql`, `)}
    LIMIT ${input.limit} OFFSET ${(input.page - 1) * input.limit}`);
  return {
    total: toCents(totals[0]?.n),
    data: rows.map((r) => ({
      id: r.id,
      source: r.source,
      occurredAt: new Date(r.occurred_at),
      amountCents: toCents(r.amount_cents),
      currency: r.currency,
      status: r.status,
      method: r.method,
      reference: r.reference,
      payerName: r.payer_name,
      payerDriverId: r.payer_driver_id,
      payerFleetId: r.payer_fleet_id,
      allocatedCents: nullableCents(r.allocated_cents),
      remainderCents: nullableCents(r.remainder_cents),
      provider: r.provider,
      paymentSource: r.payment_source,
      receivedPaymentId: r.received_payment_id,
      paymentRecordId: nullableCents(r.payment_record_id),
      sessionId: r.session_id,
      reservationId: r.reservation_id,
      invoiceId: r.invoice_id,
    })),
  };
}
