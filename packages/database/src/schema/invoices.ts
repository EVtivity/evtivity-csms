// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { INVOICE_KINDS, type InvoiceKind } from '@evtivity/lib/finance-lists';
import {
  pgTable,
  pgEnum,
  text,
  serial,
  varchar,
  integer,
  smallint,
  numeric,
  timestamp,
  index,
  uniqueIndex,
  check,
  bigint,
  boolean,
  date,
  customType,
} from 'drizzle-orm/pg-core';
import { jsonb } from './jsonb.js';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { createId } from '../lib/id.js';
import { drivers, fleets } from './drivers.js';
import { chargingSessions } from './charging.js';
import { paymentRecords } from './payments.js';
import { invoiceTemplateRevisions } from './invoice-templates.js';

// 'credited': an issued or paid invoice a credit note credited in full. Its
// content never changes after issue (GoBD); only the status moves.
export const invoiceStatusEnum = pgEnum('invoice_status', [
  'draft',
  'issued',
  'paid',
  'void',
  'credited',
]);

/** An invoice, or a credit note that credits one (negative amounts). */
export { INVOICE_KINDS, type InvoiceKind };

export const invoices = pgTable(
  'invoices',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('invoice')),
    invoiceNumber: varchar('invoice_number', { length: 50 }).notNull().unique(),
    driverId: text('driver_id').references(() => drivers.id, { onDelete: 'set null' }),
    // A fleet invoice (charge on account) bills a fleet for one calendar month
    // (system timezone); a credit note of it carries the same fleet and period.
    // Null on driver invoices. See features/fleet-billing.md (fleet invoice).
    fleetId: text('fleet_id').references(() => fleets.id, { onDelete: 'restrict' }),
    // First and last day of the billed month.
    periodStart: date('period_start'),
    periodEnd: date('period_end'),
    // The fleet billing profile's bill-to block at issue (FleetBillTo), never updated.
    billTo: jsonb('bill_to'),
    // Language of the fleet invoice PDF and email at issue (INVOICE_LANGUAGES).
    language: varchar('language', { length: 10 }),
    // When a mail server last accepted the invoice email; an issue is emailed
    // on its own only while this is null.
    sentAt: timestamp('sent_at', { withTimezone: true }),
    // Who emails the issue right now: taken before the send, given back when no
    // email went out, void after 15 minutes (a process that stopped).
    emailClaimedAt: timestamp('email_claimed_at', { withTimezone: true }),
    // When a mail server accepted the overdue notice (sent once per invoice).
    overdueNoticeSentAt: timestamp('overdue_notice_sent_at', { withTimezone: true }),
    // The last try of the overdue notice; the next one comes a day later.
    overdueNoticeClaimedAt: timestamp('overdue_notice_claimed_at', { withTimezone: true }),
    // When fleet.ManagerInvoiceIssued went to the fleet's fleet users: the claim
    // that tells them of a new fleet invoice once.
    fleetManagersNotifiedAt: timestamp('fleet_managers_notified_at', { withTimezone: true }),
    // A member invoice: a fleet's account invoice addressed to one member
    // (fleet_id, driver_id and member_billed set); its credit note copies it.
    memberBilled: boolean('member_billed').notNull().default(false),
    status: invoiceStatusEnum('status').notNull().default('draft'),
    kind: varchar('kind', { length: 16, enum: INVOICE_KINDS }).notNull().default('invoice'),
    // The invoice a credit note credits (kind 'credit_note' only). One credit note per invoice.
    creditedInvoiceId: text('credited_invoice_id').references((): AnyPgColumn => invoices.id, {
      onDelete: 'restrict',
    }),
    // The operator's reason for a credit note, printed on it.
    creditReason: varchar('credit_reason', { length: 500 }),
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    dueAt: timestamp('due_at', { withTimezone: true }),
    currency: varchar('currency', { length: 3 }).notNull(),
    subtotalCents: integer('subtotal_cents').notNull().default(0),
    taxCents: integer('tax_cents').notNull().default(0),
    totalCents: integer('total_cents').notNull().default(0),
    // When the invoice was paid in full: at creation when every amount on it was
    // already collected, or when an operator marked it paid. Null on older invoices.
    paidAt: timestamp('paid_at', { withTimezone: true }),
    // The operator's note of a payment received outside EVtivity (bank transfer reference).
    paymentReference: varchar('payment_reference', { length: 200 }),
    // The sum of the invoice's active payment allocations, written only by the payment
    // ledger service in the transaction that changes them.
    amountPaidCents: integer('amount_paid_cents').notNull().default(0),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_invoices_driver_id').on(table.driverId),
    index('idx_invoices_status').on(table.status),
    index('idx_invoices_invoice_number').on(table.invoiceNumber),
    index('idx_invoices_fleet_id').on(table.fleetId),
    index('idx_invoices_issued_at').on(table.issuedAt),
    index('idx_invoices_due_at_issued')
      .on(table.dueAt)
      .where(sql`status = 'issued'`),
    // One live invoice per fleet and period; a void or credited one frees it.
    uniqueIndex('uq_invoices_fleet_period')
      .on(table.fleetId, table.periodStart)
      .where(
        sql`fleet_id IS NOT NULL AND kind = 'invoice' AND status NOT IN ('void', 'credited') AND NOT member_billed`,
      ),
    // One live member invoice per fleet, driver and period.
    uniqueIndex('uq_invoices_member_period')
      .on(table.fleetId, table.driverId, table.periodStart)
      .where(sql`member_billed AND kind = 'invoice' AND status NOT IN ('void', 'credited')`),
    uniqueIndex('uq_invoices_credited_invoice_id')
      .on(table.creditedInvoiceId)
      .where(sql`credited_invoice_id IS NOT NULL`),
    check('invoices_kind_check', sql`${table.kind} IN ('invoice', 'credit_note')`),
    check(
      'invoices_amount_paid_check',
      sql`${table.amountPaidCents} BETWEEN 0 AND GREATEST(${table.totalCents}, 0)`,
    ),
    check(
      'invoices_fleet_period_check',
      sql`${table.fleetId} IS NULL OR (${table.periodStart} IS NOT NULL AND ${table.periodEnd} IS NOT NULL AND ${table.periodEnd} >= ${table.periodStart})`,
    ),
    check(
      'invoices_member_billed_check',
      sql`NOT ${table.memberBilled} OR ${table.fleetId} IS NOT NULL`,
    ),
    check(
      'invoices_credit_note_reference_check',
      sql`(${table.kind} = 'credit_note') = (${table.creditedInvoiceId} IS NOT NULL)`,
    ),
  ],
);

