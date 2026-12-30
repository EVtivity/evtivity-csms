// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { sql, eq, and, or, count, inArray, ilike, gte, lte, type SQL } from 'drizzle-orm';
import {
  db,
  client,
  invoices,
  fleets,
  invoiceStatusEnum,
  INVOICE_KINDS,
  invoiceAuditLog,
  writeAudit,
  chargingSessions,
  chargingStations,
  drivers,
  invoiceOutstandingCentsSql,
  invoicePaymentStateSql,
  invoicePaymentMethodSql,
  invoicePaidByMethodSql,
  invoiceDriverNameSql,
  invoiceDriverOrFleetNameSql,
  invoiceRecipientNameSql,
  invoiceRecipientTypeIs,
  INVOICE_RECIPIENT_TYPES,
  getSystemTimezone,
  loadFleetBillingContacts,
} from '@evtivity/database';
import {
  dispatchDriverNotification,
  escapeLikePattern,
  notificationMoney,
  INVOICE_PAYMENT_STATES,
  RECEIVED_PAYMENT_METHODS,
  ValidationError,
  zonedDayRange,
} from '@evtivity/lib';
import { FINALIZED_INVOICES, OPEN_INVOICES } from '@evtivity/lib/finance-lists';
import { isIsoDay } from '@evtivity/lib/calendar-date';
import type { ServiceLogger } from '@evtivity/lib';
import { driverInvoiceEmailExtras } from '@evtivity/services/invoice-email-branding';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { invoiceListSort } from '../lib/sorts/invoice-list-sort.js';
import { paginatedResponse, itemResponse, errorWith } from '../lib/response-schemas.js';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { ALL_TEMPLATES_DIRS } from '@evtivity/services/template-dirs';
import { getObjectStorage } from '../services/storage.service.js';

import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { requireAllSiteAccess, userCanAccessSite } from '../lib/site-access.js';
import { getUserAccessScope, type UserAccess } from '../lib/fleet-scope.js';

export const invoiceListItem = z
  .object({
    id: z.string().describe('Invoice ID'),
    invoiceNumber: z
      .string()
      .describe(
        'Invoice or credit note number in the number pattern of its template, by default INV-YYYYMM-NNNN (invoices) and CN-YYYYMM-NNNN (credit notes), e.g. INV-202603-0042',
      ),
    driverId: z.string().nullable().describe('Driver ID this invoice is billed to'),
    fleetId: z
      .string()
      .nullable()
      .describe(
        'On a fleet invoice and its credit note: the billed fleet. Null on driver invoices',
      ),
    memberBilled: z
      .boolean()
      .describe(
        'A member invoice (or its credit note): an account invoice of fleetId addressed to the driver driverId instead of the fleet',
      ),
    periodStart: z
      .string()
      .nullable()
      .describe('On a fleet invoice: first day of the billed month (YYYY-MM-DD)'),
    periodEnd: z
      .string()
      .nullable()
      .describe('On a fleet invoice: last day of the billed month (YYYY-MM-DD)'),
    sentAt: z.coerce
      .date()
      .nullable()
      .describe(
        'When it was last emailed: to the fleet billing contacts (fleet invoice) or, on the detail response, to the driver',
      ),
    overdueNoticeSentAt: z.coerce
      .date()
      .nullable()
      .describe(
        'On a fleet invoice: when the overdue notice (invoice.FleetOverdue) went to the fleet billing contacts, null until then',
      ),
    fleetName: z.string().nullable().describe('Name of the billed fleet, null on driver invoices'),
    status: z
      .enum(invoiceStatusEnum.enumValues)
      .describe(
        'Invoice status (draft, issued, paid, void, credited). credited: a credit note credited the invoice in full',
      ),
    kind: z
      .enum(INVOICE_KINDS)
      .describe('invoice, or credit_note for a credit note that credits an invoice in full'),
    creditedInvoiceId: z
      .string()
      .nullable()
      .describe('On a credit note: the invoice it credits. Null on invoices'),
    issuedAt: z.coerce
      .date()
      .nullable()
      .describe('Timestamp when the invoice was issued to the driver'),
    dueAt: z.coerce.date().nullable().describe('Payment due timestamp'),
    currency: z.string().length(3).describe('ISO 4217 currency code'),
    subtotalCents: z
      .number()
      .int()
      .describe('Subtotal amount in cents (pre-tax), negative on a credit note'),
    taxCents: z.number().int().describe('Tax amount in cents, negative on a credit note'),
    totalCents: z
      .number()
      .int()
      .describe('Total amount in cents (subtotal + tax), negative on a credit note'),
    createdAt: z.coerce.date().describe('Timestamp when the invoice was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the invoice was last updated'),
  })
  .loose();

const invoiceFinanceListItem = invoiceListItem
  .extend({
    recipientName: z
      .string()
      .nullable()
      .describe(
        'Who the invoice is addressed to: the bill-to name printed on it, else the fleet name of a fleet invoice, else the driver name',
      ),
    driverName: z
      .string()
      .nullable()
      .describe('Name of the driver of a driver or member invoice, null on fleet invoices'),
    amountPaidCents: z
      .number()
      .int()
      .describe('Sum of the payments allocated to the invoice, in cents'),
    outstandingCents: z
      .number()
      .int()
      .describe(
        'What is still owed in cents: total minus the allocated sum on an issued invoice, else 0',
      ),
    paymentState: z
      .enum(INVOICE_PAYMENT_STATES)
      .nullable()
      .describe(
        'unpaid, partially_paid, paid or overdue; null on credit notes and on draft, void or credited invoices',
      ),
    paymentMethod: z
      .string()
      .nullable()
      .describe(
        'Method of the payments allocated to the invoice (bank_transfer, cash, direct_debit, card_external, provider, other), mixed when they differ, null without an allocation',
      ),
  })
  .loose();

const invoiceRecord = z
  .object({
    id: z.string().describe('Invoice ID'),
    invoiceNumber: z.string().describe('Human-readable invoice number'),
    driverId: z.string().nullable().describe('Driver ID this invoice is billed to'),
    fleetId: z
      .string()
      .nullable()
      .describe(
        'On a fleet invoice and its credit note: the billed fleet. Null on driver invoices',
      ),
    memberBilled: z
      .boolean()
      .describe(
        'A member invoice (or its credit note): an account invoice of fleetId addressed to the driver driverId instead of the fleet',
      ),
    periodStart: z
      .string()
      .nullable()
      .describe('On a fleet invoice: first day of the billed month (YYYY-MM-DD)'),
    periodEnd: z
      .string()
      .nullable()
      .describe('On a fleet invoice: last day of the billed month (YYYY-MM-DD)'),
    sentAt: z
      .string()
      .nullable()
      .describe(
        'When it was last emailed: to the fleet billing contacts (fleet invoice) or, on the detail response, to the driver',
      ),
    overdueNoticeSentAt: z
      .string()
      .nullable()
      .describe(
        'On a fleet invoice: when the overdue notice (invoice.FleetOverdue) went to the fleet billing contacts, null until then',
      ),
    billTo: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe(
        'On a fleet invoice: the bill-to block of the fleet billing profile at issue (name, street, city, state, zip, country, taxId)',
      ),
    language: z
      .string()
      .nullable()
      .describe('On a fleet invoice: the language of its PDF and email at issue'),
    status: z
      .enum(invoiceStatusEnum.enumValues)
      .describe('Invoice status (draft, issued, paid, void, credited)'),
    kind: z
      .enum(INVOICE_KINDS)
      .describe('invoice, or credit_note for a credit note that credits an invoice in full'),
    creditedInvoiceId: z
      .string()
      .nullable()
      .describe('On a credit note: the invoice it credits. Null on invoices'),
    creditReason: z
      .string()
      .nullable()
      .describe('On a credit note: the reason the operator gave. Null on invoices'),
    issuedAt: z.string().nullable().describe('Timestamp when the invoice was issued'),
    dueAt: z.string().nullable().describe('Timestamp when payment is due'),
    paidAt: z
      .string()
      .nullable()
      .describe(
        'When the invoice was paid in full: its issue time when every amount on it was already collected, or the payment date an operator recorded with mark paid. Null while unpaid and on invoices paid before this field existed',
      ),
    paymentReference: z
      .string()
      .nullable()
      .describe(
        'The reference an operator recorded for a payment received outside EVtivity, such as a bank transfer reference',
      ),
    currency: z.string().length(3).describe('ISO 4217 currency code'),
    subtotalCents: z
      .number()
      .int()
      .describe('Subtotal amount in cents (pre-tax), negative on a credit note'),
    taxCents: z.number().int().describe('Tax amount in cents, negative on a credit note'),
    totalCents: z
      .number()
      .int()
      .describe('Total amount in cents (subtotal + tax), negative on a credit note'),
    amountPaidCents: z
      .number()
      .int()
      .optional()
      .describe('Sum of the payments allocated to the invoice, in cents'),
    metadata: z.record(z.string(), z.unknown()).nullable().describe('Free-form invoice metadata'),
    createdAt: z.string().describe('Timestamp when the invoice was created'),
    updatedAt: z.string().describe('Timestamp when the invoice was last updated'),
  })
  .loose();

