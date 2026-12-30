// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The payment ledger: the only writer of received_payments, received_payment_allocations,
// received_payment_refunds, invoices.amount_paid_cents and the invoice status moves between issued and paid. Every
// operation is one transaction that locks the invoices it touches (by id, ascending) and
// then the payment, FOR UPDATE, so concurrent writers see each other's sums. Audit rows
// are written after the commit and never undo a money change.

import { createHash } from 'node:crypto';
import { PAYMENT_MAX_CENTS } from '@evtivity/lib/finance-lists';
import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import {
  db,
  invoices,
  invoiceAuditLog,
  receivedPayments,
  receivedPaymentAllocations,
  receivedPaymentAuditLog,
  receivedPaymentRefunds,
  receivedPaymentRequests,
  getCompanyCurrency,
  writeAudit,
  announceInvoiceChange,
  announceLedgerChange,
} from '@evtivity/database';
import type { AuditActor } from '@evtivity/database';
import { AppError, createLogger } from '@evtivity/lib';
import { centsToMajorInput, isSupportedCurrency } from '@evtivity/lib/currency';
import type { ServiceLogger } from '@evtivity/lib';
import { RECORDABLE_PAYMENT_METHODS } from '@evtivity/lib/invoice-payment-state';
import type { ReceivedPaymentMethod } from '@evtivity/lib/invoice-payment-state';

const logger = createLogger('invoice-payment-service');

type Invoice = typeof invoices.$inferSelect;
type ReceivedPayment = typeof receivedPayments.$inferSelect;
type Allocation = typeof receivedPaymentAllocations.$inferSelect;
/** The transaction a ledger write runs in. */
export type LedgerTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const MAX_REASON_LENGTH = 500;
const MAX_REFERENCE_LENGTH = 200;
const LOCK_RETRIES = 5;
/** A payment, refund or Mark Paid date may be at most this far ahead (clock skew), as Mark Paid. */
export const LEDGER_DATE_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/** Error codes the received payment routes map to their replies. */
export const LEDGER_ERROR_CODES = {
  invoiceExceedsOutstanding: 'INVOICE_PAYMENT_EXCEEDS_OUTSTANDING',
  paymentExceedsRemainder: 'PAYMENT_ALLOCATION_EXCEEDS_REMAINDER',
  refundExceedsRemainder: 'PAYMENT_REFUND_EXCEEDS_REMAINDER',
  invoiceNotPayable: 'INVOICE_NOT_PAYABLE',
  currencyMismatch: 'PAYMENT_CURRENCY_MISMATCH',
  alreadyReversed: 'PAYMENT_ALREADY_REVERSED',
  allocationExists: 'PAYMENT_ALLOCATION_EXISTS',
  allocationReleased: 'PAYMENT_ALLOCATION_ALREADY_RELEASED',
  paymentNotFound: 'RECEIVED_PAYMENT_NOT_FOUND',
  invoiceNotFound: 'INVOICE_NOT_FOUND',
  providerPaymentLocked: 'PROVIDER_PAYMENT_LOCKED',
  payerMismatch: 'PAYMENT_PAYER_MISMATCH',
  requestIdReused: 'PAYMENT_REQUEST_ID_REUSED',
  similarRecorded: 'PAYMENT_SIMILAR_RECORDED',
  currencyUnsupported: 'PAYMENT_CURRENCY_UNSUPPORTED',
  validation: 'VALIDATION_ERROR',
} as const;

/** A refusal of the ledger, with the code and HTTP status a route replies with. */
export class InvoicePaymentError extends AppError {
  constructor(message: string, statusCode: number, code: string) {
    super(message, statusCode, code);
    this.name = 'InvoicePaymentError';
  }
}

function refuse(code: keyof typeof LEDGER_ERROR_CODES, status: number, message: string): never {
  throw new InvoicePaymentError(message, status, LEDGER_ERROR_CODES[code]);
}

/** Who made a ledger change, for its audit rows. */
export interface LedgerActor {
  actor: AuditActor;
  actorUserId?: string | null;
  actorDriverId?: string | null;
  actorApiKeyId?: string | null;
  actorLabel?: string | null;
}

export const SYSTEM_LEDGER_ACTOR: LedgerActor = { actor: 'system', actorLabel: 'invoice-payment' };

/** One audit row a ledger change owes, written after its transaction commits. */
export interface LedgerAuditEntry {
  table: 'payment' | 'invoice';
  entityId: string;
  action: string;
  before: unknown;
  after: unknown;
  notes: string | null;
}

/**
 * Writes the audit rows of a committed ledger change. Fail-open: a failed audit insert
 * is logged at warn and the money change stays.
 */
export async function writeLedgerAudit(
  entries: LedgerAuditEntry[],
  actor: LedgerActor,
  log: ServiceLogger = logger,
): Promise<void> {
  for (const entry of entries) {
    await writeAudit(
      entry.table === 'payment'
        ? { table: receivedPaymentAuditLog, idColumn: 'payment_id' }
        : { table: invoiceAuditLog, idColumn: 'invoice_id' },
      {
        entityId: entry.entityId,
        entityIdSnapshot: entry.entityId,
        action: entry.action,
        ...actor,
        before: entry.before,
        after: entry.after,
        notes: entry.notes,
      },
      db,
      log,
    );
  }
}

function assertCents(value: number, field: string): void {
  if (!Number.isInteger(value) || value <= 0 || value > PAYMENT_MAX_CENTS) {
    refuse('validation', 400, `${field} must be a whole number of cents above 0`);
  }
}

/** A valid date that is not in the future (beyond the clock skew tolerance). */
function assertDate(value: Date, field: string): void {
  if (Number.isNaN(value.getTime())) refuse('validation', 400, `${field} is not a valid date`);
  if (value.getTime() > Date.now() + LEDGER_DATE_FUTURE_TOLERANCE_MS) {
    refuse('validation', 400, `${field} must not be in the future`);
  }
}

function cleanText(value: string | null | undefined, max: number, field: string): string | null {
  const trimmed = value?.trim() ?? '';
  if (trimmed === '') return null;
  if (trimmed.length > max) refuse('validation', 400, `${field} is longer than ${String(max)}`);
  return trimmed;
}

function requiredReason(value: string, field: string): string {
  const reason = cleanText(value, MAX_REASON_LENGTH, field);
  if (reason == null) refuse('validation', 400, `${field} is required`);
  return reason;
}

