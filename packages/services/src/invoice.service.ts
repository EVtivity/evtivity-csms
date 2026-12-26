// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { standingPaymentSql } from '@evtivity/database';
import { eq, and, sql, isNull, isNotNull, gte, lt, lte, asc, ne, inArray } from 'drizzle-orm';
import type { AnyColumn, SQL } from 'drizzle-orm';
import {
  db,
  invoices,
  invoiceLineItems,
  chargingSessions,
  drivers,
  fleets,
  paymentRecords,
  getCompanyCurrency,
  getInvoicePaymentTermsDays,
  getSystemTimezone,
  invoiceSnapshots,
  allocateInvoiceNumber,
  invoiceNumberTakenError,
  raiseInvoiceIssueAlert,
  announceInvoiceChange,
} from '@evtivity/database';
import {
  chargedCostBreakdown,
  splitGrossByTaxRate,
  dimensionAmounts,
  COST_DIMENSIONS,
  taxTotals,
  taxBreakdownWithGross,
  AppError,
  addZonedDays,
  createLogger,
  storedCostBreakdown,
  zonedDay,
} from '@evtivity/lib';
import type {
  CostDimension,
  CostTaxLine,
  SessionCostBreakdown,
  TaxBasis,
  TaxLine,
  TaxBreakdownLine,
  InvoiceDiscountRule,
} from '@evtivity/lib';
import { claimFeeRecordsForInvoice, releaseInvoiceFeeRecords } from '@evtivity/payments';
import { inCompanyCurrency, sessionCurrencySql } from './company-currency.js';
import { paymentUnansweredSql } from './payment-owed.js';
import { assertInvoiceRulesMet } from './invoice-rules-guard.js';
import { reverseChargeAtIssue } from './invoice-reverse-charge.js';
import { loadInvoiceSnapshot, writeIssueSnapshot } from './invoice-snapshot.js';
import { resolveTemplateRevision } from './invoice-template.service.js';
import { loadSessionDetails } from './invoice-line-sessions.js';
import type { InvoiceLineSessionDetails } from './invoice-line-sessions.js';
import type {
  FleetEInvoiceBuyer,
  InvoiceSnapshotData,
  StoredInvoiceSnapshot,
} from './invoice-snapshot.js';
import { decidedEInvoiceFormat, generateIssuedEInvoice } from './einvoice-store.js';
import {
  SYSTEM_LEDGER_ACTOR,
  allocateProviderPayment,
  payInvoiceOutstanding,
  writeLedgerAudit,
} from './invoice-payment.service.js';
import type { LedgerActor, LedgerAuditEntry } from './invoice-payment.service.js';
import type { ReceivedPaymentMethod } from '@evtivity/lib/invoice-payment-state';

const logger = createLogger('invoice-service');

type Invoice = typeof invoices.$inferSelect;

export interface InvoiceDriver {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  /** The driver's preferred language; the invoice PDF renders in it. */
  language: string;
}

export interface InvoiceWithLineItems {
  invoice: Invoice;
  lineItems: Array<typeof invoiceLineItems.$inferSelect>;
}

/** The other side of a credit: the credited invoice, or the credit note that credited it. */
export interface InvoiceReference {
  id: string;
  invoiceNumber: string;
  issuedAt: Date | null;
  /** The credited invoice's printed timezone (`InvoiceSnapshotData.timeZone`). */
  timeZone?: string | null;
  /** When the credited invoice was paid; a refund of that money is made outside EVtivity. */
  paidAt: Date | null;
}

/** The fleet a fleet invoice (or its credit note) bills. */
export interface InvoiceFleet {
  id: string;
  name: string;
}

export interface InvoiceDetail extends InvoiceWithLineItems {
  driver: InvoiceDriver | null;
  /** On a fleet invoice or its credit note: the billed fleet. Null otherwise. */
  fleet: InvoiceFleet | null;
  /** Net amount, tax rate, tax amount, and gross per rate, from the line items. */
  taxBreakdown: TaxBreakdownLine[];
  /** On a credit note: the invoice it credits. Null otherwise. */
  creditedInvoice: InvoiceReference | null;
  /** On a credited invoice: the credit note that credited it. Null otherwise. */
  creditNote: InvoiceReference | null;
  /** What the invoice was issued with; null on a draft or an invoice not rendered since the upgrade. */
  snapshot: StoredInvoiceSnapshot | null;
}

const referenceColumns = {
  id: invoices.id,
  invoiceNumber: invoices.invoiceNumber,
  issuedAt: invoices.issuedAt,
  paidAt: invoices.paidAt,
};

/** What a line item bills. Renderers localize the description from it. */
export type InvoiceLineKind =
  | 'energy'
  | 'time'
  | 'sessionFee'
  | 'idleFee'
  | 'reservationFee'
  | 'session'
  | 'cancellationFee'
  | 'noShowFee';

export interface InvoiceLineMetadata {
  kind: InvoiceLineKind;
  /** 1-based tariff segment of a split session. */
  segment?: number;
  /** Session end date (YYYY-MM-DD, company timezone) on 'session' lines. */
  sessionDate?: string;
  /** Energy delivered in Wh on 'session' lines. */
  energyWh?: number;
  /** Charge date (YYYY-MM-DD, company timezone) on reservation fee lines. */
  chargeDate?: string;
  /** Fleet invoice 'session' lines: the driver who charged (the PDF groups by it). */
  driverId?: string;
  /** Fleet invoice 'session' lines: the driver's name at issue. */
  driverName?: string;
  /** Fleet invoice 'session' lines: the station's name or OCPP id at issue. */
  stationName?: string;
  /**
   * Fleet invoice 'idleFee' lines: the idle minutes billed, from the stored
   * cost breakdown. Absent when the breakdown does not record them.
   */
  idleMinutes?: number;
  /** The session facts the line prints in its table columns, copied at issue. */
  session?: InvoiceLineSessionDetails;
}

/** A line item before it is inserted. */
export interface LineDraft {
  sessionId: string | null;
  /** The reservation fee payment record a fee line invoices. */
  paymentRecordId?: number | null;
  /** When that fee was charged, for the service period (never stored). */
  chargedAt?: Date;
  description: string;
  metadata: InvoiceLineMetadata;
  taxRate: number;
  /** The net after any discount. */
  netCents: number;
  /** The tax of the net after any discount. */
  taxCents: number;
  /** A discounted line (fleet and member invoices): the amounts before it and the frozen rule. */
  discount?: LineDiscount | null;
}