const invoiceLineItem = z
  .object({
    id: z.number().int().min(1).describe('Line item ID'),
    invoiceId: z.string().describe('Invoice ID this line item belongs to'),
    sessionId: z.string().nullable().describe('Charging session ID linked to this line item'),
    paymentRecordId: z
      .number()
      .int()
      .nullable()
      .describe(
        'Payment record of the reservation cancellation or no-show fee this line invoices, null on session lines',
      ),
    description: z.string().max(500).describe('Line item description'),
    quantity: z.string().describe('Quantity (numeric string)'),
    unitPriceCents: z
      .number()
      .int()
      .describe('Unit price in cents (tax excluded), negative on a credit note'),
    totalCents: z
      .number()
      .int()
      .describe('Line item net amount in cents (tax excluded), negative on a credit note'),
    taxCents: z
      .number()
      .int()
      .describe('Tax amount in cents for this line item, negative on a credit note'),
    taxRate: z
      .string()
      .describe('Tax rate of this line item as a decimal fraction string (0.19 is 19%)'),
    metadata: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe(
        'Line item metadata. kind (energy, time, sessionFee, idleFee, reservationFee, session, cancellationFee, noShowFee) says what the line bills; segment is the 1-based tariff segment of a split session; sessionDate and energyWh describe session lines; chargeDate is the charge date of a reservation fee line; on fleet invoices driverId, driverName and stationName describe session and idleFee lines, and idleMinutes is the idle time billed on an idleFee line (a session idle fee shown as its own line).',
      ),
    listNetCents: z
      .number()
      .int()
      .nullable()
      .describe(
        'A discounted line: the net before the discount, in cents; null without a discount',
      ),
    discountCents: z
      .number()
      .int()
      .describe('The discount of the line in cents, 0 without one (negative on a credit note)'),
    discountKind: z
      .enum(['percent', 'fixed'])
      .nullable()
      .describe(
        'The fleet discount rule frozen on the line at issue: percent or fixed per session, null for none',
      ),
    discountPercent: z.string().nullable().describe('Kind percent: the share, "12.50"'),
    discountFixedCents: z
      .number()
      .int()
      .nullable()
      .describe('Kind fixed: net cents per session the rule takes off'),
    discountLabel: z.string().nullable().describe('The label printed under the discounted line'),
    createdAt: z.string().describe('Timestamp when the line item was created'),
    sessionStationOcppId: z
      .string()
      .nullable()
      .optional()
      .describe('OCPP id of the station of the linked session, for display'),
    sessionStartedAt: z.coerce
      .date()
      .nullable()
      .optional()
      .describe('Start time of the linked session, for display'),
    sessionEnergyWh: z
      .number()
      .nullable()
      .optional()
      .describe('Energy the linked session delivered in Wh, for display; null while unknown'),
  })
  .loose();

const invoiceDriver = z
  .object({
    id: z.string().describe('Driver ID'),
    firstName: z.string().describe('Driver first name'),
    lastName: z.string().describe('Driver last name'),
    email: z.string().nullable().describe('Driver email address'),
    language: z.string().describe('Driver preferred language; the invoice PDF renders in it'),
  })
  .loose();

const invoiceTaxBreakdownLine = z
  .object({
    taxRate: z.number().min(0).describe('Tax rate as a fraction (0.19 is 19%)'),
    netCents: z.number().int().describe('Net amount taxed at this rate, in cents'),
    taxCents: z.number().int().describe('Tax amount at this rate, in cents'),
    grossCents: z.number().int().describe('Net amount plus tax at this rate, in cents'),
  })
  .loose();

const invoiceReference = z
  .object({
    id: z.string().describe('Invoice ID'),
    invoiceNumber: z.string().describe('Invoice or credit note number'),
    issuedAt: z.string().nullable().describe('When it was issued'),
    paidAt: z
      .string()
      .nullable()
      .describe(
        'When the credited invoice was paid; a refund of that money is made outside EVtivity',
      ),
  })
  .loose();

export const invoiceDetailItem = z
  .object({
    invoice: invoiceRecord.describe('Invoice header record'),
    lineItems: z.array(invoiceLineItem).describe('Line items associated with the invoice'),
    driver: invoiceDriver
      .nullable()
      .optional()
      .describe(
        'Driver this invoice is billed to (null when unassigned). Present on the detail response; omitted on create responses.',
      ),
    taxBreakdown: z
      .array(invoiceTaxBreakdownLine)
      .optional()
      .describe(
        'Net amount, tax rate, tax amount, and gross per tax rate, ordered by rate. Present on the detail response; omitted on create responses.',
      ),
    fleet: z
      .object({
        id: z.string().describe('Fleet ID'),
        name: z.string().describe('Fleet name'),
      })
      .loose()
      .nullable()
      .optional()
      .describe(
        'On a fleet invoice or its credit note: the billed fleet. Null otherwise. Present on the detail response.',
      ),
    fleetBillingContacts: z
      .array(z.string())
      .nullable()
      .optional()
      .describe(
        'On a fleet invoice or its credit note: the email addresses of the fleet billing contacts, the recipients of an email of it. Null on every other invoice and for a fleet user. Present on the detail response.',
      ),
    creditedInvoice: invoiceReference
      .nullable()
      .optional()
      .describe(
        'On a credit note: the invoice it credits. Null otherwise. Present on the detail response.',
      ),
    creditNote: invoiceReference
      .nullable()
      .optional()
      .describe(
        'On a credited invoice: the credit note that credited it. Null otherwise. Present on the detail response.',
      ),
    einvoice: z
      .object({
        format: z.enum(EINVOICE_FORMATS).describe('The e-invoice format decided at issue'),
        status: z
          .enum(['ready', 'missing'])
          .describe(
            'ready: stored and downloadable; missing: it could not be made yet (logged at error and retried daily, or made on download)',
          ),
        reason: z
          .enum(['default', 'mandate', 'choice'])
          .describe(
            "default: the default e-invoice format of the invoice settings; mandate and choice: invoices issued by earlier builds (the seller country's mandate, the customer's format)",
          ),
      })
      .nullable()
      .optional()
      .describe(
        'The e-invoice frozen on the invoice at issue (the default e-invoice format of the invoice settings). Null when the invoice has none. Present on the detail response.',
      ),
    einvoiceNotApplicable: z
      .enum(['buyer_country', 'buyer_endpoint'])
      .nullable()
      .optional()
      .describe(
        'Why the invoice got no e-invoice although a default format was set at issue: the recipient address has no known country, or the recipient has no e-invoice address for a network format. Null otherwise. Present on the detail response.',
      ),
    complianceProblems: z
      .array(z.enum(INVOICE_COMPLIANCE_PROBLEMS))
      .optional()
      .describe(
        'What the issued invoice lacks of the content German VAT law (§ 14 UStG) asks for: seller name, address or tax ID, the recipient address (fleet invoices and above 250 EUR), the service period, or an exemption note for a 0 % line. A warning only; the invoice stays valid. Present on the detail response.',
      ),
  })
  .loose();