function invoiceAmounts(invoice: Invoice): Record<string, unknown> {
  return {
    status: invoice.status,
    totalCents: invoice.totalCents,
    amountPaidCents: invoice.amountPaidCents,
    paidAt: invoice.paidAt,
  };
}

function paymentAmounts(payment: ReceivedPayment, allocatedCents: number): Record<string, unknown> {
  return {
    amountCents: payment.amountCents,
    allocatedCents,
    refundedCents: payment.refundedCents,
    remainderCents: payment.amountCents - payment.refundedCents - allocatedCents,
    reversedAt: payment.reversedAt,
  };
}

/** Locks the invoices by id, ascending, the first lock of every ledger write. */
async function lockInvoices(tx: LedgerTx, invoiceIds: string[]): Promise<Map<string, Invoice>> {
  const ids = [...new Set(invoiceIds)].sort();
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select()
    .from(invoices)
    .where(inArray(invoices.id, ids))
    .orderBy(asc(invoices.id))
    .for('update');
  return new Map(rows.map((row) => [row.id, row]));
}

async function lockPayment(tx: LedgerTx, paymentId: string): Promise<ReceivedPayment> {
  const [payment] = await tx
    .select()
    .from(receivedPayments)
    .where(eq(receivedPayments.id, paymentId))
    .for('update');
  if (payment == null) refuse('paymentNotFound', 404, 'Received payment not found');
  return payment;
}

async function activeAllocations(tx: LedgerTx, paymentId: string): Promise<Allocation[]> {
  return tx
    .select()
    .from(receivedPaymentAllocations)
    .where(
      and(
        eq(receivedPaymentAllocations.paymentId, paymentId),
        isNull(receivedPaymentAllocations.releasedAt),
      ),
    )
    .orderBy(asc(receivedPaymentAllocations.id));
}

/**
 * Money a payment provider captured is never credit a person can move: only the invoice
 * issue allocates it and only a credit note releases it, so people cannot allocate from,
 * release, reverse or refund a `provider` payment.
 */
function assertNotProviderPayment(payment: ReceivedPayment): void {
  if (payment.method === 'provider') {
    refuse(
      'providerPaymentLocked',
      409,
      'A payment captured by a payment provider cannot be allocated, released, reversed or refunded by hand',
    );
  }
}

function sumCents(rows: Array<{ amountCents: number }>): number {
  return rows.reduce((sum, row) => sum + row.amountCents, 0);
}

/** What an issued invoice still owes; a paid invoice owes nothing, even without a ledger row. */
function outstandingOf(invoice: Invoice): number {
  return invoice.status === 'issued'
    ? Math.max(invoice.totalCents - invoice.amountPaidCents, 0)
    : 0;
}

/**
 * Moves the invoice's paid sum by `deltaCents` and, unless `moveStatus` is false (the
 * credit note moves it to credited itself), its status between issued and paid.
 */
async function applyInvoiceDelta(
  tx: LedgerTx,
  invoice: Invoice,
  deltaCents: number,
  paidAt: Date | null,
  moveStatus = true,
): Promise<Invoice> {
  const amountPaidCents = invoice.amountPaidCents + deltaCents;
  const status: Invoice['status'] = !moveStatus
    ? invoice.status
    : invoice.status === 'issued' && amountPaidCents === invoice.totalCents
      ? 'paid'
      : invoice.status === 'paid' && amountPaidCents < invoice.totalCents
        ? 'issued'
        : invoice.status;
  const [updated] = await tx
    .update(invoices)
    .set({
      amountPaidCents,
      status,
      paidAt:
        status === invoice.status ? invoice.paidAt : status === 'issued' ? null : (paidAt ?? null),
      updatedAt: new Date(),
    })
    .where(and(eq(invoices.id, invoice.id), eq(invoices.amountPaidCents, invoice.amountPaidCents)))
    .returning();
  announceInvoiceChange();
  // The row is locked, so its sum cannot have changed since the read.
  if (updated == null) throw new Error(`Invoice ${invoice.id} changed while it was locked`);
  return updated;
}

/**
 * When an invoice is paid: when the last of the money now allocated to it arrived, and
 * never before its issue (money received earlier is a prepayment that pays it on issue).
 * Read after the allocation is inserted, so the new money counts.
 */
async function paidAtOf(tx: LedgerTx, invoice: Invoice): Promise<Date | null> {
  const [row] = await tx
    .select({ latest: sql<Date | string | null>`max(${receivedPayments.receivedAt})` })
    .from(receivedPaymentAllocations)
    .innerJoin(receivedPayments, eq(receivedPayments.id, receivedPaymentAllocations.paymentId))
    .where(
      and(
        eq(receivedPaymentAllocations.invoiceId, invoice.id),
        isNull(receivedPaymentAllocations.releasedAt),
      ),
    );
  const latest = row?.latest == null ? null : new Date(row.latest);
  if (latest == null) return invoice.issuedAt;
  if (invoice.issuedAt == null) return latest;
  return latest.getTime() < invoice.issuedAt.getTime() ? invoice.issuedAt : latest;
}

export interface AllocationRequest {
  invoiceId: string;
  amountCents: number;
}

function assertAllocationRequests(requests: AllocationRequest[]): void {
  const seen = new Set<string>();
  for (const request of requests) {
    assertCents(request.amountCents, 'allocation amountCents');
    if (seen.has(request.invoiceId)) {
      refuse('validation', 400, 'An invoice appears more than once in the allocations');
    }
    seen.add(request.invoiceId);
  }
}

/**
 * True when the payment names a payer and the invoice is billed to someone else: a driver
 * or fleet the payment does not name. An invoice of the payer driver, of the payer fleet,
 * or with neither a driver nor a fleet is not another payer's.
 */
function isOtherPayersInvoice(payment: ReceivedPayment, invoice: Invoice): boolean {
  if (payment.payerDriverId == null && payment.payerFleetId == null) return false;
  if (invoice.driverId == null && invoice.fleetId == null) return false;
  if (payment.payerDriverId != null && invoice.driverId === payment.payerDriverId) return false;
  if (payment.payerFleetId != null && invoice.fleetId === payment.payerFleetId) return false;
  return true;
}

/** How an allocation may be made. */
export interface AllocationOptions {
  /**
   * The invoices of another driver or fleet the caller confirmed the money of the
   * payment's payer settles (review PP-L1, bound to each invoice by review PP-L1 of
   * beta.2). An allocation to another payer's invoice not in the list is refused with
   * 409 PAYMENT_PAYER_MISMATCH; a confirmed one is recorded in the audit rows.
   */
  confirmOtherPayerInvoiceIds?: readonly string[];
}