/**
 * The last number issued per document kind ('invoice', 'credit_note'). The
 * invoice transaction increments its row, so a rolled-back invoice gives its
 * number back and the numbers have no gaps (GoBD). A sequence never rolls back.
 */
// A number series: a normalized pattern with its counter reset and start number.
// Templates whose numbering is the same series share it; series are never deleted.
export const invoiceNumberSeries = pgTable(
  'invoice_number_series',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('invoiceNumberSeries')),
    pattern: varchar('pattern', { length: 100 }).notNull(),
    reset: varchar('reset', { length: 16 }).notNull(),
    startAt: bigint('start_at', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_invoice_number_series_key').on(table.pattern, table.reset, table.startAt),
    check(
      'invoice_number_series_reset_check',
      sql`${table.reset} IN ('never', 'yearly', 'monthly')`,
    ),
    check('invoice_number_series_start_at_check', sql`${table.startAt} >= 1`),
  ],
);

// One counter per series and period ('' without a reset, else YYYY or YYYY-MM).
// The rows 'invoice' and 'credit_note' are the counters of the two default series.
export const invoiceNumberCounters = pgTable(
  'invoice_number_counters',
  {
    name: varchar('name', { length: 32 }).primaryKey(),
    value: bigint('value', { mode: 'number' }).notNull(),
    seriesId: text('series_id')
      .notNull()
      .references(() => invoiceNumberSeries.id, { onDelete: 'restrict' }),
    period: varchar('period', { length: 7 }).notNull(),
  },
  (table) => [
    uniqueIndex('uq_invoice_number_counters_series_period').on(table.seriesId, table.period),
  ],
);