import { authorize } from '../middleware/rbac.js';
import { sendAccountInvoiceEmail, wasEmailed } from '@evtivity/services/fleet-invoice-notice';
import {
  createSessionInvoice,
  createAggregatedInvoice,
  previewAggregatedInvoice,
  getInvoice,
  voidInvoice,
  markInvoicePaid,
} from '@evtivity/services/invoice.service';
import type {
  InvoiceDetail,
  InvoiceRange,
  InvoiceWithLineItems,
} from '@evtivity/services/invoice.service';
import { creditInvoice } from '@evtivity/services/credit-note.service';
import { generateInvoicePdf } from '@evtivity/services/invoice-pdf.service';
import { einvoiceStatus, invoiceFileStem } from '@evtivity/services/einvoice-store';
import { INVOICE_DOWNLOADS_PER_MINUTE, perUserRateLimit } from '../lib/per-user-rate-limit.js';
import { EINVOICE_FORMATS } from '@evtivity/lib/einvoice-countries';
import { LIST_SEARCH_MAX } from '@evtivity/lib/list-search';
import { sendEInvoice } from '../lib/einvoice-download.js';
import {
  INVOICE_COMPLIANCE_PROBLEMS,
  invoiceComplianceProblems,
} from '@evtivity/services/invoice-compliance';
import type { InvoiceComplianceProblem } from '@evtivity/services/invoice-compliance';
import type { StoredInvoiceSnapshot } from '@evtivity/services/invoice-snapshot';
import { loadTemplateRevision } from '@evtivity/services/invoice-template.service';
import {
  invoiceLastSentAt,
  wasInvoiceSent,
  writeInvoiceSentAudit,
} from '@evtivity/services/invoice-audit';
import type { InvoiceAuditActor, InvoiceAuditLogger } from '@evtivity/services/invoice-audit';

const invoiceIdParams = z.object({ id: ID_PARAMS.invoiceId.describe('Invoice ID') });
const sessionIdParams = z.object({
  sessionId: ID_PARAMS.sessionId.describe('Charging session ID'),
});

const invoiceListQuery = paginationQuery.extend({
  search: z
    .string()
    .max(LIST_SEARCH_MAX)
    .optional()
    .describe(
      'Start of an invoice or credit note number, or part of the recipient, driver or fleet name, ignoring case (at most 200 characters)',
    ),
  driverId: ID_PARAMS.driverId.optional().describe('Filter by driver ID'),
  fleetId: ID_PARAMS.fleetId.optional().describe('Filter by fleet ID (fleet invoices)'),
  status: z
    .enum([...invoiceStatusEnum.enumValues, FINALIZED_INVOICES])
    .optional()
    .describe(
      'Filter by invoice status; finalized: issued, paid or credited (no drafts, no void ones)',
    ),
  kind: z.enum(INVOICE_KINDS).optional().describe('Filter by kind: invoice or credit_note'),
  paymentState: z
    .enum([...INVOICE_PAYMENT_STATES, OPEN_INVOICES])
    .optional()
    .describe(
      'Filter by payment state (unpaid, partially_paid, paid, overdue, or open for every invoice with money outstanding). Credit notes and draft, void or credited invoices have none',
    ),
  recipientType: z
    .enum(INVOICE_RECIPIENT_TYPES)
    .optional()
    .describe(
      'Filter by recipient: driver (driver invoices), fleet (fleet invoices) or member (member invoices of a fleet addressed to a driver), with their credit notes',
    ),
  issuedFrom: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('Issued at or after this time (ISO 8601)'),
  issuedTo: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('Issued at or before this time (ISO 8601)'),
  dueFrom: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('Due at or after this time (ISO 8601)'),
  dueTo: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('Due at or before this time (ISO 8601)'),
  periodFrom: z.iso
    .date()
    .optional()
    .describe(
      'Billing period ends on or after this day (YYYY-MM-DD). Only fleet and member invoices have a billing period',
    ),
  periodTo: z.iso
    .date()
    .optional()
    .describe(
      'Billing period starts on or before this day (YYYY-MM-DD). Only fleet and member invoices have a billing period',
    ),
  paymentMethod: z
    .enum(RECEIVED_PAYMENT_METHODS)
    .optional()
    .describe('Invoices with money of this payment method allocated to them'),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional()
    .describe('Only invoices in this ISO 4217 currency'),
  ...invoiceListSort.query,
});

const creditNoteBody = z.object({
  reason: z
    .string()
    .max(500)
    .regex(/\S/)
    .describe(
      'Why the invoice is credited (at most 500 characters, not blank, surrounding spaces removed), printed on the credit note',
    ),
});

const markPaidBody = z.object({
  paidAt: z.iso
    .datetime({ offset: true })
    .describe('When the payment was received (ISO 8601). Must not be in the future'),
  reference: z
    .string()
    .max(200)
    .optional()
    .describe(
      'Payment reference, such as a bank transfer reference (at most 200 characters, surrounding spaces removed; empty means none)',
    ),
});

// Clock skew allowed between the client and the API for a payment date of now.
const PAID_AT_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

const aggregatedInvoiceRange = z.object({
  driverId: ID_PARAMS.driverId.describe('Driver ID to invoice'),
  startDate: z
    .union([z.iso.date(), z.iso.datetime()])
    .describe(
      'First day to bill (YYYY-MM-DD, from midnight in the company timezone), or the first instant (ISO 8601 date and time). Same form as endDate.',
    ),
  endDate: z
    .union([z.iso.date(), z.iso.datetime()])
    .describe(
      'Last day to bill (YYYY-MM-DD, the whole day in the company timezone), or the last instant (ISO 8601 date and time). Same form as startDate.',
    ),
});

const aggregatedInvoiceBody = aggregatedInvoiceRange.extend({
  expectedTotalCents: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'The total in cents the user was shown. When the invoice would be issued over another one, nothing is issued: 409 INVOICE_TOTAL_CHANGED with the new totalCents and currency in details',
    ),
});

const aggregatedInvoicePreview = z
  .object({
    currency: z.string().describe('Company currency the invoice bills in'),
    sessionCount: z.number().int().describe('Sessions the invoice would bill'),
    feeCount: z.number().int().describe('Reservation fees the invoice would bill'),
    totalCents: z.number().int().describe('Total of the invoice, tax included, in cents'),
    waitingSessionCount: z
      .number()
      .int()
      .describe(
        'Sessions of the range the invoice leaves out, because the payment provider has not said whether they are paid',
      ),
    waitingFrom: z
      .string()
      .nullable()
      .describe('The first day one of them ended on (YYYY-MM-DD), null without one'),
    waitingTo: z
      .string()
      .nullable()
      .describe('The last day one of them ended on (YYYY-MM-DD), null without one'),
  })
  .loose();

/** The billed time: whole company days for two dates, else the given instants. */
function invoiceRange(startDate: string, endDate: string, timeZone: string): InvoiceRange {
  const days = isIsoDay(startDate) && isIsoDay(endDate);
  if (!days && (isIsoDay(startDate) || isIsoDay(endDate))) {
    throw new ValidationError('startDate and endDate must both be dates or both be date-times');
  }
  if (Date.parse(startDate) > Date.parse(endDate)) {
    throw new ValidationError('startDate must be on or before endDate');
  }
  return days
    ? zonedDayRange(startDate, endDate, timeZone)
    : { startsAt: new Date(startDate), lastInstant: new Date(endDate) };
}

/**
 * Adds the station OCPP id, the start time and the delivered energy of each
 * line's session, so the invoice page names a session by them instead of its
 * internal id and lists its billed sessions. One query for every session.
 */
async function withSessionLabels<T extends { sessionId: string | null }>(
  lineItems: T[],
): Promise<
  Array<
    T & {
      sessionStationOcppId: string | null;
      sessionStartedAt: Date | null;
      sessionEnergyWh: number | null;
    }
  >