/** A line's discount as applyInvoiceDiscount computed it, frozen on the line. */
export interface LineDiscount {
  listNetCents: number;
  listTaxCents: number;
  discountCents: number;
  rule: InvoiceDiscountRule;
}

export interface SessionForInvoice extends SessionPayment {
  id: string;
  invoiceId: string | null;
  driverId: string | null;
  energyDeliveredWh: string | null;
  endedAt: Date | null;
  finalCostCents: number;
  tariffTaxRate: string | null;
  costBreakdown: unknown;
}

const sessionColumns = {
  id: chargingSessions.id,
  invoiceId: chargingSessions.invoiceId,
  driverId: chargingSessions.driverId,
  energyDeliveredWh: chargingSessions.energyDeliveredWh,
  endedAt: chargingSessions.endedAt,
  tariffTaxRate: chargingSessions.tariffTaxRate,
  costBreakdown: chargingSessions.costBreakdown,
};

/** The session's payment record (one per session), left-joined on session_id. */
const sessionPaymentColumns = {
  paymentStatus: paymentRecords.status,
  paymentCapturedCents: paymentRecords.capturedAmountCents,
};

/**
 * Payment states in which the charge was collected. A later refund does not
 * reopen it: the driver paid, the refund is its own record.
 */
const COLLECTED_PAYMENT_STATUSES: ReadonlySet<string> = new Set([
  'captured',
  'partially_refunded',
  'refunded',
]);

export interface SessionPayment {
  finalCostCents: number;
  paymentStatus?: string | null;
  paymentCapturedCents?: number | null;
}

/**
 * Whether the driver already paid what the session cost: it cost nothing, or
 * its payment record was captured for at least the final cost. A session
 * without a payment record (billed by invoice), with a failed or pending
 * payment, or with a shortfall (captured less than the final cost) is not.
 */
export function isSessionCollected(session: SessionPayment): boolean {
  if (session.finalCostCents === 0) return true;
  return (
    session.paymentStatus != null &&
    COLLECTED_PAYMENT_STATUSES.has(session.paymentStatus) &&
    (session.paymentCapturedCents ?? 0) >= session.finalCostCents
  );
}

/**
 * Status of a new invoice: `paid` when every session on it was collected
 * (reservation fee lines are captured charges by selection), else `issued`.
 */
export function invoiceStatusFor(sessions: SessionPayment[]): 'paid' | 'issued' {
  return sessions.every(isSessionCollected) ? 'paid' : 'issued';
}

function snapshotTaxRate(session: SessionForInvoice): number {
  return session.tariffTaxRate != null ? Number(session.tariffTaxRate) : 0;
}

/**
 * The cost breakdown stored with the session's final cost by the one cost
 * assembly (@evtivity/database session-pricing): tax lines per rate that sum
 * to what the driver was charged and, when calculated from the tariff, the
 * billed components. A session without a stored breakdown for its final cost
 * (written outside the assembly) is split at its snapshot tax rate.
 */
export function sessionCostBreakdown(session: SessionForInvoice): SessionCostBreakdown {
  const stored = storedCostBreakdown({
    costCents: session.finalCostCents,
    costBreakdown: session.costBreakdown,
  });
  if (stored != null) return stored;
  logger.warn(
    { sessionId: session.id, finalCostCents: session.finalCostCents },
    'Session has no stored cost breakdown for its final cost; invoicing it at its snapshot tax rate',
  );
  return chargedCostBreakdown(session.finalCostCents, snapshotTaxRate(session), 'net');
}

/** Line kinds of a session's billed components. */
type ComponentLineKind = Exclude<InvoiceLineKind, 'session' | 'cancellationFee' | 'noShowFee'>;

const COMPONENT_DESCRIPTIONS: Record<ComponentLineKind, string> = {
  energy: 'Energy charge',
  time: 'Time charge',
  sessionFee: 'Session fee',
  idleFee: 'Idle fee',
  reservationFee: 'Reservation fee',
};

const DIMENSION_KINDS: Record<CostDimension, ComponentLineKind> = {
  energyCostCents: 'energy',
  timeCostCents: 'time',
  sessionFeeCents: 'sessionFee',
  idleFeeCents: 'idleFee',
  reservationHoldingFeeCents: 'reservationFee',
};

/**
 * One line per billed component (energy, time, fees) of a cost tax line. The
 * tax of the line is spread over its components with dimensionAmounts, so the
 * lines carry exactly the tax the cost calculator charged, and on the gross
 * basis each line's net plus tax is exactly the gross amount charged for it.
 */
function componentLines(
  sessionId: string,
  line: CostTaxLine,
  segment: number | null,
  basis: TaxBasis,
): LineDraft[] {
  const amounts = dimensionAmounts(line, basis);
  return COST_DIMENSIONS.filter((d) => line[d] > 0).map((dimension) => {
    const kind = DIMENSION_KINDS[dimension];
    const base = COMPONENT_DESCRIPTIONS[kind];
    const description =
      segment != null && kind !== 'sessionFee' && kind !== 'reservationFee'
        ? `Segment ${String(segment)} ${base.toLowerCase()}`
        : base;
    const metadata: InvoiceLineMetadata =
      segment != null && kind !== 'sessionFee' && kind !== 'reservationFee'
        ? { kind, segment }
        : { kind };
    return {
      sessionId,
      description,
      metadata,
      taxRate: line.taxRate,
      netCents: amounts[dimension].netCents,
      taxCents: amounts[dimension].taxCents,
    };
  });
}

/** Component lines of a stored breakdown: per tariff segment, plus a split session's holding fee. */
function linesFromComponents(sessionId: string, breakdown: SessionCostBreakdown): LineDraft[] {
  return (breakdown.components ?? []).flatMap((group) =>
    group.taxLines.flatMap((line) =>
      componentLines(sessionId, line, group.segment, breakdown.basis),
    ),
  );
}

/**
 * One 'session' line per tax rate, describing the session as a whole. A
 * session charged nothing still gets one zero line, so it counts as invoiced.
 */