export const invoiceLineItems = pgTable(
  'invoice_line_items',
  {
    id: serial('id').primaryKey(),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    // A deleted session leaves the line of an issued invoice in place.
    sessionId: text('session_id').references(() => chargingSessions.id, { onDelete: 'set null' }),
    // A reservation fee charge (cancellation or no-show) invoiced on this line.
    paymentRecordId: integer('payment_record_id').references(() => paymentRecords.id, {
      onDelete: 'cascade',
    }),
    description: varchar('description', { length: 500 }).notNull(),
    quantity: numeric('quantity').notNull().default('1'),
    unitPriceCents: integer('unit_price_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    taxCents: integer('tax_cents').notNull().default(0),
    /** Tax rate of this line as a fraction (0.19 is 19%). totalCents is net of it. */
    taxRate: numeric('tax_rate').notNull(),
    metadata: jsonb('metadata'),
    // Line discount (fleet and member invoices): the net before the discount
    // and the frozen rule. Null list amounts and kind: no discount.
    listNetCents: integer('list_net_cents'),
    listTaxCents: integer('list_tax_cents'),
    discountCents: integer('discount_cents').notNull().default(0),
    discountKind: varchar('discount_kind', { length: 8 }).$type<'percent' | 'fixed'>(),
    discountPercent: numeric('discount_percent', { precision: 5, scale: 2 }),
    discountFixedCents: integer('discount_fixed_cents'),
    discountLabel: varchar('discount_label', { length: 100 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_invoice_line_items_invoice_id').on(table.invoiceId),
    check(
      'invoice_line_items_discount_check',
      sql`(${table.discountKind} IS NULL AND ${table.discountCents} = 0 AND ${table.listNetCents} IS NULL AND ${table.listTaxCents} IS NULL AND ${table.discountPercent} IS NULL AND ${table.discountFixedCents} IS NULL AND ${table.discountLabel} IS NULL)
        OR (((${table.discountKind} = 'percent' AND ${table.discountPercent} IS NOT NULL AND ${table.discountFixedCents} IS NULL) OR (${table.discountKind} = 'fixed' AND ${table.discountFixedCents} IS NOT NULL AND ${table.discountPercent} IS NULL)) AND ${table.listNetCents} IS NOT NULL AND ${table.listTaxCents} IS NOT NULL AND ${table.discountLabel} IS NOT NULL
          AND ${table.totalCents} = ${table.listNetCents} - ${table.discountCents}
          AND ((${table.discountCents} BETWEEN 0 AND greatest(${table.listNetCents}, 0)) OR (${table.discountCents} BETWEEN least(${table.listNetCents}, 0) AND 0)))`,
    ),
    index('idx_invoice_line_items_session_id').on(table.sessionId),
    index('idx_invoice_line_items_payment_record_id').on(table.paymentRecordId),
  ],
);

const bytea = customType<{ data: Buffer; driverParam: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export const INVOICE_ASSET_KINDS = ['logo', 'letterhead'] as const;
export type InvoiceAssetKind = (typeof INVOICE_ASSET_KINDS)[number];

/** Immutable bytes an issued invoice or a template revision points at (logo, letterhead). */
export const invoiceAssets = pgTable(
  'invoice_assets',
  {
    sha256: varchar('sha256', { length: 64 }).primaryKey(),
    kind: varchar('kind', { length: 16, enum: INVOICE_ASSET_KINDS }).notNull(),
    contentType: varchar('content_type', { length: 64 }).notNull(),
    byteSize: integer('byte_size').notNull(),
    bytes: bytea('bytes').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('invoice_assets_kind_check', sql`${t.kind} IN ('logo', 'letterhead')`)],
);

export const INVOICE_SNAPSHOT_SOURCES = ['issue', 'backfill', 'first_render'] as const;
export type InvoiceSnapshotSource = (typeof INVOICE_SNAPSHOT_SOURCES)[number];

/** What an invoice was issued with. Written once in the issue transaction, never updated. */
export const invoiceSnapshots = pgTable(
  'invoice_snapshots',
  {
    invoiceId: text('invoice_id')
      .primaryKey()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    schemaVersion: integer('schema_version').notNull(),
    language: varchar('language', { length: 10 }).notNull(),
    numberFormat: varchar('number_format', { length: 16 }).notNull(),
    seller: jsonb('seller').notNull(),
    billTo: jsonb('bill_to').notNull(),
    payment: jsonb('payment').notNull(),
    branding: jsonb('branding').notNull(),
    logoSha256: varchar('logo_sha256', { length: 64 }).references(() => invoiceAssets.sha256, {
      onDelete: 'restrict',
    }),
    servicePeriod: jsonb('service_period'),
    statusAtIssue: invoiceStatusEnum('status_at_issue').notNull(),
    templateRevisionId: text('template_revision_id').references(
      (): AnyPgColumn => invoiceTemplateRevisions.id,
      { onDelete: 'restrict' },
    ),
    source: varchar('source', { length: 16, enum: INVOICE_SNAPSHOT_SOURCES }).notNull(),
    renderedPdfBucket: text('rendered_pdf_bucket'),
    renderedPdfKey: text('rendered_pdf_key'),
    renderedPdfSha256: varchar('rendered_pdf_sha256', { length: 64 }),
    // Reverse charge decided at issue (the fleet's setting; a credit note copies it).
    reverseCharge: boolean('reverse_charge').notNull().default(false),
    // The e-invoice decided at issue: { format, reason, buyerReference, buyerEmail },
    // null for none. A snapshot written before e-invoicing has none.
    einvoice: jsonb('einvoice'),
    // The company timezone its dates print in; null (before v0.1.57) prints them in UTC.
    timeZone: varchar('time_zone', { length: 64 }),
    // The layout of its line table; null (before v0.1.57) is the first one.
    tableLayout: smallint('table_layout'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'invoice_snapshots_source_check',
      sql`${t.source} IN ('issue', 'backfill', 'first_render')`,
    ),
  ],
);

export const INVOICE_EINVOICE_FORMATS = [
  'zugferd',
  'xrechnung_cii',
  'xrechnung_ubl',
  'peppol_bis',
  'pint_anz',
  'pint_sg',
  'jp_pint',
] as const;

/**
 * The e-invoice files of an issued invoice, one per format, generated once and
 * never changed, so every download returns the same bytes. Written only by
 * einvoice-store.ts (services); a delete happens only with its invoice.
 */
export const invoiceEInvoices = pgTable(
  'invoice_einvoices',
  {
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    format: varchar('format', { length: 16, enum: INVOICE_EINVOICE_FORMATS }).notNull(),
    fileName: varchar('file_name', { length: 120 }).notNull(),
    contentType: varchar('content_type', { length: 64 }).notNull(),
    byteSize: integer('byte_size').notNull(),
    sha256: varchar('sha256', { length: 64 }).notNull(),
    bytes: bytea('bytes').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_invoice_einvoices_invoice_format').on(t.invoiceId, t.format),
    check(
      'invoice_einvoices_format_check',
      sql`${t.format} IN ('zugferd', 'xrechnung_cii', 'xrechnung_ubl', 'peppol_bis', 'pint_anz', 'pint_sg', 'jp_pint')`,
    ),
  ],
);

/** The kinds of invoice issue problems an operator must act on. */
export const INVOICE_ISSUE_ALERT_KINDS = [
  'rules_missing',
  'exemption_note_missing',
  'number_overlap',
  'number_taken',
  'numbering_invalid',
  'reverse_charge_not_applied',
] as const;
export type InvoiceIssueAlertKind = (typeof INVOICE_ISSUE_ALERT_KINDS)[number];

/**
 * One row per refused or incomplete invoice issue, written on its own
 * connection so a refused issue's rollback keeps it; the metrics collector
 * counts them for the Grafana alert. Pruned after 30 days.
 */
export const invoiceIssueAlerts = pgTable(
  'invoice_issue_alerts',
  {
    id: serial('id').primaryKey(),
    kind: varchar('kind', { length: 40, enum: INVOICE_ISSUE_ALERT_KINDS }).notNull(),
    invoiceNumber: varchar('invoice_number', { length: 100 }),
    templateRevisionId: text('template_revision_id'),
    details: jsonb('details').notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_invoice_issue_alerts_created_at').on(t.createdAt),
    check(
      'invoice_issue_alerts_kind_check',
      sql`${t.kind} IN ('rules_missing', 'exemption_note_missing', 'number_overlap', 'number_taken', 'numbering_invalid', 'reverse_charge_not_applied')`,
    ),
  ],
);

/**
 * The last failure of an issued invoice's decided e-invoice: its
 * problems (empty for an error that may pass on a retry) and the release that
 * tried. The daily retry skips a data problem until a new release runs.
 */
export const invoiceEInvoiceFailures = pgTable(
  'invoice_einvoice_failures',
  {
    invoiceId: text('invoice_id')
      .primaryKey()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    format: varchar('format', { length: 16, enum: INVOICE_EINVOICE_FORMATS }).notNull(),
    problems: text('problems').array().notNull().default([]),
    release: varchar('release', { length: 40 }).notNull(),
    attempts: integer('attempts').notNull().default(1),
    lastFailedAt: timestamp('last_failed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('idx_invoice_einvoice_failures_last_failed_at').on(t.lastFailedAt)],
);