> {
  const sessionIds = [
    ...new Set(lineItems.map((item) => item.sessionId).filter((sid) => sid != null)),
  ];
  const rows =
    sessionIds.length > 0
      ? await db
          .select({
            id: chargingSessions.id,
            stationOcppId: chargingStations.stationId,
            startedAt: chargingSessions.startedAt,
            energyDeliveredWh: chargingSessions.energyDeliveredWh,
          })
          .from(chargingSessions)
          .leftJoin(chargingStations, eq(chargingStations.id, chargingSessions.stationId))
          .where(inArray(chargingSessions.id, sessionIds))
      : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return lineItems.map((item) => {
    const row = item.sessionId != null ? byId.get(item.sessionId) : undefined;
    return {
      ...item,
      sessionStationOcppId: row?.stationOcppId ?? null,
      sessionStartedAt: row?.startedAt ?? null,
      sessionEnergyWh: row?.energyDeliveredWh != null ? Number(row.energyDeliveredWh) : null,
    };
  });
}

/**
 * Writes `invoice_generated` for a driver invoice the operator created:
 * `before` null, `after` the invoice row (total, currency) plus the billed
 * `sessionIds` and `sessionCount`. Fail-open (P9) through writeAudit.
 */
async function auditDriverInvoiceGenerated(
  result: InvoiceWithLineItems,
  actor: InvoiceAuditActor,
  log: InvoiceAuditLogger,
  notes: string | null,
): Promise<void> {
  const sessionIds = [
    ...new Set(result.lineItems.map((item) => item.sessionId).filter((id) => id != null)),
  ];
  await writeAudit(
    { table: invoiceAuditLog, idColumn: 'invoice_id' },
    {
      entityId: result.invoice.id,
      entityIdSnapshot: result.invoice.id,
      action: 'invoice_generated',
      ...actor,
      before: null,
      after: { ...result.invoice, sessionIds, sessionCount: sessionIds.length },
      notes,
    },
    db,
    log,
  );
}

/**
 * Sends a driver invoice (invoice.Sent) or credit note (invoice.CreditNote)
 * to its driver and audits it as `invoice_sent` when a provider accepted it.
 * True when a mail server accepted an email. The dispatcher is fail-open (warn
 * and continue).
 */
async function sendToDriver(
  detail: InvoiceDetail,
  driverId: string,
  eventType: 'invoice.Sent' | 'invoice.CreditNote',
  variables: Record<string, unknown>,
  actor: InvoiceAuditActor,
  log: InvoiceAuditLogger & ServiceLogger,
): Promise<boolean> {
  const { invoice } = detail;
  // The logo, accent color and (when the setting is on) the PDF; a PDF that fails fails the send.
  const extras = await driverInvoiceEmailExtras(detail, { loadStorage: getObjectStorage }, log);
  const resend = await wasInvoiceSent(invoice.id, log);
  const { delivered } = await dispatchDriverNotification(
    client,
    eventType,
    driverId,
    { ...variables, ...extras.variables },
    ALL_TEMPLATES_DIRS,
    getPubSub(),
    extras.attachments.length > 0 ? { attachments: extras.attachments } : undefined,
  );
  await writeInvoiceSentAudit(
    {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      eventType,
      delivered,
      resend,
      actor,
    },
    log,
  );
  return wasEmailed(delivered);
}

const sendInvoiceResponse = z
  .object({
    success: z.literal(true),
    emailed: z
      .boolean()
      .describe(
        'Whether a mail server accepted at least one email. False when the event is off, the driver takes no email or the mail server refused.',
      ),
  })
  .loose();

/**
 * Sends the invoice.CreditNote notification of a credit note to its driver.
 * Amounts are what the driver is credited (positive). The dispatcher is
 * fail-open (warn and continue). No driver: nothing to send.
 */
async function notifyCreditNote(
  detail: InvoiceDetail,
  actor: InvoiceAuditActor,
  log: InvoiceAuditLogger & ServiceLogger,
): Promise<boolean> {
  const { invoice, creditedInvoice } = detail;
  const { driverId } = invoice;
  if (driverId == null) return false;
  // A credit note of a fleet invoice goes to the fleet billing contacts (notifyFleetDocument).
  if (invoice.fleetId != null) return false;
  const creditedCents = Math.abs(invoice.totalCents);
  return sendToDriver(
    detail,
    driverId,
    'invoice.CreditNote',
    {
      creditNoteNumber: invoice.invoiceNumber,
      invoiceNumber: creditedInvoice?.invoiceNumber ?? '',
      creditReason: invoice.creditReason ?? '',
      issuedAt: invoice.issuedAt?.toISOString() ?? '',
      // Formatted in the driver's language by the dispatcher.
      total: notificationMoney(creditedCents, invoice.currency),
      totalCents: creditedCents,
      currency: invoice.currency,
      wasPaid: creditedInvoice?.paidAt != null,
    },
    actor,
    log,
  );
}

/** The columns of an invoice list row, shared with the fleet invoice list. */
export const invoiceListColumns = {
  id: invoices.id,
  invoiceNumber: invoices.invoiceNumber,
  driverId: invoices.driverId,
  fleetId: invoices.fleetId,
  memberBilled: invoices.memberBilled,
  fleetName: fleets.name,
  periodStart: invoices.periodStart,
  periodEnd: invoices.periodEnd,
  sentAt: invoices.sentAt,
  overdueNoticeSentAt: invoices.overdueNoticeSentAt,
  status: invoices.status,
  kind: invoices.kind,
  creditedInvoiceId: invoices.creditedInvoiceId,
  issuedAt: invoices.issuedAt,
  dueAt: invoices.dueAt,
  currency: invoices.currency,
  subtotalCents: invoices.subtotalCents,
  taxCents: invoices.taxCents,
  totalCents: invoices.totalCents,
  createdAt: invoices.createdAt,
  updatedAt: invoices.updatedAt,
};

/**
 * Sends the credit note of an account invoice once with its PDF
 * (sendAccountInvoiceEmail): a fleet invoice's to the fleet billing contacts
 * (invoice.FleetCreditNote), a member invoice's to its driver only
 * (invoice.MemberCreditNote). Fail-open (P9): a failure, or a recipient
 * without an address, is logged and the credit stands.
 */
async function notifyAccountCreditNote(
  detail: InvoiceDetail,
  actor: InvoiceAuditActor,
  log: FastifyInstance['log'],
): Promise<void> {
  const { invoice } = detail;
  const kind = invoice.memberBilled ? 'Member' : 'Fleet';
  try {
    const result = await sendAccountInvoiceEmail(
      invoice.id,
      'once',
      { templatesDirs: ALL_TEMPLATES_DIRS, loadStorage: getObjectStorage },
      { actor, log },
    );
    const reason = result.status === 'sent' && !result.emailed ? 'not_emailed' : result.status;
    if (reason !== 'sent' && reason !== 'already_sent') {
      log.warn({ invoiceId: invoice.id, reason }, `${kind} credit note not emailed`);
    }
  } catch (err) {
    log.warn({ err, invoiceId: invoice.id }, `${kind} credit note email failed; continuing`);
  }
}

/** The 400 answer of a resend that found no recipient, by send result. */
const ACCOUNT_SEND_REFUSALS = {
  no_contacts: {
    error: 'The fleet has no billing contact',
    code: 'FLEET_BILLING_CONTACT_REQUIRED',
  },
  no_driver: { error: 'Invoice has no driver', code: 'INVOICE_NO_DRIVER' },
  no_email: { error: 'The driver has no email address', code: 'INVOICE_NO_DRIVER_EMAIL' },
} as const;

// Invoices are company-wide money: a driver's invoice bills sessions at any
// site and a fleet invoice spans sites. Only a user with access to every site
// may list, read or change them; a site-restricted user gets 404
// INVOICE_NOT_FOUND on every invoice route, as for a missing invoice (P11).
const invoiceAccessDenied = { error: 'Invoice not found', code: 'INVOICE_NOT_FOUND' } as const;

/**
 * Who reads one invoice: a user with access to every site, or a fleet user
 * (checked per invoice by invoiceReadable). Returns null after a 404 was sent.
 */