/**
 * Allocates parts of a locked payment to locked invoices. Every check runs before the
 * first write: invoice found, payable, same currency, of the payment's payer unless
 * confirmed, within its outstanding amount, not allocated from this payment already,
 * then the payment not reversed and its remainder enough for all of them.
 */
async function allocateLocked(
  tx: LedgerTx,
  payment: ReceivedPayment,
  locked: Map<string, Invoice>,
  requests: AllocationRequest[],
  audit: LedgerAuditEntry[],
  options: AllocationOptions = {},
): Promise<{ allocations: Allocation[]; invoices: Invoice[] }> {
  const current = await activeAllocations(tx, payment.id);
  const confirmedOtherPayer = new Set(options.confirmOtherPayerInvoiceIds ?? []);
  for (const request of requests) {
    const invoice = locked.get(request.invoiceId);
    if (invoice == null) refuse('invoiceNotFound', 404, 'Invoice not found');
    if (invoice.kind !== 'invoice' || (invoice.status !== 'issued' && invoice.status !== 'paid')) {
      refuse(
        'invoiceNotPayable',
        409,
        `Invoice ${invoice.invoiceNumber} cannot take a payment (${invoice.kind}, ${invoice.status})`,
      );
    }
    if (invoice.currency !== payment.currency) {
      refuse(
        'currencyMismatch',
        400,
        `The payment is in ${payment.currency}, invoice ${invoice.invoiceNumber} in ${invoice.currency}`,
      );
    }
    if (!confirmedOtherPayer.has(invoice.id) && isOtherPayersInvoice(payment, invoice)) {
      refuse(
        'payerMismatch',
        409,
        `Invoice ${invoice.invoiceNumber} is billed to another payer than the payment's: confirm it in confirmOtherPayerInvoiceIds`,
      );
    }
    if (request.amountCents > outstandingOf(invoice)) {
      refuse(
        'invoiceExceedsOutstanding',
        409,
        `The allocation is more than invoice ${invoice.invoiceNumber} still owes`,
      );
    }
    if (current.some((row) => row.invoiceId === request.invoiceId)) {
      refuse(
        'allocationExists',
        409,
        `The payment is already allocated to invoice ${invoice.invoiceNumber}`,
      );
    }
  }
  if (payment.reversedAt != null) refuse('alreadyReversed', 409, 'The payment was reversed');
  const allocatedBefore = sumCents(current);
  const remainder = payment.amountCents - payment.refundedCents - allocatedBefore;
  if (sumCents(requests) > remainder) {
    refuse('paymentExceedsRemainder', 409, 'The allocations are more than the payment has left');
  }

  const allocations: Allocation[] = [];
  const updatedInvoices: Invoice[] = [];
  let allocated = allocatedBefore;
  for (const request of requests) {
    const invoice = locked.get(request.invoiceId) as Invoice;
    const [allocation] = await tx
      .insert(receivedPaymentAllocations)
      .values({
        paymentId: payment.id,
        invoiceId: invoice.id,
        amountCents: request.amountCents,
      })
      .returning();
    announceLedgerChange();
    if (allocation == null) throw new Error('Failed to insert the payment allocation');
    const updated = await applyInvoiceDelta(
      tx,
      invoice,
      request.amountCents,
      await paidAtOf(tx, invoice),
    );
    locked.set(invoice.id, updated);
    allocations.push(allocation);
    updatedInvoices.push(updated);
    const allocatedAfter = allocated + request.amountCents;
    // The audit rows keep a confirmed allocation to another payer's invoice (PP-L1).
    const otherPayer = isOtherPayersInvoice(payment, invoice);
    const otherPayerNote = otherPayer ? ', another payer confirmed' : '';
    audit.push(
      {
        table: 'payment',
        entityId: payment.id,
        action: 'payment_allocated',
        before: paymentAmounts(payment, allocated),
        after: {
          ...paymentAmounts(payment, allocatedAfter),
          allocationId: allocation.id,
          ...(otherPayer ? { otherPayerConfirmed: true } : {}),
        },
        notes: `${centsToMajorInput(request.amountCents)} ${payment.currency} to invoice ${invoice.invoiceNumber}${otherPayerNote}`,
      },
      {
        table: 'invoice',
        entityId: invoice.id,
        action: 'payment_allocated',
        before: invoiceAmounts(invoice),
        after: {
          ...invoiceAmounts(updated),
          paymentId: payment.id,
          allocationId: allocation.id,
          ...(otherPayer ? { otherPayerConfirmed: true } : {}),
        },
        notes: `${centsToMajorInput(request.amountCents)} ${payment.currency} from payment ${payment.id}${otherPayerNote}`,
      },
    );
    allocated = allocatedAfter;
  }
  return { allocations, invoices: updatedInvoices };
}

/** Releases locked allocations of a locked payment and moves their invoices back. */
async function releaseLocked(
  tx: LedgerTx,
  payment: ReceivedPayment,
  rows: Allocation[],
  locked: Map<string, Invoice>,
  reason: string,
  allocatedBefore: number,
  audit: LedgerAuditEntry[],
  moveStatus = true,
): Promise<Invoice[]> {
  const now = new Date();
  const updatedInvoices: Invoice[] = [];
  let allocated = allocatedBefore;
  for (const row of rows) {
    const [released] = await tx
      .update(receivedPaymentAllocations)
      .set({ releasedAt: now, releasedReason: reason })
      .where(
        and(
          eq(receivedPaymentAllocations.id, row.id),
          isNull(receivedPaymentAllocations.releasedAt),
        ),
      )
      .returning();
    announceLedgerChange();
    if (released == null) refuse('allocationReleased', 409, 'The allocation was already released');
    const invoice = locked.get(row.invoiceId);
    if (invoice == null)
      throw new Error(`Invoice ${row.invoiceId} of the allocation is not locked`);
    const updated = await applyInvoiceDelta(tx, invoice, -row.amountCents, null, moveStatus);
    locked.set(invoice.id, updated);
    updatedInvoices.push(updated);
    const allocatedAfter = allocated - row.amountCents;
    audit.push(
      {
        table: 'payment',
        entityId: payment.id,
        action: 'allocation_released',
        before: paymentAmounts(payment, allocated),
        after: { ...paymentAmounts(payment, allocatedAfter), allocationId: row.id },
        notes: reason,
      },
      {
        table: 'invoice',
        entityId: invoice.id,
        action: 'allocation_released',
        before: invoiceAmounts(invoice),
        after: { ...invoiceAmounts(updated), paymentId: payment.id, allocationId: row.id },
        notes: reason,
      },
    );
    allocated = allocatedAfter;
  }
  return updatedInvoices;
}