export function sessionSummaryLines(
  session: SessionForInvoice,
  taxLines: TaxLine[],
  timeZone: string,
): LineDraft[] {
  const lines = taxLines.length > 0 ? taxLines : [splitGrossByTaxRate(0, snapshotTaxRate(session))];
  const energyWh = session.energyDeliveredWh != null ? Number(session.energyDeliveredWh) : 0;
  const sessionDate = session.endedAt != null ? zonedDay(session.endedAt, timeZone) : 'unknown';
  const description = `Charging session ${sessionDate} (${(energyWh / 1000).toFixed(2)} kWh)`;
  return lines.map((line) => ({
    sessionId: session.id,
    description,
    metadata: { kind: 'session', sessionDate, energyWh },
    taxRate: line.taxRate,
    netCents: line.netCents,
    taxCents: line.taxCents,
  }));
}

/**
 * The line of a reservation fee charge. The fee was priced net and charged
 * with tax at one rate, so its gross splits back exactly (splitGrossByTaxRate).
 */
function feeLine(
  paymentRecordId: number,
  chargeType: string,
  grossCents: number,
  taxRate: number,
  chargedAt: Date,
  timeZone: string,
): LineDraft {
  const noShow = chargeType === 'reservation_no_show';
  const split = splitGrossByTaxRate(grossCents, taxRate);
  return {
    sessionId: null,
    paymentRecordId,
    description: noShow ? 'Reservation no-show fee' : 'Reservation cancellation fee',
    metadata: {
      kind: noShow ? 'noShowFee' : 'cancellationFee',
      chargeDate: zonedDay(chargedAt, timeZone),
    },
    chargedAt,
    taxRate: split.taxRate,
    netCents: split.netCents,
    taxCents: split.taxCents,
  };
}

function grossOf(lines: LineDraft[]): number {
  return taxTotals(lines).grossCents;
}

/**
 * Line items of a single-session invoice: one line per billed component (per
 * tariff segment for split sessions) when the stored breakdown has its
 * components, otherwise one line per tax rate.
 */
function singleSessionLines(session: SessionForInvoice, timeZone: string): LineDraft[] {
  const breakdown = sessionCostBreakdown(session);
  const lines = linesFromComponents(session.id, breakdown);
  if (lines.length > 0 && grossOf(lines) === session.finalCostCents) return lines;
  return sessionSummaryLines(session, breakdown.taxLines, timeZone);
}

// Account sessions (charge on account) without a payment record are billed
// to their fleet on the fleet invoice, never on a driver invoice (P11: the
// query and the claim). One with a payment record (an operator hold) was paid
// by card: the fleet invoice skips it, so a driver invoice may bill it.
const sessionNotOnAccount = sql`NOT (${chargingSessions.billingMode} IS NOT DISTINCT FROM 'account'
  AND NOT EXISTS (SELECT 1 FROM payment_records apr WHERE apr.session_id = ${chargingSessions.id} AND ${sql.raw(standingPaymentSql('apr'))}))`;

// A session whose payment the provider has not answered for may be paid already: no driver
// invoice bills it until the answer is known, or it would be paid twice.
const sessionPaymentAnswered = sql`NOT EXISTS (SELECT 1 FROM payment_records wpr
  WHERE wpr.session_id = ${chargingSessions.id} AND ${sql.raw(paymentUnansweredSql('wpr'))})`;

/** Which sessions a driver invoice may take. */
const driverInvoiceMayTake = sql`(${sessionNotOnAccount} AND ${sessionPaymentAnswered})`;

/** Thrown when a session of the invoice is already on another invoice. */
export function alreadyInvoicedError(): Error {
  return new AppError('Session is already invoiced', 409, 'SESSION_ALREADY_INVOICED');
}

/** Thrown while the payment provider has not said whether a session of the invoice was paid. */
function paymentNotConfirmedError(): Error {
  return new AppError(
    'The payment provider has not said yet whether this session was paid',
    409,
    'SESSION_PAYMENT_NOT_CONFIRMED',
  );
}

/** Thrown when a reservation fee charge of the invoice is already on another invoice. */
function feeAlreadyInvoicedError(): Error {
  return new AppError(
    'Reservation fee is already invoiced',
    409,
    'RESERVATION_FEE_ALREADY_INVOICED',
  );
}

/** What a fleet invoice adds to the invoice header (features/fleet-billing.md). */
export interface FleetInvoiceHeader {
  fleetId: string;
  /** First day of the billed month (YYYY-MM-DD). */
  periodStart: string;
  /** Last day of the billed month (YYYY-MM-DD). */
  periodEnd: string;
  /** The fleet billing profile's bill-to block at issue. */
  billTo: Record<string, unknown>;
  /** Language of the invoice PDF and email. */
  language: string;
  /** A member invoice: billed to `driverId` for their sessions on the fleet's account. */
  memberBilled?: boolean;
  /**
   * The fleet's reverse charge setting, read under the fleet lock (fleet
   * invoices only). The issue applies it only to a cross-border supply
   * (`decideReverseCharge`).
   */
  reverseCharge?: boolean;
  /** The fleet's e-invoice buyer details (fleet invoices only). */
  einvoice?: FleetEInvoiceBuyer | null;
}

/** The transaction an invoice is inserted in. */
export type InvoiceTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The invoice would be issued over another total than the one the caller was shown. */
export class InvoiceTotalChangedError extends AppError {
  readonly totalCents: number;
  readonly currency: string;
  constructor(totalCents: number, currency: string) {
    super(
      'The total of the invoice changed since you were shown it. Check the new total, then issue the invoice.',
      409,
      'INVOICE_TOTAL_CHANGED',
    );
    this.name = 'InvoiceTotalChangedError';
    this.totalCents = totalCents;
    this.currency = currency;
  }
}

/** The payment of a session as an invoice read it. */
interface SessionPaymentRead {
  id: string;
  paymentStatus?: string | null;
  paymentCapturedCents?: number | null;
}

/** A payment went through (or was refused) while the invoice was built: it is built again. */
class PaymentsChangedError extends AppError {
  constructor() {
    super(
      'The payments of these sessions just changed. Try again.',
      409,
      'INVOICE_PAYMENTS_CHANGED',
    );
    this.name = 'PaymentsChangedError';
  }
}

