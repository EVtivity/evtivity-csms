// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Payments page list (GitHub discussion 80, D13 and D15): every payment in one list.
// Ledger rows are the received payments (recorded money and provider payments that paid an
// invoice), provider rows the payment records of sessions, reservation fees and guest
// checkout, and refund rows the refund history of `refundRowsSql` (the one refund rule).
// Each row keeps its own currency; the list has no totals. Read only.

import {
  LEDGER_PAYMENT_STATUSES,
  NOT_REVERSED,
  PROVIDER_PAYMENT_STATUSES,
  REFUND_STATUSES,
} from '@evtivity/lib/finance-lists';
import { sql, type SQL } from 'drizzle-orm';
import { db, operatorStationIdSql } from '@evtivity/database';
import { RECEIVED_PAYMENT_METHODS } from '@evtivity/lib/invoice-payment-state';
import { paymentAttentionSql } from './payment-attention.js';
import type { PaymentAttentionReason } from './payment-attention.js';
import { paymentOwedSql, paymentWaitingSql } from './payment-owed.js';
import { RP_ALLOCATED, RP_REMAINDER, refundRowsSql, toCents } from './finance-summary.service.js';

export { LEDGER_PAYMENT_STATUSES, PROVIDER_PAYMENT_STATUSES, REFUND_STATUSES };

export const FINANCE_PAYMENT_SOURCES = ['ledger', 'provider', 'prepaid', 'refund'] as const;
export type FinancePaymentSource = (typeof FINANCE_PAYMENT_SOURCES)[number];

/** Every method of the list: the ledger's, and money debited from a prepaid RFID card. */
export const FINANCE_PAYMENT_METHODS = [...RECEIVED_PAYMENT_METHODS, 'prepaid'] as const;

/** Every status value the list takes: each source's values, and every received payment not reversed. */
export const FINANCE_PAYMENT_STATUSES = [
  ...new Set([
    NOT_REVERSED,
    ...LEDGER_PAYMENT_STATUSES,
    ...PROVIDER_PAYMENT_STATUSES,
    ...REFUND_STATUSES,
  ]),
] as [string, ...string[]];

export interface FinancePaymentRow {
  /** `ledger:<received payment>`, `provider:<payment record>` (prepaid too) or `refund:<refund row id>`. */
  id: string;
  source: FinancePaymentSource;
  /** Received (ledger), created (provider) or refunded (refund). */
  occurredAt: Date;
  /** Positive; a refund row's amount is money paid back, a failed payment's the cost still owed. */
  amountCents: number;
  currency: string;
  status: string;
  /** The ledger method; `provider` or `prepaid` for payment records and their refunds. */
  method: string;
  reference: string | null;
  payerName: string | null;
  payerDriverId: string | null;
  payerFleetId: string | null;
  /** Ledger rows only. */
  allocatedCents: number | null;
  /** Ledger rows only: money still to assign (0 when reversed); held, not assignable, for a provider payment. */
  remainderCents: number | null;
  /** Payments of sessions only: what the driver still owes (`paymentOwedSql`). */
  owedCents: number | null;
  /** Payments of sessions only: what waits for the payment provider (`paymentWaitingSql`), not owed. */
  waitingCents: number | null;
  /** Payment records only: why an operator has to act (`paymentAttentionSql`), else null. */
  attentionReason: PaymentAttentionReason | null;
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
  /** Only rows in this ISO 4217 currency. */
  currency?: string | undefined;
  /** Inclusive instants on `occurredAt`. */
  from?: Date | undefined;
  to?: Date | undefined;
  /** Part of the payer name or the reference, ignoring case (already escaped for LIKE). */
  searchPattern?: string | undefined;
  /** Recorded ledger rows (not provider) that are not reversed and hold money to assign. */
  unassigned?: boolean | undefined;
  /**
   * Leaves out the ledger rows a provider payment gets when an invoice takes it: the same
   * money is already in the list as its payment record.
   */
  hideInvoiceAssignments?: boolean | undefined;
  /** Payment records only: those an operator has to act on (`paymentAttentionSql`). */
  needsAttention?: boolean | undefined;
}