export interface RecordPaymentInput {
  /**
   * The client's id of the request: a repeat returns the first payment (no second row);
   * the id sent with a different request is 409 PAYMENT_REQUEST_ID_REUSED.
   */
  requestId?: string | null;
  amountCents: number;
  currency: string;
  receivedAt: Date;
  method: Exclude<ReceivedPaymentMethod, 'provider'>;
  reference?: string | null;
  note?: string | null;
  payerDriverId?: string | null;
  payerFleetId?: string | null;
  allocations?: AllocationRequest[];
  /** See `AllocationOptions.confirmOtherPayerInvoiceIds`. */
  confirmOtherPayerInvoiceIds?: readonly string[];
  /** A person records it: refuse the same payment again within minutes, to ask first. */
  refuseSimilar?: boolean;
}

export interface LedgerResult {
  payment: ReceivedPayment;
  allocations: Allocation[];
  invoices: Invoice[];
}

export interface RecordPaymentResult extends LedgerResult {
  /** False when the requestId named a payment already recorded; nothing was written. */
  created: boolean;
}

async function paymentByRequestId(requestId: string): Promise<ReceivedPayment | undefined> {
  const [row] = await db
    .select()
    .from(receivedPayments)
    .where(eq(receivedPayments.requestId, requestId));
  return row;
}

/**
 * Refuses a repeat of a requestId that carries another request than the one recorded
 * (review PP-L2): the amount, currency, date, method, reference, note, payers and the
 * allocations made with the payment must match. The allocations made with the payment
 * are the ones created in its transaction (the same `created_at`).
 */
function assertSameRecordRequest(
  earlier: LedgerResult,
  input: RecordPaymentInput,
  reference: string | null,
  note: string | null,
  requests: AllocationRequest[],
): void {
  const { payment } = earlier;
  const firstAllocations = earlier.allocations
    .filter((row) => row.createdAt.getTime() === payment.createdAt.getTime())
    .map((row) => `${row.invoiceId}:${String(row.amountCents)}`)
    .sort();
  const requested = requests.map((r) => `${r.invoiceId}:${String(r.amountCents)}`).sort();
  const same =
    payment.amountCents === input.amountCents &&
    payment.currency === input.currency &&
    payment.receivedAt.getTime() === input.receivedAt.getTime() &&
    payment.method === input.method &&
    payment.reference === reference &&
    payment.note === note &&
    payment.payerDriverId === (input.payerDriverId ?? null) &&
    payment.payerFleetId === (input.payerFleetId ?? null) &&
    firstAllocations.length === requested.length &&
    firstAllocations.every((value, i) => value === requested[i]);
  if (!same) {
    refuse(
      'requestIdReused',
      409,
      'requestId was already used for another payment: send a new requestId for a new payment',
    );
  }
}

/** The same payment again within this time is asked about first. */
const SIMILAR_WITHIN = sql`interval '15 minutes'`;

/**
 * Whether the same payment (payer, amount, currency, reference, day) was recorded a few minutes
 * ago: its answer was lost, and the form was opened again with a new request id.
 */
async function isRecordedAlready(
  input: RecordPaymentInput,
  reference: string | null,
): Promise<boolean> {
  const at = input.receivedAt.toISOString();
  const [row] = await db
    .select({ id: receivedPayments.id })
    .from(receivedPayments)
    .where(
      and(
        gt(receivedPayments.createdAt, sql`now() - ${SIMILAR_WITHIN}`),
        isNull(receivedPayments.reversedAt),
        eq(receivedPayments.amountCents, input.amountCents),
        eq(receivedPayments.currency, input.currency),
        sql`${receivedPayments.reference} IS NOT DISTINCT FROM ${reference}`,
        sql`${receivedPayments.payerDriverId} IS NOT DISTINCT FROM ${input.payerDriverId ?? null}`,
        sql`${receivedPayments.payerFleetId} IS NOT DISTINCT FROM ${input.payerFleetId ?? null}`,
        sql`${receivedPayments.receivedAt} BETWEEN ${at}::timestamptz - ${SIMILAR_WITHIN}
          AND ${at}::timestamptz + ${SIMILAR_WITHIN}`,
      ),
    )
    .limit(1);
  return row != null;
}

/**
 * Records money that arrived, and optionally allocates parts of it to invoices in the
 * same transaction. A repeat with the same requestId and the same request returns the
 * first payment; the same requestId with another request is refused.
 */
export async function recordPayment(
  input: RecordPaymentInput,
  actor: LedgerActor,
  log: ServiceLogger = logger,
): Promise<RecordPaymentResult> {
  assertCents(input.amountCents, 'amountCents');
  assertDate(input.receivedAt, 'receivedAt');
  if (!/^[A-Z]{3}$/.test(input.currency)) {
    refuse('validation', 400, 'currency must be a three-letter ISO code');
  }
  // The company currency or an ISO 4217 code the platform supports (review PP-I1).
  if (!isSupportedCurrency(input.currency) && input.currency !== (await getCompanyCurrency())) {
    refuse(
      'currencyUnsupported',
      400,
      `currency ${input.currency} is neither the company currency nor a supported ISO 4217 code`,
    );
  }
  if (!(RECORDABLE_PAYMENT_METHODS as readonly string[]).includes(input.method)) {
    refuse('validation', 400, `method ${input.method} cannot be recorded`);
  }
  const requests = input.allocations ?? [];
  assertAllocationRequests(requests);
  const reference = cleanText(input.reference, MAX_REFERENCE_LENGTH, 'reference');
  const note = cleanText(input.note, MAX_REASON_LENGTH, 'note');
  const requestId = input.requestId ?? null;

  if (requestId != null) {
    const earlier = await paymentByRequestId(requestId);
    if (earlier != null) {
      const ledger = await loadLedger(earlier);
      assertSameRecordRequest(ledger, input, reference, note, requests);
      return { ...ledger, created: false };
    }
  }

  if (input.refuseSimilar === true && (await isRecordedAlready(input, reference))) {
    refuse('similarRecorded', 409, 'The same payment was recorded a few minutes ago');
  }

  const audit: LedgerAuditEntry[] = [];
  const result = await db.transaction(async (tx) => {
    const locked = await lockInvoices(
      tx,
      requests.map((request) => request.invoiceId),
    );
    const [payment] = await tx
      .insert(receivedPayments)
      .values({
        currency: input.currency,
        amountCents: input.amountCents,
        receivedAt: input.receivedAt,
        method: input.method,
        reference,
        note,
        payerDriverId: input.payerDriverId ?? null,
        payerFleetId: input.payerFleetId ?? null,
        requestId,
        recordedByUserId: actor.actorUserId ?? null,
      })
      .onConflictDoNothing({
        target: receivedPayments.requestId,
        where: sql`request_id IS NOT NULL`,
      })
      .returning();
    announceLedgerChange();
    // A concurrent request with the same id committed first: nothing is written here.
    if (payment == null) return null;
    audit.push({
      table: 'payment',
      entityId: payment.id,
      action: 'payment_recorded',
      before: null,
      after: payment,
      notes: reference,
    });
    const allocated = await allocateLocked(tx, payment, locked, requests, audit, {
      confirmOtherPayerInvoiceIds: input.confirmOtherPayerInvoiceIds ?? [],
    });
    return { payment, ...allocated };
  });
  if (result == null) {
    const earlier = requestId == null ? undefined : await paymentByRequestId(requestId);
    if (earlier == null) throw new Error('The payment of a repeated request was not found');
    const ledger = await loadLedger(earlier);
    assertSameRecordRequest(ledger, input, reference, note, requests);
    return { ...ledger, created: false };
  }
  await writeLedgerAudit(audit, actor, log);
  return { ...result, created: true };
}