/** Compares the payments of locked sessions with what the invoice was built from. */
async function assertPaymentsUnchanged(
  tx: InvoiceTx,
  read: ReadonlyArray<SessionPaymentRead>,
): Promise<void> {
  const now = await tx
    .select({
      sessionId: paymentRecords.sessionId,
      status: paymentRecords.status,
      capturedCents: paymentRecords.capturedAmountCents,
    })
    .from(paymentRecords)
    .where(
      inArray(
        paymentRecords.sessionId,
        read.map((s) => s.id),
      ),
    );
  const bySession = new Map(now.map((row) => [row.sessionId, row]));
  for (const { id, paymentStatus, paymentCapturedCents } of read) {
    const row = bySession.get(id);
    const same =
      (row?.status ?? null) === (paymentStatus ?? null) &&
      (row?.capturedCents ?? null) === (paymentCapturedCents ?? null);
    if (!same) throw new PaymentsChangedError();
  }
}

/** Builds and inserts a driver invoice, again when a payment of its sessions changed meanwhile. */
async function insertDriverInvoice(
  build: () => Promise<InsertInvoiceInput>,
): Promise<InvoiceWithLineItems> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await insertInvoice(await build());
    } catch (err) {
      if (!(err instanceof PaymentsChangedError) || attempt === 3) throw err;
    }
  }
}

export interface InsertInvoiceInput {
  driverId: string | null;
  currency: string;
  lines: LineDraft[];
  /** What the sessions and fees were charged: the lines must sum to it. */
  chargedCents: number;
  status: 'paid' | 'issued';
  /** Days from issue to the due date; default the invoice.paymentTermsDays setting. */
  paymentTermsDays?: number | null;
  /**
   * The issue date; default now. A fleet with the `period_end` invoice date
   * passes the last day of the billed month. The due date and the number
   * prefix follow it.
   */
  issuedAt?: Date;
  /** Set on a fleet invoice. */
  fleet?: FleetInvoiceHeader;
  /**
   * Which sessions the claim may take besides the claim column and the
   * line-item guard. Default: sessions not billed on account (driver invoices).
   */
  sessionClaimGuard?: SQL;
  /**
   * What the payments of the sessions said when the invoice was built (paid or not, and so
   * `status`). Another one at the claim refuses the invoice (`PaymentsChangedError`).
   */
  payments?: ReadonlyArray<SessionPaymentRead>;
  /** The total the caller was shown: another one refuses the invoice (InvoiceTotalChangedError). */
  expectedTotalCents?: number | undefined;
}

/**
 * Insert an invoice and its lines in one transaction, and claim its sessions
 * for it: each session's invoice_id is set only while it is null, so a session
 * claimed by a concurrent invoice rolls this one back. The header holds the
 * sum of the lines; it must equal the amount the sessions and fees were
 * charged.
 */
export async function insertInvoice(input: InsertInvoiceInput): Promise<InvoiceWithLineItems> {
  assertLinesMatchCharged(input.lines, input.chargedCents);
  const { snapshot, ledgerAudit, ...created } = await db.transaction((tx) =>
    insertInvoiceWithSnapshot(tx, input),
  );
  await writeLedgerAudit(ledgerAudit, SYSTEM_LEDGER_ACTOR, logger);
  // After the commit: making the e-invoice never undoes or delays the invoice.
  if (decidedEInvoiceFormat(snapshot) != null) await generateIssuedEInvoice(created.invoice.id);
  return created;
}

/**
 * The undiscounted gross of the lines (each line's list net and tax, or its
 * net and tax without a discount) must equal what the sessions and fees were
 * charged, so a discount never hides a billing gap.
 */
function assertLinesMatchCharged(lines: LineDraft[], chargedCents: number): void {
  const grossCents = lines.reduce(
    (sum, line) =>
      sum +
      (line.discount != null
        ? line.discount.listNetCents + line.discount.listTaxCents
        : line.netCents + line.taxCents),
    0,
  );
  if (grossCents !== chargedCents) {
    throw new Error(
      `Invoice lines total ${String(grossCents)} but the sessions were charged ${String(chargedCents)}`,
    );
  }
}

/**
 * Runs the insert of a numbered invoice or credit note. A number another
 * series already issued fails it with INVOICE_NUMBER_TAKEN (409); the
 * transaction rolls back, so the number goes back to its counter.
 */
export async function insertNumbered<T>(
  invoiceNumber: string,
  insert: () => Promise<T>,
): Promise<T> {
  try {
    return await insert();
  } catch (err: unknown) {
    throw invoiceNumberTakenError(err, invoiceNumber) ?? err;
  }
}

/**
 * insertInvoice inside the caller's transaction, for a caller that locks and
 * reads its sessions in the same transaction first (the fleet invoice): the
 * number is allocated after those reads, so a claim the caller made certain
 * never gives a number back. An invoice created paid returns the audit rows of
 * its provider payment, which the caller writes after its commit
 * (`writeLedgerAudit`).
 */
export async function insertInvoiceInTransaction(
  tx: InvoiceTx,
  input: InsertInvoiceInput,
): Promise<InvoiceWithLineItems & { reverseCharge: boolean; ledgerAudit: LedgerAuditEntry[] }> {
  const { invoice, lineItems, snapshot, ledgerAudit } = await insertInvoiceWithSnapshot(tx, input);
  return { invoice, lineItems, reverseCharge: snapshot.reverseCharge, ledgerAudit };
}

async function insertInvoiceWithSnapshot(
  tx: InvoiceTx,
  input: InsertInvoiceInput,
): Promise<
  InvoiceWithLineItems & { snapshot: InvoiceSnapshotData; ledgerAudit: LedgerAuditEntry[] }