async function invoiceReader(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<UserAccess | null> {
  const { userId } = request.user as { userId: string };
  const access = await getUserAccessScope(userId);
  if (access.kind === 'fleets') return access;
  return (await requireAllSiteAccess(request, reply, invoiceAccessDenied)) ? access : null;
}

/** A fleet user reads only fleet invoices of its fleets and their credit notes, never member invoices. */
function invoiceReadable(
  access: UserAccess,
  invoice: { fleetId: string | null; memberBilled: boolean },
): boolean {
  if (access.kind === 'sites') return true;
  return (
    invoice.fleetId != null && !invoice.memberBilled && access.fleetIds.includes(invoice.fleetId)
  );
}

/**
 * A fleet user never gets a driver's email address, the payment reference an
 * operator recorded or the free-form invoice metadata.
 */
function withoutDriverContact<
  T extends {
    invoice: { paymentReference: string | null; metadata: unknown };
    driver: { email: string | null } | null;
  },
>(access: UserAccess, result: T): T {
  if (access.kind === 'sites') return result;
  return {
    ...result,
    invoice: { ...result.invoice, paymentReference: null, metadata: null },
    driver: result.driver == null ? null : { ...result.driver, email: null },
  };
}

/** Who an email of this fleet invoice goes to; null for a driver or member invoice and for a fleet user. */
async function fleetContactsOf(
  access: UserAccess,
  invoice: InvoiceDetail['invoice'],
): Promise<string[] | null> {
  if (access.kind !== 'sites' || invoice.fleetId == null || invoice.memberBilled) return null;
  return (await loadFleetBillingContacts(client, invoice.fleetId)).emails;
}

const invoiceNotFound = errorWith('Invoice not found, or the user is restricted to some sites', [
  ERROR_CODES.INVOICE_NOT_FOUND,
]);

/** The § 14 UStG content an issued invoice lacks; none for an invoice without a snapshot yet. */
async function complianceOf(
  invoice: InvoiceDetail['invoice'],
  lineItems: InvoiceDetail['lineItems'],
  snapshot: StoredInvoiceSnapshot | null,
): Promise<InvoiceComplianceProblem[]> {
  if (snapshot == null) return [];
  const revision =
    snapshot.templateRevisionId != null
      ? await loadTemplateRevision(snapshot.templateRevisionId)
      : null;
  return invoiceComplianceProblems(snapshot, invoice, lineItems, revision?.document ?? null);
}

/** The WHERE of the operator invoice list, over invoices left joined with fleets and drivers. */
function invoiceListWhere(query: z.infer<typeof invoiceListQuery>): SQL | undefined {
  const conditions: Array<SQL | undefined> = [];
  const term = query.search?.trim() ?? '';
  if (term !== '') {
    const contains = `%${escapeLikePattern(term)}%`;
    conditions.push(
      or(
        ilike(invoices.invoiceNumber, `${escapeLikePattern(term)}%`),
        ilike(invoiceRecipientNameSql, contains),
        ilike(invoiceDriverOrFleetNameSql, contains),
        ilike(fleets.name, contains),
      ),
    );
  }
  if (query.driverId != null) conditions.push(eq(invoices.driverId, query.driverId));
  if (query.fleetId != null) conditions.push(eq(invoices.fleetId, query.fleetId));
  if (query.status === FINALIZED_INVOICES) {
    conditions.push(inArray(invoices.status, ['issued', 'paid', 'credited']));
  } else if (query.status != null) conditions.push(eq(invoices.status, query.status));
  if (query.kind != null) conditions.push(eq(invoices.kind, query.kind));
  if (query.paymentState === OPEN_INVOICES) {
    conditions.push(inArray(invoicePaymentStateSql(), ['unpaid', 'partially_paid', 'overdue']));
  } else if (query.paymentState != null) {
    conditions.push(eq(invoicePaymentStateSql(), query.paymentState));
  }
  if (query.recipientType != null) conditions.push(invoiceRecipientTypeIs(query.recipientType));
  if (query.issuedFrom != null) conditions.push(gte(invoices.issuedAt, new Date(query.issuedFrom)));
  if (query.issuedTo != null) conditions.push(lte(invoices.issuedAt, new Date(query.issuedTo)));
  if (query.dueFrom != null) conditions.push(gte(invoices.dueAt, new Date(query.dueFrom)));
  if (query.dueTo != null) conditions.push(lte(invoices.dueAt, new Date(query.dueTo)));
  if (query.periodFrom != null) conditions.push(gte(invoices.periodEnd, query.periodFrom));
  if (query.periodTo != null) conditions.push(lte(invoices.periodStart, query.periodTo));
  if (query.paymentMethod != null) conditions.push(invoicePaidByMethodSql(query.paymentMethod));
  if (query.currency != null) conditions.push(sql`upper(${invoices.currency}) = ${query.currency}`);
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export function invoiceRoutes(app: FastifyInstance): void {
  // List invoices
  app.get(
    '/invoices',
    {
      onRequest: [authorize('invoices:read')],
      schema: {
        tags: ['Invoices'],
        summary: 'List invoices',
        operationId: 'listInvoices',
        description:
          'Invoices and credit notes, newest first. search matches the start of the invoice or credit note number, or part of the recipient, driver or fleet name, ignoring case. Each row carries its payment state and outstanding amount. Invoices span sites, so a user restricted to some sites gets 404 INVOICE_NOT_FOUND.',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(invoiceListQuery),
        response: {
          200: paginatedResponse(invoiceFinanceListItem),
          404: invoiceNotFound,
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, invoiceAccessDenied))) return;
      const query = request.query as z.infer<typeof invoiceListQuery>;
      const { page, limit } = query;
      const offset = (page - 1) * limit;
      const whereClause = invoiceListWhere(query);

      const [data, countResult] = await Promise.all([
        db
          .select({
            ...invoiceListColumns,
            recipientName: invoiceRecipientNameSql,
            driverName: invoiceDriverNameSql,
            amountPaidCents: invoices.amountPaidCents,
            outstandingCents: invoiceOutstandingCentsSql(),
            paymentState: invoicePaymentStateSql(),
            paymentMethod: invoicePaymentMethodSql(),
          })
          .from(invoices)
          .leftJoin(fleets, eq(fleets.id, invoices.fleetId))
          .leftJoin(drivers, eq(drivers.id, invoices.driverId))
          .where(whereClause)
          .orderBy(...invoiceListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: count() })
          .from(invoices)
          .leftJoin(fleets, eq(fleets.id, invoices.fleetId))
          .leftJoin(drivers, eq(drivers.id, invoices.driverId))
          .where(whereClause),
      ]);

      return {
        data,
        total: countResult[0]?.count ?? 0,
      } satisfies PaginatedResponse<(typeof data)[number]>;
    },
  );

  // Get single invoice with line items
  app.get(
    '/invoices/:id',
    {
      onRequest: [authorize('invoices:read')],
      config: { fleetScope: true },
      schema: {
        tags: ['Invoices'],
        summary: 'Get an invoice with line items',
        operationId: 'getInvoice',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invoiceIdParams),
        response: {
          200: itemResponse(invoiceDetailItem),
          404: invoiceNotFound,
        },
      },
    },
    async (request, reply) => {
      const access = await invoiceReader(request, reply);
      if (access == null) return;
      const { id } = request.params as z.infer<typeof invoiceIdParams>;
      const result = await getInvoice(id);

      if (result == null || !invoiceReadable(access, result.invoice)) {
        await reply.status(404).send({ error: 'Invoice not found', code: 'INVOICE_NOT_FOUND' });
        return;
      }

      const { snapshot, ...detail } = withoutDriverContact(access, result);
      const einvoice = await einvoiceStatus(result.invoice.id, snapshot);
      return {
        ...detail,
        // A driver invoice keeps its sends in the invoice history only.
        invoice: {
          ...detail.invoice,
          sentAt: detail.invoice.sentAt ?? (await invoiceLastSentAt(result.invoice.id)),
        },
        lineItems: await withSessionLabels(result.lineItems),
        complianceProblems: await complianceOf(result.invoice, result.lineItems, snapshot),
        einvoice:
          einvoice != null && snapshot?.einvoice != null
            ? { ...einvoice, reason: snapshot.einvoice.reason }
            : null,
        einvoiceNotApplicable: snapshot?.einvoice?.notApplicable ?? null,
        fleetBillingContacts: await fleetContactsOf(access, result.invoice),
      };
    },
  );

  // Generate invoice for a single session
  app.post(
    '/invoices/session/:sessionId',
    {
      onRequest: [authorize('invoices:write')],
      schema: {
        tags: ['Invoices'],
        summary: 'Generate an invoice for a single charging session',
        description:
          'Builds an invoice from the session and its tariff snapshot, allocating the next gap-free invoice number from the invoice counter. Inserts the invoice header and line items in a transaction. Returns 400 INVOICE_CREATION_FAILED if the session is not eligible (not completed, billed to a fleet account, or no final cost), 409 SESSION_ALREADY_INVOICED when it is already on an invoice, 409 SESSION_PAYMENT_NOT_CONFIRMED while the payment provider has not said whether a capture or a top-up of its payment was made, 409 INVOICE_PAYMENTS_CHANGED when the payment of the session changed several times while the invoice was made (try again), 404 SESSION_NOT_FOUND for an unknown session, and 404 INVOICE_NOT_FOUND for a user restricted to some sites, who cannot read invoices.',
        operationId: 'createSessionInvoice',
        security: [{ bearerAuth: [] }],
        params: zodSchema(sessionIdParams),
        response: {
          201: itemResponse(invoiceDetailItem),
          400: errorWith('Invoice creation failed', [ERROR_CODES.INVOICE_CREATION_FAILED]),
          404: errorWith('Session not found, or the user is restricted to some sites', [
            ERROR_CODES.SESSION_NOT_FOUND,
            ERROR_CODES.INVOICE_NOT_FOUND,
          ]),
          409: errorWith(
            'Session already invoiced, or the payment provider has not said whether it was paid',
            [
              ERROR_CODES.SESSION_ALREADY_INVOICED,
              ERROR_CODES.SESSION_PAYMENT_NOT_CONFIRMED,
              ERROR_CODES.INVOICE_PAYMENTS_CHANGED,
            ],
          ),
        },
      },
    },
    async (request, reply) => {
      // Invoices are readable with access to every site only, so a
      // site-restricted user cannot create one it could not read, as on the aggregated invoice.
      if (!(await requireAllSiteAccess(request, reply, invoiceAccessDenied))) return;
      const { sessionId } = request.params as z.infer<typeof sessionIdParams>;
      const { userId } = request.user as { userId: string };

      // A session at a site outside the user's access answers like a missing one (P11).
      const [session] = await db
        .select({ siteId: chargingSessions.siteId })
        .from(chargingSessions)
        .where(eq(chargingSessions.id, sessionId));
      if (session == null || !(await userCanAccessSite(userId, session.siteId))) {
        await reply.status(404).send({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
        return;
      }

      // A refusal the service names (not eligible, already invoiced) is an
      // AppError the error handler answers with its status and code; anything
      // else is a server error (500 INTERNAL_ERROR), not a client error that
      // echoes a raw message.
      const result = await createSessionInvoice(sessionId);
      await auditDriverInvoiceGenerated(result, getAuditActor(request), request.log, null);
      await reply.status(201).send(result);
    },
  );

  // What the aggregated invoice would bill
  app.get(
    '/invoices/aggregated/preview',
    {
      onRequest: [authorize('invoices:write')],
      schema: {
        tags: ['Invoices'],
        summary: 'Preview the aggregated invoice of a driver over a date range',
        description:
          'The sessions, reservation fees and total POST /v1/invoices/aggregated would bill for the same driver and range now. Reads only. Returns 400 INVOICE_NO_SESSIONS if no eligible sessions or fees are found in the window.',
        operationId: 'previewAggregatedInvoice',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(aggregatedInvoiceRange),
        response: {
          200: itemResponse(aggregatedInvoicePreview),
          400: errorWith('Nothing to bill, or an invalid range', [
            ERROR_CODES.INVOICE_NO_SESSIONS,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: errorWith('Invoice not found, or the user is restricted to some sites', [
            ERROR_CODES.INVOICE_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, invoiceAccessDenied))) return;
      const query = request.query as z.infer<typeof aggregatedInvoiceRange>;
      return previewAggregatedInvoice(
        query.driverId,
        invoiceRange(query.startDate, query.endDate, await getSystemTimezone()),
      );
    },
  );

  // Generate aggregated invoice
  app.post(
    '/invoices/aggregated',
    {
      onRequest: [authorize('invoices:write')],
      schema: {
        tags: ['Invoices'],
        summary: 'Generate an aggregated invoice for a driver over a date range',
        description:
          'Aggregates every uninvoiced completed session for the driver (one whose payment the payment provider has not answered for is left out) from startDate to endDate (whole days in the company timezone when both are dates) into a single invoice with one line item per session and tax rate, plus one line per reservation cancellation or no-show fee charged in the window and not yet invoiced. Allocates the next gap-free invoice number from the invoice counter. Returns 400 INVOICE_NO_SESSIONS if no eligible sessions or fees are found in the window, and 409 SESSION_ALREADY_INVOICED or RESERVATION_FEE_ALREADY_INVOICED when another invoice took one of them meanwhile.',
        operationId: 'createAggregatedInvoice',
        security: [{ bearerAuth: [] }],
        body: zodSchema(aggregatedInvoiceBody),
        response: {
          201: itemResponse(invoiceDetailItem),
          400: errorWith('Invoice creation failed, or an invalid range', [
            ERROR_CODES.INVOICE_NO_SESSIONS,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          409: errorWith('A session or fee was invoiced meanwhile, or another total', [
            ERROR_CODES.SESSION_ALREADY_INVOICED,
            ERROR_CODES.RESERVATION_FEE_ALREADY_INVOICED,
            ERROR_CODES.INVOICE_TOTAL_CHANGED,
          ]),
          404: errorWith('Invoice not found, or the user is restricted to some sites', [
            ERROR_CODES.INVOICE_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, invoiceAccessDenied))) return;
      const body = request.body as z.infer<typeof aggregatedInvoiceBody>;

      // As for a single session: a named refusal (AppError) answers with its
      // code through the error handler, anything else is a server error.
      const result = await createAggregatedInvoice(
        body.driverId,
        invoiceRange(body.startDate, body.endDate, await getSystemTimezone()),
        { expectedTotalCents: body.expectedTotalCents },
      );
      // The billed window as an ISO 8601 interval.
      await auditDriverInvoiceGenerated(
        result,
        getAuditActor(request),
        request.log,
        `${body.startDate}/${body.endDate}`,
      );
      await reply.status(201).send(result);
    },
  );

  // Void an invoice
  app.patch(
    '/invoices/:id/void',
    {
      onRequest: [authorize('invoices:write')],
      schema: {
        tags: ['Invoices'],
        summary: 'Void a draft invoice',
        description:
          'Marks a draft invoice void and releases its charging sessions and reservation fee charges, so they can be invoiced again. The invoice audit log records what was released. An issued, paid or credited invoice and a credit note are never voided: 409 INVOICE_NOT_VOIDABLE; correct an issued invoice with a credit note (POST /v1/invoices/{id}/credit-note). Voiding does not issue refunds. Returns 200 with the invoice unchanged when called against an already-voided invoice (idempotent).',
        operationId: 'voidInvoice',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invoiceIdParams),
        response: {
          200: itemResponse(invoiceRecord),
          404: invoiceNotFound,
          409: errorWith('Only a draft invoice can be voided', [ERROR_CODES.INVOICE_NOT_VOIDABLE]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, invoiceAccessDenied))) return;
      const { id } = request.params as z.infer<typeof invoiceIdParams>;
      // INVOICE_NOT_VOIDABLE is an AppError (409) the error handler sends.
      const result = await voidInvoice(id);

      if (result == null) {
        await reply.status(404).send({ error: 'Invoice not found', code: 'INVOICE_NOT_FOUND' });
        return;
      }

      if (result.before.status !== result.invoice.status) {
        await writeAudit(
          { table: invoiceAuditLog, idColumn: 'invoice_id' },
          {
            entityId: id,
            entityIdSnapshot: id,
            action: 'voided',
            ...getAuditActor(request),
            before: result.before,
            // What the void released, so the billing trail stays traceable.
            after: result.invoice,
            facts: {
              releasedSessionIds: result.releasedSessionIds,
              releasedFeeRecordIds: result.releasedFeeRecordIds,
            },
          },
          db,
          request.log,
        );
      }

      return result.invoice;
    },
  );

  // Record a payment received outside EVtivity
  app.patch(
    '/invoices/:id/paid',
    {
      onRequest: [authorize('invoices:read', 'payments:write')],
      schema: {
        tags: ['Invoices'],
        summary: 'Mark an invoice paid',
        description:
          'Records a payment received outside EVtivity, such as a bank transfer: an issued invoice moves to paid with paidAt and the optional reference. No payment provider is called. Returns 400 VALIDATION_ERROR for a paidAt in the future or before the invoice was issued, 409 INVOICE_ALREADY_PAID for a paid invoice, 409 INVOICE_IS_CREDIT_NOTE for a credit note and 409 INVOICE_NOT_ISSUED for a draft, void or credited one. The change is recorded in the invoice audit log.',
        operationId: 'markInvoicePaid',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invoiceIdParams),
        body: zodSchema(markPaidBody),
        response: {
          200: itemResponse(invoiceRecord),
          400: errorWith('Payment date in the future or before the issue date', [
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: invoiceNotFound,
          409: errorWith('Invoice cannot be marked paid', [
            ERROR_CODES.INVOICE_ALREADY_PAID,
            ERROR_CODES.INVOICE_IS_CREDIT_NOTE,
            ERROR_CODES.INVOICE_NOT_ISSUED,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, invoiceAccessDenied))) return;
      const { id } = request.params as z.infer<typeof invoiceIdParams>;
      const body = request.body as z.infer<typeof markPaidBody>;
      const paidAt = new Date(body.paidAt);

      if (paidAt.getTime() > Date.now() + PAID_AT_FUTURE_TOLERANCE_MS) {
        await reply
          .status(400)
          .send({ error: 'paidAt must not be in the future', code: 'VALIDATION_ERROR' });
        return;
      }

      // INVOICE_ALREADY_PAID, INVOICE_IS_CREDIT_NOTE and INVOICE_NOT_ISSUED are AppErrors
      // (409) the error handler sends.
      const trimmed = body.reference?.trim() ?? '';
      const reference = trimmed === '' ? null : trimmed;
      const result = await markInvoicePaid(id, { paidAt, reference }, getAuditActor(request));
      if (result == null) {
        await reply.status(404).send({ error: 'Invoice not found', code: 'INVOICE_NOT_FOUND' });
        return;
      }

      await writeAudit(
        { table: invoiceAuditLog, idColumn: 'invoice_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'marked_paid',
          ...getAuditActor(request),
          before: result.before,
          after: result.invoice,
          notes: reference,
        },
        db,
        request.log,
      );

      return result.invoice;
    },
  );

  // Credit an invoice in full with a credit note
  app.post(
    '/invoices/:id/credit-note',
    {
      onRequest: [authorize('invoices:read', 'creditNotes:write')],
      schema: {
        tags: ['Invoices'],
        summary: 'Credit an invoice with a credit note',
        description:
          'Corrects an issued or paid invoice the GoBD way: the invoice is never changed; a credit note (kind credit_note, its own gap-free number from the credit note pattern of the template, by default CN-YYYYMM-NNNN) credits it in full with every line negated and references it. The invoice moves to credited and its charging sessions are released, so the next invoice bills them again; reservation fee charges stay billed. When the invoice was paid, the refund is made outside EVtivity. The credit is recorded in the invoice audit log (invoice_credited) and the driver gets the invoice.CreditNote notification; the credit note of a fleet invoice is emailed once with its PDF to the fleet billing contacts (invoice.FleetCreditNote) and releases the fleet sessions for the next fleet invoice; the credit note of a member invoice goes once with its PDF to the driver only (invoice.MemberCreditNote) and releases the sessions for the next member invoice of the driver. Returns 409 INVOICE_ALREADY_CREDITED for a credited invoice, 409 INVOICE_IS_CREDIT_NOTE for a credit note and 409 INVOICE_NOT_ISSUED for a draft or void invoice.',
        operationId: 'createCreditNote',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invoiceIdParams),
        body: zodSchema(creditNoteBody),
        response: {
          201: itemResponse(invoiceDetailItem),
          404: invoiceNotFound,
          409: errorWith('Invoice cannot be credited', [
            ERROR_CODES.INVOICE_ALREADY_CREDITED,
            ERROR_CODES.INVOICE_IS_CREDIT_NOTE,
            ERROR_CODES.INVOICE_NOT_ISSUED,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, invoiceAccessDenied))) return;
      const { id } = request.params as z.infer<typeof invoiceIdParams>;
      const reason = (request.body as z.infer<typeof creditNoteBody>).reason.trim();

      // The 409 refusals are AppErrors the error handler sends.
      const result = await creditInvoice(id, reason, getAuditActor(request));
      if (result == null) {
        await reply.status(404).send({ error: 'Invoice not found', code: 'INVOICE_NOT_FOUND' });
        return;
      }
      const creditNote = result.creditNote.invoice;

      await writeAudit(
        { table: invoiceAuditLog, idColumn: 'invoice_id' },
        {
          entityId: id,
          entityIdSnapshot: id,
          action: 'invoice_credited',
          ...getAuditActor(request),
          before: result.before,
          // The credit note and what the credit released, so the billing trail stays traceable.
          after: result.original,
          facts: {
            creditNoteId: creditNote.id,
            creditNoteNumber: creditNote.invoiceNumber,
            releasedSessionIds: result.releasedSessionIds,
          },
          notes: reason,
        },
        db,
        request.log,
      );

      const detail = await getInvoice(creditNote.id);
      if (detail != null) {
        const actor = getAuditActor(request);
        // A fleet or member invoice's credit note goes through the account
        // invoice sender, which routes by member_billed; a driver invoice's
        // credit note is invoice.CreditNote to its driver.
        if (detail.invoice.fleetId != null) {
          await notifyAccountCreditNote(detail, actor, request.log);
        } else {
          await notifyCreditNote(detail, actor, request.log);
        }
      }

      await reply.status(201).send(detail ?? result.creditNote);
    },
  );

  // Email an invoice to its driver
  app.post(
    '/invoices/:id/send',
    {
      onRequest: [authorize('invoices:write')],
      schema: {
        tags: ['Invoices'],
        summary: 'Email an invoice to its driver or fleet',
        description:
          'Renders the invoice.Sent driver notification (invoice.CreditNote for a credit note) and dispatches it via the configured channels. A fleet invoice (invoice.FleetInvoice) or its credit note (invoice.FleetCreditNote) goes to the fleet billing contacts with the PDF attached and sets sentAt; 400 FLEET_BILLING_CONTACT_REQUIRED when the fleet has none. A member invoice (invoice.MemberInvoice) or its credit note (invoice.MemberCreditNote) goes to its driver only, by email with the PDF attached and by push, and sets sentAt; 400 INVOICE_NO_DRIVER when the driver no longer exists, 400 INVOICE_NO_DRIVER_EMAIL when the driver has no email address, 403 FLEET_DISABLED while Fleets is off (nothing is sent). A driver invoice whose driver has no email address answers 400 INVOICE_NO_DRIVER_EMAIL and nothing is sent. `emailed` says whether a mail server accepted an email. Safe to call repeatedly; each call sends again (deliberate resend semantics). A send a provider accepted is recorded in the invoice audit log (invoice_sent).',
        operationId: 'sendInvoice',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invoiceIdParams),
        response: {
          200: itemResponse(sendInvoiceResponse),
          400: errorWith(
            'Invoice has no recipient: no driver, no driver email or no billing contact',
            [
              ERROR_CODES.INVOICE_NO_DRIVER,
              ERROR_CODES.INVOICE_NO_DRIVER_EMAIL,
              ERROR_CODES.FLEET_BILLING_CONTACT_REQUIRED,
            ],
          ),
          403: errorWith('Fleets is off: a member invoice is not sent', [
            ERROR_CODES.FLEET_DISABLED,
          ]),
          404: invoiceNotFound,
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, invoiceAccessDenied))) return;
      const { id } = request.params as z.infer<typeof invoiceIdParams>;
      const result = await getInvoice(id);

      if (result == null) {
        await reply.status(404).send({ error: 'Invoice not found', code: 'INVOICE_NOT_FOUND' });
        return;
      }

      const { invoice } = result;
      const actor = getAuditActor(request);
      if (invoice.fleetId != null) {
        // Resend: errors here are not swallowed, the operator sees them.
        const sent = await sendAccountInvoiceEmail(
          invoice.id,
          'resend',
          { templatesDirs: ALL_TEMPLATES_DIRS, loadStorage: getObjectStorage },
          { actor, log: request.log },
        );
        if (
          sent.status === 'no_contacts' ||
          sent.status === 'no_driver' ||
          sent.status === 'no_email'
        ) {
          await reply.status(400).send(ACCOUNT_SEND_REFUSALS[sent.status]);
          return;
        }
        if (sent.status === 'fleets_off') {
          await reply
            .status(403)
            .send({ error: 'Fleet management is turned off', code: 'FLEET_DISABLED' });
          return;
        }
        return { success: true, emailed: sent.status === 'sent' && sent.emailed };
      }
      const { driverId } = invoice;
      if (driverId == null) {
        await reply.status(400).send({ error: 'Invoice has no driver', code: 'INVOICE_NO_DRIVER' });
        return;
      }

      // Refused before anything goes out: a push or an SMS with each try would tell the driver
      // again while the page says that nothing was sent.
      if ((result.driver?.email ?? '') === '') {
        await reply.status(400).send(ACCOUNT_SEND_REFUSALS.no_email);
        return;
      }

      if (invoice.kind === 'credit_note') {
        return { success: true, emailed: await notifyCreditNote(result, actor, request.log) };
      }

      const emailed = await sendToDriver(
        result,
        driverId,
        'invoice.Sent',
        {
          invoiceNumber: invoice.invoiceNumber,
          status: invoice.status,
          isPaid: invoice.status === 'paid',
          issuedAt: invoice.issuedAt?.toISOString() ?? '',
          dueAt: invoice.dueAt?.toISOString() ?? '',
          // Formatted in the driver's language by the dispatcher.
          total: notificationMoney(invoice.totalCents, invoice.currency),
          totalCents: invoice.totalCents,
          currency: invoice.currency,
        },
        actor,
        request.log,
      );
      return { success: true, emailed };
    },
  );

  // Download invoice as a PDF
  app.get(
    '/invoices/:id/pdf',
    {
      onRequest: [authorize('invoices:read')],
      config: {
        fleetScope: true,
        rateLimit: perUserRateLimit('invoice-pdf', INVOICE_DOWNLOADS_PER_MINUTE),
      },
      schema: {
        tags: ['Invoices'],
        summary: 'Download an invoice as a PDF',
        description:
          "Renders a portrait A4 PDF of the invoice in the driver's language (a fleet invoice in the language stored on it; English otherwise) with the PDF logo (pdf.logo), billed-to driver (a fleet invoice: the fleet's bill-to block, the period, and the lines grouped by driver with a subtotal each), line items with their tax rate, the net amount, tax rate, and tax amount per rate, and the totals, and the PDF footer (pdf.footer) centered at the bottom of every page. A credit note is titled as one and names the invoice it credits and the reason; a credited invoice names its credit note. Streams application/pdf as an attachment.",
        operationId: 'downloadInvoicePdf',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invoiceIdParams),
        response: { 404: invoiceNotFound },
      },
    },
    async (request, reply) => {
      const access = await invoiceReader(request, reply);
      if (access == null) return;
      const { id } = request.params as z.infer<typeof invoiceIdParams>;
      const result = await getInvoice(id);

      if (result == null || !invoiceReadable(access, result.invoice)) {
        await reply.status(404).send({ error: 'Invoice not found', code: 'INVOICE_NOT_FOUND' });
        return;
      }

      const pdf = await generateInvoicePdf(result, { loadStorage: getObjectStorage });

      await reply
        .header('Content-Type', 'application/pdf')
        .header(
          'Content-Disposition',
          `attachment; filename="${invoiceFileStem(result.invoice.invoiceNumber)}.pdf"`,
        )
        .send(pdf);
    },
  );

  // Download the e-invoice (ZUGFeRD PDF or XRechnung XML)
  app.get(
    '/invoices/:id/einvoice',
    {
      onRequest: [authorize('invoices:read')],
      config: {
        fleetScope: true,
        rateLimit: perUserRateLimit('invoice-einvoice', INVOICE_DOWNLOADS_PER_MINUTE),
      },
      schema: {
        tags: ['Invoices'],
        summary: 'Download the e-invoice of an invoice',
        description:
          'The EN 16931 e-invoice of an issued invoice or credit note: ZUGFeRD 2.5 / Factur-X 1.09 (EN 16931 profile, a PDF/A-3 with the CII XML attached as factur-x.xml), XRechnung 3.0 CII, XRechnung 3.0 UBL, Peppol BIS Billing 3.0, PINT A-NZ, PINT SG or JP PINT. It answers the format frozen on the invoice at issue (the default e-invoice format of the invoice settings, `invoice.einvoiceDefaultFormat`), else 404 EINVOICE_NOT_AVAILABLE. The file is made once from the invoice snapshot and stored, so every download returns the same bytes. Missing invoice data (for example a seller or recipient country that is not a country, a missing VAT ID under reverse charge, the seller phone or the recipient email for XRechnung) answers 422 EINVOICE_DATA_INCOMPLETE with `details.problems`; the PDF invoice is not affected. Delivery to a Peppol network or an e-invoicing platform is outside EVtivity.',
        operationId: 'downloadInvoiceEInvoice',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invoiceIdParams),
        response: {
          404: errorWith('Invoice not found, or it has no e-invoice', [
            ERROR_CODES.INVOICE_NOT_FOUND,
            ERROR_CODES.EINVOICE_NOT_AVAILABLE,
          ]),
          422: errorWith('The invoice misses data the e-invoice needs', [
            ERROR_CODES.EINVOICE_DATA_INCOMPLETE,
          ]),
        },
      },
    },
    async (request, reply) => {
      const access = await invoiceReader(request, reply);
      if (access == null) return;
      const { id } = request.params as z.infer<typeof invoiceIdParams>;
      const result = await getInvoice(id);
      if (result == null || !invoiceReadable(access, result.invoice)) {
        await reply.status(404).send({ error: 'Invoice not found', code: 'INVOICE_NOT_FOUND' });
        return;
      }
      await sendEInvoice(reply, result);
    },
  );

  // Download invoice as JSON
  app.get(
    '/invoices/:id/download',
    {
      onRequest: [authorize('invoices:read')],
      config: { fleetScope: true },
      schema: {
        tags: ['Invoices'],
        summary: 'Download an invoice as JSON',
        operationId: 'downloadInvoice',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invoiceIdParams),
        response: { 404: invoiceNotFound },
      },
    },
    async (request, reply) => {
      const access = await invoiceReader(request, reply);
      if (access == null) return;
      const { id } = request.params as z.infer<typeof invoiceIdParams>;
      const result = await getInvoice(id);

      if (result == null || !invoiceReadable(access, result.invoice)) {
        await reply.status(404).send({ error: 'Invoice not found', code: 'INVOICE_NOT_FOUND' });
        return;
      }

      await reply
        .header('Content-Type', 'application/json')
        .header(
          'Content-Disposition',
          `attachment; filename="${invoiceFileStem(result.invoice.invoiceNumber)}.json"`,
        )
        .send(withoutSnapshot(withoutDriverContact(access, result)));
    },
  );
}

/** A detail without its stored snapshot (storage bucket, object key and source). */
function withoutSnapshot<T extends object>(detail: T): Omit<T, 'snapshot'> {
  return Object.fromEntries(Object.entries(detail).filter(([key]) => key !== 'snapshot')) as Omit<
    T,
    'snapshot'
  >;
}