async function loadLedger(payment: ReceivedPayment): Promise<LedgerResult> {
  const allocations = await db
    .select()
    .from(receivedPaymentAllocations)
    .where(eq(receivedPaymentAllocations.paymentId, payment.id))
    .orderBy(asc(receivedPaymentAllocations.id));
  const invoiceIds = [...new Set(allocations.map((row) => row.invoiceId))];
  const rows =
    invoiceIds.length > 0
      ? await db.select().from(invoices).where(inArray(invoices.id, invoiceIds))
      : [];
  return { payment, allocations, invoices: rows };
}

/** A hand write on a payment that takes a client request id. */
type LedgerRequestAction = 'allocate' | 'release' | 'reverse' | 'refund';

/**
 * The client's id of a hand write: a repeat returns the payment as it is and records nothing;
 * the id sent with other values is 409 PAYMENT_REQUEST_ID_REUSED.
 */
export interface LedgerRequestOptions {
  requestId?: string | null;
}

/** The options of an allocation of a recorded payment. */
export type AllocatePaymentOptions = LedgerRequestOptions & AllocationOptions;

/** A hand write as its request id stores it: a repeat must carry the same content. */
interface LedgerRequest {
  requestId: string | null;
  paymentId: string;
  action: LedgerRequestAction;
  contentHash: string;
}

/** `content` is what the write does, already cleaned, in one order. */
function ledgerRequest(
  requestId: string | null | undefined,
  paymentId: string,
  action: LedgerRequestAction,
  content: readonly (string | number | null)[],
): LedgerRequest {
  return {
    requestId: requestId ?? null,
    paymentId,
    action,
    contentHash: createHash('sha256').update(JSON.stringify(content)).digest('hex'),
  };
}

/** Thrown inside a transaction when a concurrent request with the same id committed first. */
class RepeatedRequest extends Error {}

/**
 * True when the request id recorded this request. The same id used for another payment or
 * action is a client error (400 VALIDATION_ERROR), with other content 409
 * PAYMENT_REQUEST_ID_REUSED. A row of an earlier release holds no hash and replays.
 */
async function isRepeatedRequest({
  requestId,
  paymentId,
  action,
  contentHash,
}: LedgerRequest): Promise<boolean> {
  if (requestId == null) return false;
  const [row] = await db
    .select()
    .from(receivedPaymentRequests)
    .where(eq(receivedPaymentRequests.requestId, requestId));
  if (row == null) return false;
  if (row.paymentId !== paymentId || row.action !== action) {
    refuse('validation', 400, 'requestId was already used for another request');
  }
  if (row.contentHash != null && row.contentHash !== contentHash) {
    refuse(
      'requestIdReused',
      409,
      'requestId was already used with other values: send a new requestId for a new request',
    );
  }
  return true;
}

/**
 * Records the request id in the write's transaction, after the payment lock and before any
 * write; a concurrent request with the same id that committed first rolls this one back.
 */
async function claimRequest(
  tx: LedgerTx,
  { requestId, paymentId, action, contentHash }: LedgerRequest,
): Promise<void> {
  if (requestId == null) return;
  const [claimed] = await tx
    .insert(receivedPaymentRequests)
    .values({ requestId, paymentId, action, contentHash })
    .onConflictDoNothing({ target: receivedPaymentRequests.requestId })
    .returning();
  if (claimed == null) throw new RepeatedRequest();
}

/**
 * Runs a hand write once per request id: the write claims the id under the payment lock,
 * so a repeat (earlier, or a concurrent request that committed first) finds it taken,
 * rolls back and returns `replay()`, writing nothing.
 */
async function oncePerRequest<T>(
  request: LedgerRequest,
  write: () => Promise<T>,
  replay: () => Promise<T>,
): Promise<T> {
  try {
    return await write();
  } catch (err: unknown) {
    if (!(err instanceof RepeatedRequest)) throw err;
    if (!(await isRepeatedRequest(request))) {
      throw new Error('The request id of a repeated request was not found', { cause: err });
    }
    return replay();
  }
}

async function currentLedger(paymentId: string): Promise<LedgerResult> {
  const [payment] = await db
    .select()
    .from(receivedPayments)
    .where(eq(receivedPayments.id, paymentId));
  if (payment == null) refuse('paymentNotFound', 404, 'Received payment not found');
  return loadLedger(payment);
}