> {
  const { driverId, currency, chargedCents, status } = input;
  assertLinesMatchCharged(input.lines, chargedCents);
  const business = input.fleet != null && input.fleet.memberBilled !== true;
  const reverseChargeDecision = await reverseChargeAtIssue(
    tx,
    business && input.fleet?.reverseCharge === true,
    billToCountry(input.fleet?.billTo),
  );
  const reverseCharge = reverseChargeDecision.applies;
  const lines = reverseCharge ? reverseChargeLines(input.lines) : input.lines;
  const totals = taxTotals(lines);
  // Before a number is taken.
  if (input.expectedTotalCents != null && input.expectedTotalCents !== totals.grossCents) {
    throw new InvoiceTotalChangedError(totals.grossCents, currency);
  }

  const now = input.issuedAt ?? new Date();
  const termsDays = input.paymentTermsDays ?? (await getInvoicePaymentTermsDays());
  const dueAt = addZonedDays(now, termsDays, await getSystemTimezone());
  const sessionIds = [
    ...new Set(lines.map((line) => line.sessionId).filter((id): id is string => id != null)),
  ];
  const feeRecordIds = [
    ...new Set(lines.map((line) => line.paymentRecordId).filter((id): id is number => id != null)),
  ];
  const claimGuard = input.sessionClaimGuard ?? driverInvoiceMayTake;

  // One read of the template revision: its numbering names the number and the snapshot names it.
  const revision = await resolveTemplateRevision(
    tx,
    input.fleet != null
      ? { kind: 'fleet', fleetId: input.fleet.fleetId }
      : { kind: 'driver', driverId },
  );
  const { number: invoiceNumber } = await allocateInvoiceNumber(tx, {
    kind: 'invoice',
    numbering: revision.document.numbering,
    issuedAt: now,
    templateRevisionId: revision.id,
  });
  // Inserted issued: an invoice created paid moves to paid through the payment ledger
  // below, with its provider payment, in this transaction.
  const [inserted] = await insertNumbered(invoiceNumber, () =>
    tx
      .insert(invoices)
      .values({
        invoiceNumber,
        driverId,
        status: 'issued',
        issuedAt: now,
        dueAt,
        currency,
        subtotalCents: totals.netCents,
        taxCents: totals.taxCents,
        totalCents: totals.grossCents,
        ...(input.fleet != null
          ? {
              fleetId: input.fleet.fleetId,
              periodStart: input.fleet.periodStart,
              periodEnd: input.fleet.periodEnd,
              billTo: input.fleet.billTo,
              language: input.fleet.language,
              memberBilled: input.fleet.memberBilled === true,
            }
          : {}),
      })
      .returning(),
  );
  announceInvoiceChange();
  if (inserted == null) throw new Error('Failed to create invoice');
  let invoice = inserted;
  if (reverseChargeDecision.refusal != null) {
    logger.warn(
      {
        invoiceNumber,
        fleetId: input.fleet?.fleetId,
        refusal: reverseChargeDecision.refusal,
        buyerCountry: reverseChargeDecision.buyerCountry,
        sellerCountry: reverseChargeDecision.sellerCountry,
      },
      'Fleet has reverse charge on but the supply is not cross-border: the invoice bills VAT',
    );
    raiseInvoiceIssueAlert({
      kind: 'reverse_charge_not_applied',
      invoiceNumber,
      templateRevisionId: revision.id,
      details: {
        fleetId: input.fleet?.fleetId ?? null,
        refusal: reverseChargeDecision.refusal,
        buyerCountry: reverseChargeDecision.buyerCountry,
        sellerCountry: reverseChargeDecision.sellerCountry,
      },
    });
  }

  if (sessionIds.length > 0) {
    // Before the open charges are looked for: a charge locks the session too (I10), so either
    // it is seen here, or it sees this invoice.
    await tx
      .select({ id: chargingSessions.id })
      .from(chargingSessions)
      .where(inArray(chargingSessions.id, sessionIds))
      .orderBy(asc(chargingSessions.id))
      .for('update');
    const claimed = await tx
      .update(chargingSessions)
      .set({ invoiceId: invoice.id })
      .where(
        and(
          inArray(chargingSessions.id, sessionIds),
          isNull(chargingSessions.invoiceId),
          claimGuard,
        ),
      )
      .returning({ id: chargingSessions.id });
    if (claimed.length !== sessionIds.length) {
      const [waits] = await tx
        .select({ id: chargingSessions.id })
        .from(chargingSessions)
        .where(and(inArray(chargingSessions.id, sessionIds), sql`NOT ${sessionPaymentAnswered}`))
        .limit(1);
      throw waits == null ? alreadyInvoicedError() : paymentNotConfirmedError();
    }
    // After the claim: it found no open charge, and none can start while the session is locked,
    // so what the payments say now is final.
    if (input.payments != null) await assertPaymentsUnchanged(tx, input.payments);
  }
  const claimedFees = await claimFeeRecordsForInvoice(tx, feeRecordIds, invoice.id);
  if (claimedFees.length !== feeRecordIds.length) throw feeAlreadyInvoicedError();

  const sessionDetails = await loadSessionDetails(tx, sessionIds);
  const lineItems =
    lines.length > 0
      ? await tx
          .insert(invoiceLineItems)
          .values(
            lines.map((line) => ({
              invoiceId: invoice.id,
              sessionId: line.sessionId,
              description: line.description,
              quantity: '1',
              unitPriceCents: line.netCents,
              totalCents: line.netCents,
              taxCents: line.taxCents,
              taxRate: String(line.taxRate),
              paymentRecordId: line.paymentRecordId ?? null,
              metadata: withSessionDetails(line, sessionDetails),
              ...lineDiscountColumns(line.discount),
            })),
          )
          .returning()
      : [];

  let ledgerAudit: LedgerAuditEntry[] = [];
  if (status === 'paid') {
    ({ invoice, audit: ledgerAudit } = await allocateProviderPayment(tx, invoice, now));
  }

  const snapshot = await writeIssueSnapshot(tx, {
    invoiceId: invoice.id,
    revision,
    driverId,
    fleet:
      input.fleet != null
        ? {
            fleetId: input.fleet.fleetId,
            billTo: input.fleet.billTo,
            language: input.fleet.language,
            business,
            reverseCharge,
            einvoice: business ? (input.fleet.einvoice ?? null) : null,
          }
        : undefined,
    status,
    paymentTermsDays: termsDays,
    sessionIds,
    feeDates: lines.map((line) => line.chargedAt).filter((at): at is Date => at != null),
  });
  assertInvoiceRulesMet({
    invoiceId: invoice.id,
    invoiceNumber,
    templateRevisionId: revision.id,
    document: revision.document,
    snapshot,
    invoice,
    lines: lineItems,
  });
  return { invoice, lineItems, snapshot, ledgerAudit };
}