export interface FinancePaymentListInput extends FinancePaymentFilters {
  page: number;
  limit: number;
  /** ORDER BY terms over the list alias `p` (`financePaymentListSort`). */
  orderBy: SQL[];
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
    NULL::text AS attention_reason,
    NULL::text AS provider, NULL::text AS payment_source, rp.id AS received_payment_id,
    NULL::int AS payment_record_id, NULL::text AS session_id, NULL::text AS reservation_id,
    NULL::text AS invoice_id
  FROM received_payments rp
  LEFT JOIN drivers d ON d.id = rp.payer_driver_id
  LEFT JOIN fleets f ON f.id = rp.payer_fleet_id`;

/** A payment record debited from a prepaid RFID card never touched a payment provider. */
const RECORD_KIND = sql`(CASE WHEN pr.payment_source = 'prepaid' THEN 'prepaid' ELSE 'provider' END)::text`;

/** The payment records, those of conformance stations left out. */
function providerPart(needsAttention: boolean): SQL {
  return sql`
  SELECT 'provider:' || pr.id::text AS id, ${RECORD_KIND} AS source, pr.created_at AS occurred_at,
    -- A failed payment shows what is owed, not the amount once held for it.
    (CASE WHEN pr.status = 'failed' AND cs.final_cost_cents IS NOT NULL THEN cs.final_cost_cents
      ELSE COALESCE(pr.captured_amount_cents, pr.pre_auth_amount_cents, 0) END)::bigint AS amount_cents,
    upper(pr.currency) AS currency, pr.status::text AS status, ${RECORD_KIND} AS method,
    pr.provider_payment_id::text AS reference, ${PAYER_DRIVER_NAME}::text AS payer_name,
    pr.driver_id AS payer_driver_id, NULL::text AS payer_fleet_id,
    NULL::bigint AS allocated_cents, NULL::bigint AS remainder_cents,
    -- What a payment leaves open, and why it needs an operator, is read for the rows of the page.
    ${needsAttention ? paymentAttentionSql('cs', 'pr') : sql`NULL`}::text AS attention_reason,
    pr.provider::text AS provider, pr.payment_source::text AS payment_source,
    NULL::text AS received_payment_id, pr.id AS payment_record_id, pr.session_id,
    pr.reservation_id, pr.invoice_id
  FROM payment_records pr
  LEFT JOIN charging_sessions cs ON cs.id = pr.session_id
  LEFT JOIN reservations rs ON rs.id = pr.reservation_id
  LEFT JOIN drivers d ON d.id = pr.driver_id
  WHERE ${sql.raw(operatorStationIdSql('cs.station_id'))}
    AND ${sql.raw(operatorStationIdSql('rs.station_id'))}`;
}

function refundPart(): SQL {
  return sql`
  SELECT 'refund:' || r.id AS id, 'refund'::text AS source, r.refunded_at AS occurred_at,
    r.amount_cents::bigint AS amount_cents, r.currency, r.state::text AS status,
    COALESCE(r.method, 'provider')::text AS method,
    -- A recorded refund without its own reference shows the one of its payment.
    COALESCE(r.reference, r.payment_reference)::text AS reference,
    COALESCE(f.name, ${PAYER_DRIVER_NAME})::text AS payer_name, r.driver_id AS payer_driver_id,
    r.payer_fleet_id, NULL::bigint AS allocated_cents,
    NULL::bigint AS remainder_cents,
    NULL::text AS attention_reason, r.provider::text AS provider, NULL::text AS payment_source,
    r.received_payment_id, r.payment_record_id::int AS payment_record_id, r.session_id,
    r.reservation_id, r.invoice_id
  FROM (${refundRowsSql({ range: {} })}) r
  LEFT JOIN drivers d ON d.id = r.driver_id
  LEFT JOIN fleets f ON f.id = r.payer_fleet_id`;
}

/** The queries of the sources a request can match. */
function partsFor(input: FinancePaymentListInput): SQL[] {
  const wanted = (source: FinancePaymentSource): boolean =>
    (input.source == null || input.source === source) &&
    (input.unassigned !== true || source === 'ledger') &&
    (input.needsAttention !== true || source === 'provider' || source === 'prepaid');
  const parts: SQL[] = [];
  if (wanted('ledger')) parts.push(LEDGER_PART);
  if (wanted('provider') || wanted('prepaid')) {
    parts.push(providerPart(input.needsAttention === true));
  }
  if (wanted('refund')) parts.push(refundPart());
  return parts;
}

function whereOf(filters: FinancePaymentFilters): SQL {
  const parts: SQL[] = [sql`TRUE`];
  // Prepaid and provider payments come from one part of the union.
  if (filters.source != null) parts.push(sql`p.source = ${filters.source}`);
  if (filters.method != null) parts.push(sql`p.method = ${filters.method}`);
  if (filters.status === NOT_REVERSED) parts.push(sql`p.status <> 'reversed'`);
  else if (filters.status != null) parts.push(sql`p.status = ${filters.status}`);
  if (filters.currency != null) parts.push(sql`p.currency = ${filters.currency}`);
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
  if (filters.hideInvoiceAssignments === true) {
    parts.push(sql`NOT (p.source = 'ledger' AND p.method = 'provider' AND p.status = 'allocated')`);
  }
  if (filters.needsAttention === true) parts.push(sql`p.attention_reason IS NOT NULL`);
  return sql.join(parts, sql` AND `);
}

/** What a payment record leaves open, and why it needs an operator. */
interface OpenState {
  owedCents: number | null;
  waitingCents: number | null;
  attentionReason: PaymentAttentionReason | null;
}

const NOTHING_OPEN: OpenState = { owedCents: null, waitingCents: null, attentionReason: null };

/** The open state of the payment records of one page. */
async function openStates(ids: number[]): Promise<Map<number, OpenState>> {
  if (ids.length === 0) return new Map();
  const rows = await db.execute<{
    id: number;
    owed: number | null;
    waiting: number | null;
    reason: PaymentAttentionReason | null;
  }>(sql`
    SELECT pr.id, CASE WHEN cs.id IS NOT NULL THEN ${paymentOwedSql('cs', 'pr')} END AS owed,
      CASE WHEN cs.id IS NOT NULL THEN ${paymentWaitingSql('cs', 'pr')} END AS waiting,
      ${paymentAttentionSql('cs', 'pr')} AS reason
    FROM payment_records pr LEFT JOIN charging_sessions cs ON cs.id = pr.session_id
    WHERE pr.id IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})`);
  return new Map(
    rows.map((r) => [
      r.id,
      { owedCents: r.owed, waitingCents: r.waiting, attentionReason: r.reason },
    ]),
  );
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
  const parts = partsFor(input);
  if (parts.length === 0) return { data: [], total: 0 };
  const where = whereOf(input);
  const orderBy = sql.join(input.orderBy, sql`, `);
  const end = input.page * input.limit;
  // Each source gives at most the rows up to the end of the page, so a long list is never
  // sorted as a whole, and the newest payments come from the index on their time.
  const newest = parts.map(
    (part) => sql`(SELECT * FROM (${part}) AS p WHERE ${where} ORDER BY ${orderBy} LIMIT ${end})`,
  );
  const [totals, rows] = await Promise.all([
    db.execute<{ n: unknown }>(sql`
      SELECT SUM(counted.n) AS n FROM (${sql.join(
        parts.map((part) => sql`SELECT COUNT(*) AS n FROM (${part}) AS p WHERE ${where}`),
        sql` UNION ALL `,
      )}) AS counted`),
    db.execute<RawRow>(sql`
      SELECT * FROM (${sql.join(newest, sql` UNION ALL `)}) AS p
      ORDER BY ${orderBy}
      LIMIT ${input.limit} OFFSET ${end - input.limit}`),
  ]);
  const recordOf = (r: RawRow): number | null =>
    r.source === 'refund' || r.payment_record_id == null ? null : toCents(r.payment_record_id);
  const states = await openStates(rows.map(recordOf).filter((id) => id != null));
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
      ...(states.get(recordOf(r) ?? 0) ?? NOTHING_OPEN),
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