/** Allocates parts of a recorded payment to invoices. */
export async function allocatePayment(
  paymentId: string,
  requests: AllocationRequest[],
  actor: LedgerActor,
  log: ServiceLogger = logger,
  options: AllocatePaymentOptions = {},
): Promise<LedgerResult> {
  if (requests.length === 0) refuse('validation', 400, 'At least one allocation is required');
  assertAllocationRequests(requests);
  const request = ledgerRequest(
    options.requestId,
    paymentId,
    'allocate',
    requests.map((r) => `${r.invoiceId}:${String(r.amountCents)}`).sort(),
  );
  return oncePerRequest(
    request,
    async () => {
      const audit: LedgerAuditEntry[] = [];
      const result = await db.transaction(async (tx) => {
        const locked = await lockInvoices(
          tx,
          requests.map((request) => request.invoiceId),
        );
        const payment = await lockPayment(tx, paymentId);
        await claimRequest(tx, request);
        assertNotProviderPayment(payment);
        const allocated = await allocateLocked(tx, payment, locked, requests, audit, {
          confirmOtherPayerInvoiceIds: options.confirmOtherPayerInvoiceIds ?? [],
        });
        return { payment, ...allocated };
      });
      await writeLedgerAudit(audit, actor, log);
      return result;
    },
    () => currentLedger(paymentId),
  );
}

/** Thrown inside a transaction when the invoices to lock changed before the payment lock. */
class LockSetChanged extends Error {}

/**
 * Runs a write that locks the invoices of a payment's allocations, then the payment.
 * The invoice ids are read before the locks; when the payment, once locked, holds an
 * allocation to an invoice that was not locked, the transaction rolls back and runs again.
 */
async function withPaymentInvoicesLocked<T>(
  paymentId: string,
  invoiceIdsOf: (paymentId: string) => Promise<string[]>,
  run: (tx: LedgerTx, payment: ReceivedPayment, locked: Map<string, Invoice>) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const invoiceIds = await invoiceIdsOf(paymentId);
    try {
      return await db.transaction(async (tx) => {
        const locked = await lockInvoices(tx, invoiceIds);
        const payment = await lockPayment(tx, paymentId);
        const active = await activeAllocations(tx, payment.id);
        if (active.some((row) => !locked.has(row.invoiceId))) throw new LockSetChanged();
        return run(tx, payment, locked);
      });
    } catch (err: unknown) {
      if (!(err instanceof LockSetChanged) || attempt >= LOCK_RETRIES) throw err;
    }
  }
}

async function activeInvoiceIds(paymentId: string): Promise<string[]> {
  const rows = await db
    .select({ invoiceId: receivedPaymentAllocations.invoiceId })
    .from(receivedPaymentAllocations)
    .where(
      and(
        eq(receivedPaymentAllocations.paymentId, paymentId),
        isNull(receivedPaymentAllocations.releasedAt),
      ),
    );
  return rows.map((row) => row.invoiceId);
}

/** Releases one allocation of a recorded payment: its money becomes unallocated credit again. */
export async function releaseAllocation(
  paymentId: string,
  allocationId: number,
  reason: string,
  actor: LedgerActor,
  log: ServiceLogger = logger,
  options: LedgerRequestOptions = {},
): Promise<LedgerResult> {
  const why = requiredReason(reason, 'reason');
  const request = ledgerRequest(options.requestId, paymentId, 'release', [allocationId, why]);
  return oncePerRequest(
    request,
    () => releaseOnce(paymentId, allocationId, why, actor, log, request),
    () => currentLedger(paymentId),
  );
}

async function releaseOnce(
  paymentId: string,
  allocationId: number,
  why: string,
  actor: LedgerActor,
  log: ServiceLogger,
  request: LedgerRequest,
): Promise<LedgerResult> {
  const audit: LedgerAuditEntry[] = [];
  const result = await withPaymentInvoicesLocked(
    paymentId,
    async () => {
      const [row] = await db
        .select({ invoiceId: receivedPaymentAllocations.invoiceId })
        .from(receivedPaymentAllocations)
        .where(
          and(
            eq(receivedPaymentAllocations.id, allocationId),
            eq(receivedPaymentAllocations.paymentId, paymentId),
          ),
        );
      // Every invoice of the payment's active allocations is locked, not only this one:
      // the lock check refuses a run that holds an active allocation to an unlocked invoice.
      const active = await activeInvoiceIds(paymentId);
      return row == null ? active : [...active, row.invoiceId];
    },
    async (tx, payment, locked) => {
      const [row] = await tx
        .select()
        .from(receivedPaymentAllocations)
        .where(
          and(
            eq(receivedPaymentAllocations.id, allocationId),
            eq(receivedPaymentAllocations.paymentId, paymentId),
          ),
        );
      if (row == null) refuse('paymentNotFound', 404, 'Payment allocation not found');
      await claimRequest(tx, request);
      assertNotProviderPayment(payment);
      // A released allocation is refused by the guarded update in releaseLocked.
      if (!locked.has(row.invoiceId)) throw new LockSetChanged();
      const allocatedBefore = sumCents(await activeAllocations(tx, payment.id));
      const updated = await releaseLocked(tx, payment, [row], locked, why, allocatedBefore, audit);
      return { payment, allocations: [row], invoices: updated };
    },
  );
  await writeLedgerAudit(audit, actor, log);
  return result;
}

/**
 * Reverses a payment recorded by mistake: every active allocation is released (its
 * invoices go back to issued) and the payment is marked reversed. A second reversal is
 * refused (PAYMENT_ALREADY_REVERSED).
 */
export async function reversePayment(
  paymentId: string,
  reason: string,
  actor: LedgerActor,
  log: ServiceLogger = logger,
  options: LedgerRequestOptions = {},
): Promise<LedgerResult> {
  const why = requiredReason(reason, 'reason');
  const request = ledgerRequest(options.requestId, paymentId, 'reverse', [why]);
  return oncePerRequest(
    request,
    () => reverseOnce(paymentId, why, actor, log, request),
    () => currentLedger(paymentId),
  );
}

async function reverseOnce(
  paymentId: string,
  why: string,
  actor: LedgerActor,
  log: ServiceLogger,
  request: LedgerRequest,
): Promise<LedgerResult> {
  const audit: LedgerAuditEntry[] = [];
  const result = await withPaymentInvoicesLocked(
    paymentId,
    activeInvoiceIds,
    async (tx, payment, locked) => {
      await claimRequest(tx, request);
      assertNotProviderPayment(payment);
      // A reversed payment holds no active allocation; the guarded update below refuses it.
      const rows = await activeAllocations(tx, payment.id);
      const updatedInvoices = await releaseLocked(
        tx,
        payment,
        rows,
        locked,
        `Payment reversed: ${why}`.slice(0, MAX_REASON_LENGTH),
        sumCents(rows),
        audit,
      );
      const [reversed] = await tx
        .update(receivedPayments)
        .set({ reversedAt: new Date(), reversedReason: why, updatedAt: new Date() })
        .where(and(eq(receivedPayments.id, payment.id), isNull(receivedPayments.reversedAt)))
        .returning();
      announceLedgerChange();
      if (reversed == null) refuse('alreadyReversed', 409, 'The payment was reversed');
      audit.push({
        table: 'payment',
        entityId: payment.id,
        action: 'payment_reversed',
        before: paymentAmounts(payment, 0),
        after: paymentAmounts(reversed, 0),
        notes: why,
      });
      return { payment: reversed, allocations: rows, invoices: updatedInvoices };
    },
  );
  await writeLedgerAudit(audit, actor, log);
  return result;
}