/** The country of a stored bill-to block, or null. */
function billToCountry(billTo: Record<string, unknown> | undefined): string | null {
  const country = billTo?.['country'];
  return typeof country === 'string' ? country : null;
}

/**
 * The lines of a reverse charge invoice: the buyer accounts for the VAT, so
 * each line bills its net (after any discount) at 0 %, whatever the tariff
 * charged. Called after the lines were matched against the charged cost.
 */
export function reverseChargeLines(lines: LineDraft[]): LineDraft[] {
  return lines.map((line) => ({
    ...line,
    taxRate: 0,
    taxCents: 0,
    ...(line.discount != null ? { discount: { ...line.discount, listTaxCents: 0 } } : {}),
  }));
}

function withSessionDetails(
  line: LineDraft,
  details: Map<string, InvoiceLineSessionDetails>,
): InvoiceLineMetadata {
  const session = line.sessionId != null ? details.get(line.sessionId) : undefined;
  return session != null ? { ...line.metadata, session } : line.metadata;
}

/** The discount columns of a line: the frozen rule and list amounts, or none. */
export function lineDiscountColumns(discount: LineDiscount | null | undefined): {
  listNetCents: number | null;
  listTaxCents: number | null;
  discountCents: number;
  discountKind: 'percent' | 'fixed' | null;
  discountPercent: string | null;
  discountFixedCents: number | null;
  discountLabel: string | null;
} {
  if (discount == null) {
    return {
      listNetCents: null,
      listTaxCents: null,
      discountCents: 0,
      discountKind: null,
      discountPercent: null,
      discountFixedCents: null,
      discountLabel: null,
    };
  }
  const { rule } = discount;
  return {
    listNetCents: discount.listNetCents,
    listTaxCents: discount.listTaxCents,
    discountCents: discount.discountCents,
    discountKind: rule.kind,
    discountPercent: rule.kind === 'percent' ? rule.percent : null,
    discountFixedCents: rule.kind === 'fixed' ? rule.fixedCents : null,
    discountLabel: rule.label,
  };
}

export function createSessionInvoice(sessionId: string): Promise<InvoiceWithLineItems> {
  return insertDriverInvoice(() => sessionInvoiceInput(sessionId));
}

async function sessionInvoiceInput(sessionId: string): Promise<InsertInvoiceInput> {
  const [row] = await db
    .select({
      ...sessionColumns,
      ...sessionPaymentColumns,
      finalCostCents: chargingSessions.finalCostCents,
      currency: sessionCurrencySql(),
      status: chargingSessions.status,
      billingMode: chargingSessions.billingMode,
      paymentUnanswered: sql<boolean>`${sql.raw(paymentUnansweredSql('payment_records'))}`,
    })
    .from(chargingSessions)
    .leftJoin(paymentRecords, eq(paymentRecords.sessionId, chargingSessions.id))
    .where(eq(chargingSessions.id, sessionId));

  if (row == null) {
    throw new AppError('Session not found', 404, 'SESSION_NOT_FOUND');
  }

  if (row.status !== 'completed') {
    throw new AppError('Session is not completed', 400, 'INVOICE_CREATION_FAILED');
  }

  if (row.billingMode === 'account' && row.paymentStatus == null) {
    throw new AppError('Session is billed to a fleet account', 400, 'INVOICE_CREATION_FAILED');
  }

  // A completed session with null finalCostCents indicates the cost-calc
  // path in event-projections never ran (or threw and was swallowed). Issuing
  // a $0 invoice here would silently bill the driver nothing for a
  // successful charge -- worse than failing loudly. The operator needs to
  // resolve the underlying cost-calc gap before an invoice can be issued.
  if (row.finalCostCents == null) {
    throw new AppError(
      `Session ${sessionId} has no finalCostCents; cannot invoice an uncosted session`,
      400,
      'INVOICE_CREATION_FAILED',
    );
  }

  if (row.invoiceId != null) {
    throw alreadyInvoicedError();
  }

  if (row.paymentUnanswered) throw paymentNotConfirmedError();

  const session: SessionForInvoice = { ...row, finalCostCents: row.finalCostCents };
  const lines = singleSessionLines(session, await getSystemTimezone());
  return {
    driverId: session.driverId,
    currency: row.currency,
    lines,
    chargedCents: session.finalCostCents,
    status: invoiceStatusFor([session]),
    payments: [session],
  };
}

/**
 * The billed time of an aggregated invoice: whole company days end at the
 * midnight after the last one (`zonedDayRange`), a range given as instants
 * includes its last instant.
 */
export type InvoiceRange = { startsAt: Date; endsAt: Date } | { startsAt: Date; lastInstant: Date };

/** What the driver invoice of a range would bill, and its total before it is issued. */
export interface AggregatedInvoicePreview {
  currency: string;
  sessionCount: number;
  feeCount: number;
  totalCents: number;
  /** Sessions of the range left out because the payment provider has not said whether they are paid. */
  waitingSessionCount: number;
  /** The first and the last day they ended on (YYYY-MM-DD, company time zone), null without one. */
  waitingFrom: string | null;
  waitingTo: string | null;
}

/** What createAggregatedInvoice would bill now. Reads only, the same refusal without sessions. */
export async function previewAggregatedInvoice(
  driverId: string,
  range: InvoiceRange,
): Promise<AggregatedInvoicePreview> {
  const waiting = await waitingSessions(driverId, range);
  let draft: AggregatedInvoiceDraft;
  try {
    draft = await aggregatedInvoiceDraft(driverId, range);
  } catch (err) {
    // Nothing to bill yet, and the reason is known: the preview says it.
    const none = err instanceof AppError && err.code === 'INVOICE_NO_SESSIONS';
    if (!none || waiting.waitingSessionCount === 0) throw err;
    const currency = await getCompanyCurrency();
    return { ...waiting, currency, sessionCount: 0, feeCount: 0, totalCents: 0 };
  }
  return {
    ...waiting,
    currency: draft.currency,
    sessionCount: draft.sessions.length,
    feeCount: draft.feeCount,
    totalCents: taxTotals(draft.lines).grossCents,
  };
}

export async function createAggregatedInvoice(
  driverId: string,
  range: InvoiceRange,
  options: { expectedTotalCents?: number | undefined } = {},
): Promise<InvoiceWithLineItems> {
  return insertDriverInvoice(async () => {
    const draft = await aggregatedInvoiceDraft(driverId, range);
    return {
      driverId,
      currency: draft.currency,
      lines: draft.lines,
      chargedCents: draft.chargedCents,
      status: invoiceStatusFor(draft.sessions),
      payments: draft.sessions,
      expectedTotalCents: options.expectedTotalCents,
    };
  });
}

/** The sessions of the range that wait for the payment provider, and their days. */
async function waitingSessions(
  driverId: string,
  range: InvoiceRange,
): Promise<Pick<AggregatedInvoicePreview, 'waitingSessionCount' | 'waitingFrom' | 'waitingTo'>> {
  const [row] = await db
    .select({
      count: sql<number>`count(*)::int`,
      first: sql<Date | string | null>`min(${chargingSessions.endedAt})`,
      last: sql<Date | string | null>`max(${chargingSessions.endedAt})`,
    })
    .from(chargingSessions)
    .where(
      and(
        eq(chargingSessions.driverId, driverId),
        eq(chargingSessions.status, 'completed'),
        inRangeOf(range)(chargingSessions.endedAt),
        isNull(chargingSessions.invoiceId),
        sessionNotOnAccount,
        sql`NOT ${sessionPaymentAnswered}`,
      ),
    );
  const timeZone = await getSystemTimezone();
  const day = (at: Date | string | null | undefined): string | null =>
    at == null ? null : zonedDay(new Date(at), timeZone);
  return {
    waitingSessionCount: row?.count ?? 0,
    waitingFrom: day(row?.first),
    waitingTo: day(row?.last),
  };
}

/** Whether an instant lies in the billed time. */
function inRangeOf(range: InvoiceRange): (column: AnyColumn) => SQL | undefined {
  return (column) =>
    'lastInstant' in range
      ? and(gte(column, range.startsAt), lte(column, range.lastInstant))
      : and(gte(column, range.startsAt), lt(column, range.endsAt));
}

interface AggregatedInvoiceDraft {
  currency: string;
  lines: LineDraft[];
  sessions: SessionForInvoice[];
  feeCount: number;
  chargedCents: number;
}

async function aggregatedInvoiceDraft(
  driverId: string,
  range: InvoiceRange,
): Promise<AggregatedInvoiceDraft> {
  const timeZone = await getSystemTimezone();
  const inRange = inRangeOf(range);
  // Sessions billed in another currency stay uninvoiced here; they can still be invoiced one by one.
  const currency = await getCompanyCurrency();
  const rows = await db
    .select({
      ...sessionColumns,
      ...sessionPaymentColumns,
      finalCostCents: chargingSessions.finalCostCents,
    })
    .from(chargingSessions)
    .leftJoin(paymentRecords, eq(paymentRecords.sessionId, chargingSessions.id))
    .where(
      and(
        eq(chargingSessions.driverId, driverId),
        eq(chargingSessions.status, 'completed'),
        // Skip uncosted sessions instead of silently aggregating them at $0.
        // A completed session with null finalCostCents is a cost-calc gap
        // that needs operator triage; rolling it into a monthly invoice would
        // hide the problem. Operators noticing fewer sessions than expected
        // can investigate the unbilled ones individually.
        isNotNull(chargingSessions.finalCostCents),
        inRange(chargingSessions.endedAt),
        isNull(chargingSessions.invoiceId),
        driverInvoiceMayTake,
        inCompanyCurrency(chargingSessions.currency, currency),
      ),
    )
    .orderBy(asc(chargingSessions.endedAt));

  // Reservation cancellation and no-show fees charged in the range and not
  // invoiced yet, at the tax rate they were charged with.
  const fees = await db
    .select({
      id: paymentRecords.id,
      chargeType: paymentRecords.chargeType,
      capturedAmountCents: paymentRecords.capturedAmountCents,
      taxRate: paymentRecords.taxRate,
      createdAt: paymentRecords.createdAt,
    })
    .from(paymentRecords)
    .where(
      and(
        eq(paymentRecords.driverId, driverId),
        ne(paymentRecords.chargeType, 'session'),
        inArray(paymentRecords.status, ['captured', 'partially_refunded', 'refunded']),
        isNotNull(paymentRecords.capturedAmountCents),
        inRange(paymentRecords.createdAt),
        isNull(paymentRecords.invoiceId),
        inCompanyCurrency(paymentRecords.currency, currency),
      ),
    )
    .orderBy(asc(paymentRecords.createdAt));

  if (rows.length === 0 && fees.length === 0) {
    throw new AppError(
      'No uninvoiced sessions found for this driver in the given date range',
      400,
      'INVOICE_NO_SESSIONS',
    );
  }

  const lines: LineDraft[] = [];
  const sessions: SessionForInvoice[] = [];
  let chargedCents = 0;
  for (const row of rows) {
    const session: SessionForInvoice = { ...row, finalCostCents: row.finalCostCents ?? 0 };
    sessions.push(session);
    chargedCents += session.finalCostCents;
    lines.push(...sessionSummaryLines(session, sessionCostBreakdown(session).taxLines, timeZone));
  }
  for (const fee of fees) {
    const gross = fee.capturedAmountCents ?? 0;
    chargedCents += gross;
    lines.push(
      feeLine(fee.id, fee.chargeType, gross, Number(fee.taxRate ?? 0), fee.createdAt, timeZone),
    );
  }

  return { currency, lines, sessions, feeCount: fees.length, chargedCents };
}