export interface RecordRefundInput {
  /** The client's id of the request: a repeat returns the payment as it is and records nothing. */
  requestId?: string | null;
  amountCents: number;
  refundedAt: Date;
  reference?: string | null;
}

/**
 * Records a refund of unallocated money made outside EVtivity as a row of its own. Refused above the
 * payment's remainder (PAYMENT_REFUND_EXCEEDS_REMAINDER) and on a reversed payment.
 */
export async function recordRefund(
  paymentId: string,
  input: RecordRefundInput,
  actor: LedgerActor,
  log: ServiceLogger = logger,
): Promise<ReceivedPayment> {
  assertCents(input.amountCents, 'amountCents');
  assertDate(input.refundedAt, 'refundedAt');
  const reference = cleanText(input.reference, MAX_REFERENCE_LENGTH, 'reference');
  const request = ledgerRequest(input.requestId, paymentId, 'refund', [
    input.amountCents,
    input.refundedAt.toISOString(),
    reference,
  ]);
  return oncePerRequest(
    request,
    () => refundOnce(paymentId, { ...input, reference }, actor, log, request),
    async () => (await currentLedger(paymentId)).payment,
  );
}

async function refundOnce(
  paymentId: string,
  input: RecordRefundInput,
  actor: LedgerActor,
  log: ServiceLogger,
  request: LedgerRequest,
): Promise<ReceivedPayment> {
  const reference = input.reference ?? null;
  const audit: LedgerAuditEntry[] = [];
  const result = await db.transaction(async (tx) => {
    const payment = await lockPayment(tx, paymentId);
    await claimRequest(tx, request);
    assertNotProviderPayment(payment);
    if (payment.reversedAt != null) refuse('alreadyReversed', 409, 'The payment was reversed');
    if (input.refundedAt.getTime() < payment.receivedAt.getTime()) {
      refuse('validation', 400, 'refundedAt must not be before the payment was received');
    }
    const allocated = sumCents(await activeAllocations(tx, payment.id));
    if (input.amountCents > payment.amountCents - payment.refundedCents - allocated) {
      refuse('refundExceedsRemainder', 409, 'The refund is more than the payment has left');
    }
    await tx.insert(receivedPaymentRefunds).values({
      paymentId: payment.id,
      amountCents: input.amountCents,
      refundedAt: input.refundedAt,
      reference,
      recordedByUserId: actor.actorUserId ?? null,
    });
    announceLedgerChange();
    const [updated] = await tx
      .update(receivedPayments)
      .set({
        refundedCents: payment.refundedCents + input.amountCents,
        refundedAt: input.refundedAt,
        refundReference: reference,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(receivedPayments.id, payment.id),
          eq(receivedPayments.refundedCents, payment.refundedCents),
        ),
      )
      .returning();
    announceLedgerChange();
    if (updated == null) throw new Error(`Payment ${payment.id} changed while it was locked`);
    audit.push({
      table: 'payment',
      entityId: payment.id,
      action: 'refund_recorded',
      before: paymentAmounts(payment, allocated),
      after: {
        ...paymentAmounts(updated, allocated),
        refundedCentsNow: input.amountCents,
        refundedAt: input.refundedAt,
      },
      notes: `${centsToMajorInput(input.amountCents)} ${payment.currency} refunded${reference == null ? '' : `, reference ${reference}`}`,
    });
    return updated;
  });
  await writeLedgerAudit(audit, actor, log);
  return result;
}

export interface PayOutstandingInput {
  paidAt: Date;
  reference: string | null;
  method?: Exclude<ReceivedPaymentMethod, 'provider'>;
}

export interface PayOutstandingResult {
  before: Invoice;
  invoice: Invoice;
  /** Null when nothing was owed (a zero total): the invoice only moved to paid. */
  payment: ReceivedPayment | null;
}

/**
 * Mark Paid: records one payment of what the invoice still owes and allocates it, so a
 * partially paid invoice records only the outstanding amount. `assertPayable` runs on
 * the locked invoice and throws the caller's refusal. Null when the invoice does not exist.
 */
export async function payInvoiceOutstanding(
  invoiceId: string,
  input: PayOutstandingInput,
  assertPayable: (invoice: Invoice) => void,
  actor: LedgerActor,
  log: ServiceLogger = logger,
): Promise<PayOutstandingResult | null> {
  assertDate(input.paidAt, 'paidAt');
  const reference = cleanText(input.reference, MAX_REFERENCE_LENGTH, 'reference');
  const audit: LedgerAuditEntry[] = [];
  const result = await db.transaction(async (tx) => {
    const locked = await lockInvoices(tx, [invoiceId]);
    const before = locked.get(invoiceId);
    if (before == null) return null;
    assertPayable(before);
    const outstanding = outstandingOf(before);
    if (outstanding === 0) {
      const invoice = await applyInvoiceDelta(tx, before, 0, input.paidAt);
      return { before, invoice, payment: null };
    }
    const [payment] = await tx
      .insert(receivedPayments)
      .values({
        currency: before.currency,
        amountCents: outstanding,
        receivedAt: input.paidAt,
        method: input.method ?? 'bank_transfer',
        reference,
        ...payerOf(before),
        recordedByUserId: actor.actorUserId ?? null,
      })
      .returning();
    announceLedgerChange();
    if (payment == null) throw new Error('Failed to insert the payment');
    audit.push({
      table: 'payment',
      entityId: payment.id,
      action: 'payment_recorded',
      before: null,
      after: payment,
      notes: reference,
    });
    const allocated = await allocateLocked(
      tx,
      payment,
      locked,
      [{ invoiceId, amountCents: outstanding }],
      audit,
    );
    const invoice = allocated.invoices[0];
    if (invoice == null) throw new Error('The allocation returned no invoice');
    return { before, invoice, payment };
  });
  // The invoice's own history gets the caller's marked_paid row; the payment log keeps both rows.
  if (result != null) {
    await writeLedgerAudit(
      audit.filter((entry) => entry.table === 'payment'),
      actor,
      log,
    );
  }
  return result;
}

function payerOf(invoice: Invoice): { payerDriverId: string | null; payerFleetId: string | null } {
  if (invoice.fleetId != null && !invoice.memberBilled) {
    return { payerDriverId: null, payerFleetId: invoice.fleetId };
  }
  return { payerDriverId: invoice.driverId, payerFleetId: null };
}

/**
 * The provider payments whose money a credit note released from an invoice that billed one
 * of this invoice's sessions, same currency, not reversed, with money left; oldest first,
 * locked. The money a provider captured for a session follows that session to its re-bill.
 */
async function releasedProviderPaymentsFor(
  tx: LedgerTx,
  invoice: Invoice,
): Promise<ReceivedPayment[]> {
  return tx
    .select()
    .from(receivedPayments)
    .where(
      and(
        eq(receivedPayments.method, 'provider'),
        eq(receivedPayments.currency, invoice.currency),
        isNull(receivedPayments.reversedAt),
        sql`${receivedPayments.amountCents} - ${receivedPayments.refundedCents} - COALESCE((
          SELECT SUM(active.amount_cents) FROM received_payment_allocations active
          WHERE active.payment_id = ${receivedPayments.id} AND active.released_at IS NULL), 0) > 0`,
        sql`EXISTS (
          SELECT 1 FROM received_payment_allocations released
          JOIN invoice_line_items billed ON billed.invoice_id = released.invoice_id
          JOIN invoice_line_items rebilled ON rebilled.session_id = billed.session_id
          WHERE released.payment_id = ${receivedPayments.id}
            AND released.released_at IS NOT NULL
            AND rebilled.invoice_id = ${invoice.id})`,
      ),
    )
    .orderBy(asc(receivedPayments.receivedAt), asc(receivedPayments.id))
    .for('update');
}

/**
 * In the issue transaction of an invoice created paid (a provider already captured its
 * sessions): the provider money a credit note released for any of its sessions is
 * allocated first, oldest first, so a re-bill never counts the captured money twice; only
 * what that money does not cover becomes one new `provider` payment. The invoice moves to
 * paid. A zero total moves to paid with no payment. The caller writes the returned audit
 * rows after its commit (`writeLedgerAudit`).
 */
export async function allocateProviderPayment(
  tx: LedgerTx,
  invoice: Invoice,
  receivedAt: Date,
): Promise<{ invoice: Invoice; audit: LedgerAuditEntry[] }> {
  if (invoice.kind !== 'invoice' || invoice.status !== 'issued' || invoice.amountPaidCents !== 0) {
    throw new Error(`Invoice ${invoice.id} is not a new issued invoice`);
  }
  if (invoice.totalCents < 0) throw new Error(`Invoice ${invoice.id} has a negative total`);
  const audit: LedgerAuditEntry[] = [];
  if (invoice.totalCents === 0) {
    return { invoice: await applyInvoiceDelta(tx, invoice, 0, receivedAt), audit };
  }
  const locked = new Map([[invoice.id, invoice]]);
  let owed = invoice.totalCents;
  for (const payment of await releasedProviderPaymentsFor(tx, invoice)) {
    if (owed === 0) break;
    const allocated = sumCents(await activeAllocations(tx, payment.id));
    const take = Math.min(owed, payment.amountCents - payment.refundedCents - allocated);
    if (take <= 0) continue;
    // Provider money follows its sessions to the re-bill, whoever it now bills.
    await allocateLocked(
      tx,
      payment,
      locked,
      [{ invoiceId: invoice.id, amountCents: take }],
      audit,
      { confirmOtherPayerInvoiceIds: [invoice.id] },
    );
    owed -= take;
  }
  if (owed > 0) {
    const [payment] = await tx
      .insert(receivedPayments)
      .values({
        currency: invoice.currency,
        amountCents: owed,
        receivedAt,
        method: 'provider',
        ...payerOf(invoice),
      })
      .returning();
    announceLedgerChange();
    if (payment == null) throw new Error('Failed to insert the provider payment');
    audit.push({
      table: 'payment',
      entityId: payment.id,
      action: 'payment_recorded',
      before: null,
      after: payment,
      notes: null,
    });
    await allocateLocked(
      tx,
      payment,
      locked,
      [{ invoiceId: invoice.id, amountCents: owed }],
      audit,
    );
  }
  const updated = locked.get(invoice.id);
  if (updated?.status !== 'paid')
    throw new Error('The provider allocation left the invoice unpaid');
  return { invoice: updated, audit };
}

/**
 * In the credit note transaction, which already holds the invoice lock: releases every
 * active allocation of the invoice and sets its paid sum to 0. Recorded money becomes
 * unallocated credit on its payments; provider money stays held for the re-bill of the
 * same sessions (`allocateProviderPayment`), never assignable by people. The caller moves the status and writes the
 * returned audit rows after its commit.
 */
export async function releaseInvoiceAllocations(
  tx: LedgerTx,
  invoice: Invoice,
  reason: string,
): Promise<{ invoice: Invoice; audit: LedgerAuditEntry[] }> {
  const audit: LedgerAuditEntry[] = [];
  const rows = await tx
    .select()
    .from(receivedPaymentAllocations)
    .where(
      and(
        eq(receivedPaymentAllocations.invoiceId, invoice.id),
        isNull(receivedPaymentAllocations.releasedAt),
      ),
    )
    .orderBy(asc(receivedPaymentAllocations.paymentId));
  if (rows.length === 0) return { invoice, audit };
  const locked = new Map([[invoice.id, invoice]]);
  for (const row of rows) {
    const payment = await lockPayment(tx, row.paymentId);
    const allocatedBefore = sumCents(await activeAllocations(tx, payment.id));
    await releaseLocked(tx, payment, [row], locked, reason, allocatedBefore, audit, false);
  }
  return { invoice: locked.get(invoice.id) as Invoice, audit };
}

/**
 * Gives every paid invoice without a ledger row its payment and allocation (the release
 * migration's backfill, `evtivity_backfill_invoice_ledger`), so an invoice a pod of the
 * previous release marked paid during a rolling upgrade is covered. Idempotent: a second
 * run covers nothing. Returns how many invoices it covered.
 */
export async function backfillPaidInvoiceLedger(): Promise<number> {
  const [row] = await db.execute<{ covered: number | string }>(
    sql`SELECT public.evtivity_backfill_invoice_ledger() AS covered`,
  );
  return Number(row?.covered ?? 0);
}