export async function getInvoice(invoiceId: string): Promise<InvoiceDetail | null> {
  const [invoice] = await db.select().from(invoices).where(eq(invoices.id, invoiceId));

  if (invoice == null) {
    return null;
  }

  const lineItems = await db
    .select()
    .from(invoiceLineItems)
    .where(eq(invoiceLineItems.invoiceId, invoiceId))
    .orderBy(asc(invoiceLineItems.id));

  let driver: InvoiceDriver | null = null;
  if (invoice.driverId != null) {
    const [row] = await db
      .select({
        id: drivers.id,
        firstName: drivers.firstName,
        lastName: drivers.lastName,
        email: drivers.email,
        language: drivers.language,
      })
      .from(drivers)
      .where(eq(drivers.id, invoice.driverId));
    driver = row ?? null;
  }

  const taxBreakdown = taxBreakdownWithGross(
    lineItems.map((item) => ({
      taxRate: Number(item.taxRate),
      netCents: item.totalCents,
      taxCents: item.taxCents,
    })),
  );

  let fleet: InvoiceFleet | null = null;
  if (invoice.fleetId != null) {
    const [row] = await db
      .select({ id: fleets.id, name: fleets.name })
      .from(fleets)
      .where(eq(fleets.id, invoice.fleetId));
    fleet = row ?? null;
  }

  let creditedInvoice: InvoiceReference | null = null;
  if (invoice.creditedInvoiceId != null) {
    const [row] = await db
      .select({ ...referenceColumns, timeZone: invoiceSnapshots.timeZone })
      .from(invoices)
      .leftJoin(invoiceSnapshots, eq(invoiceSnapshots.invoiceId, invoices.id))
      .where(eq(invoices.id, invoice.creditedInvoiceId));
    creditedInvoice = row ?? null;
  }
  let creditNote: InvoiceReference | null = null;
  if (invoice.status === 'credited') {
    const [row] = await db
      .select(referenceColumns)
      .from(invoices)
      .where(eq(invoices.creditedInvoiceId, invoice.id));
    creditNote = row ?? null;
  }

  const snapshot = await loadInvoiceSnapshot(invoice.id);

  return { invoice, lineItems, driver, fleet, taxBreakdown, creditedInvoice, creditNote, snapshot };
}

export interface InvoiceChange {
  before: Invoice;
  invoice: Invoice;
}

export interface VoidResult extends InvoiceChange {
  /** Sessions the void released, so they can be invoiced again. */
  releasedSessionIds: string[];
  /** Reservation fee charges (payment record ids) the void released. */
  releasedFeeRecordIds: number[];
}

function notVoidableError(status: Invoice['status']): AppError {
  return new AppError(
    `Only a draft invoice can be voided; this invoice is ${status}. Issue a credit note to correct an issued invoice`,
    409,
    'INVOICE_NOT_VOIDABLE',
  );
}

/**
 * Marks a draft invoice void and releases its sessions and reservation fee
 * charges (invoice_id back to null), in one transaction, so they can be
 * invoiced again. An issued, paid or credited invoice and a credit note are
 * never voided (GoBD): INVOICE_NOT_VOIDABLE (409); a credit note corrects an
 * issued invoice. Voiding an already void invoice changes nothing: before and
 * invoice are the same row and nothing is released. Null when the invoice does
 * not exist.
 */
export async function voidInvoice(invoiceId: string): Promise<VoidResult | null> {
  return db.transaction(async (tx) => {
    // Locked, so a concurrent credit or void waits and this one sees its result.
    const [before] = await tx
      .select()
      .from(invoices)
      .where(eq(invoices.id, invoiceId))
      .for('update');
    if (before == null) return null;
    const unchanged = { before, invoice: before, releasedSessionIds: [], releasedFeeRecordIds: [] };
    if (before.status === 'void') return unchanged;
    if (before.status !== 'draft') throw notVoidableError(before.status);

    const [updated] = await tx
      .update(invoices)
      .set({ status: 'void', updatedAt: new Date() })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.status, 'draft')))
      .returning();
    announceInvoiceChange();
    // The row is locked, so its status cannot have changed since the select.
    if (updated == null) throw notVoidableError(before.status);

    const sessions = await tx
      .update(chargingSessions)
      .set({ invoiceId: null })
      .where(eq(chargingSessions.invoiceId, invoiceId))
      .returning({ id: chargingSessions.id });
    const releasedFeeRecordIds = await releaseInvoiceFeeRecords(tx, invoiceId);
    return {
      before,
      invoice: updated,
      releasedSessionIds: sessions.map((session) => session.id),
      releasedFeeRecordIds,
    };
  });
}

function notPayableError(status: Invoice['status']): AppError {
  if (status === 'paid') {
    return new AppError('Invoice is already paid', 409, 'INVOICE_ALREADY_PAID');
  }
  return new AppError(
    `Only an issued invoice can be marked paid; this invoice is ${status}`,
    409,
    'INVOICE_NOT_ISSUED',
  );
}

/** Thrown when an action for invoices targets a credit note. */
export function creditNoteError(): AppError {
  return new AppError(
    'This is a credit note; it cannot be marked paid or credited',
    409,
    'INVOICE_IS_CREDIT_NOTE',
  );
}

export interface MarkInvoicePaidInput {
  /** When the payment was received. */
  paidAt: Date;
  /** The operator's note of the payment, such as a bank transfer reference. */
  reference: string | null;
  /** How the money arrived; default bank_transfer. */
  method?: Exclude<ReceivedPaymentMethod, 'provider'>;
}

/**
 * Records a payment received outside EVtivity through the payment ledger: one
 * payment of the outstanding amount (only what a partially paid invoice still
 * owes), with the reference, allocated to the invoice, which moves to paid. A
 * paidAt before the issue time is a VALIDATION_ERROR (400). Throws
 * INVOICE_ALREADY_PAID (409) for a paid invoice, INVOICE_IS_CREDIT_NOTE (409)
 * for a credit note, and INVOICE_NOT_ISSUED (409) for a draft, void or credited
 * one, checked under the invoice lock, so a concurrent change is seen. Null
 * when the invoice does not exist.
 */
export async function markInvoicePaid(
  invoiceId: string,
  input: MarkInvoicePaidInput,
  actor: LedgerActor = SYSTEM_LEDGER_ACTOR,
): Promise<InvoiceChange | null> {
  const result = await payInvoiceOutstanding(
    invoiceId,
    {
      paidAt: input.paidAt,
      reference: input.reference,
      ...(input.method != null ? { method: input.method } : {}),
    },
    (before) => {
      if (before.kind === 'credit_note') throw creditNoteError();
      if (before.status !== 'issued') throw notPayableError(before.status);
      if (before.issuedAt != null && input.paidAt.getTime() < before.issuedAt.getTime()) {
        throw new AppError(
          'paidAt must not be before the invoice was issued',
          400,
          'VALIDATION_ERROR',
        );
      }
    },
    actor,
    logger,
  );
  return result == null ? null : { before: result.before, invoice: result.invoice };
}
