// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  pgTable,
  text,
  serial,
  varchar,
  integer,
  timestamp,
  uuid,
  index,
  uniqueIndex,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { RECEIVED_PAYMENT_METHODS } from '@evtivity/lib/invoice-payment-state';
import type { ReceivedPaymentMethod } from '@evtivity/lib/invoice-payment-state';
import { createId } from '../lib/id.js';
import { drivers, fleets } from './drivers.js';
import { users } from './identity.js';
import { invoices } from './invoices.js';

const METHOD_LIST = RECEIVED_PAYMENT_METHODS.map((method) => `'${method}'`).join(', ');

// Money that arrived (the payment ledger, GitHub discussion 80). Its allocations assign
// parts of it to invoices; the unallocated remainder is credit held for the payer, or is
// closed by a refund made outside EVtivity. Rows are never deleted: a mistake is reversed.
export const receivedPayments = pgTable(
  'received_payments',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('receivedPayment')),
    currency: varchar('currency', { length: 3 }).notNull(),
    amountCents: integer('amount_cents').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    method: varchar('method', { length: 32 }).$type<ReceivedPaymentMethod>().notNull(),
    reference: varchar('reference', { length: 200 }),
    note: varchar('note', { length: 500 }),
    payerDriverId: text('payer_driver_id').references(() => drivers.id, { onDelete: 'set null' }),
    payerFleetId: text('payer_fleet_id').references(() => fleets.id, { onDelete: 'restrict' }),
    // The sum of the payment's received_payment_refunds rows (checked at commit); the day and
    // the reference are those of the refund recorded last.
    refundedCents: integer('refunded_cents').notNull().default(0),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    refundReference: varchar('refund_reference', { length: 200 }),
    reversedAt: timestamp('reversed_at', { withTimezone: true }),
    reversedReason: varchar('reversed_reason', { length: 500 }),
    // The client's id of the create request: a repeat returns the first payment.
    requestId: uuid('request_id'),
    recordedByUserId: text('recorded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_received_payments_received_at').on(table.receivedAt),
    index('idx_received_payments_payer_driver_id').on(table.payerDriverId),
    index('idx_received_payments_payer_fleet_id').on(table.payerFleetId),
    uniqueIndex('uq_received_payments_request_id')
      .on(table.requestId)
      .where(sql`request_id IS NOT NULL`),
    check('received_payments_amount_check', sql`${table.amountCents} > 0`),
    check(
      'received_payments_refund_check',
      sql`${table.refundedCents} >= 0 AND ${table.refundedCents} <= ${table.amountCents} AND (${table.refundedCents} = 0 OR ${table.refundedAt} IS NOT NULL)`,
    ),
    check('received_payments_method_check', sql.raw(`"method" IN (${METHOD_LIST})`)),
    check(
      'received_payments_reversal_check',
      sql`(${table.reversedAt} IS NULL) = (${table.reversedReason} IS NULL)`,
    ),
    // Captured card money is never refunded or reversed on the ledger.
    check(
      'received_payments_provider_check',
      sql`${table.method} <> 'provider' OR (${table.refundedCents} = 0 AND ${table.reversedAt} IS NULL)`,
    ),
  ],
);

// One part of a payment assigned to one invoice. Released (never deleted) when the
// payment is reversed, the invoice is credited or a person moves the money.
export const receivedPaymentAllocations = pgTable(
  'received_payment_allocations',
  {
    id: serial('id').primaryKey(),
    paymentId: text('payment_id')
      .notNull()
      .references(() => receivedPayments.id, { onDelete: 'restrict' }),
    invoiceId: text('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'restrict' }),
    amountCents: integer('amount_cents').notNull(),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    releasedReason: varchar('released_reason', { length: 500 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_received_payment_allocations_payment_id').on(table.paymentId),
    index('idx_received_payment_allocations_invoice_id').on(table.invoiceId),
    uniqueIndex('uq_received_payment_allocations_active')
      .on(table.paymentId, table.invoiceId)
      .where(sql`released_at IS NULL`),
    check('received_payment_allocations_amount_check', sql`${table.amountCents} > 0`),
    check(
      'received_payment_allocations_release_check',
      sql`(${table.releasedAt} IS NULL) = (${table.releasedReason} IS NULL)`,
    ),
  ],
);

// One refund of unallocated money of a recorded payment, made outside EVtivity. Never changed
// or deleted; `recorded_by_user_id` is null for refunds stored before v0.1.57.
export const receivedPaymentRefunds = pgTable(
  'received_payment_refunds',
  {
    id: serial('id').primaryKey(),
    paymentId: text('payment_id')
      .notNull()
      .references(() => receivedPayments.id, { onDelete: 'restrict' }),
    amountCents: integer('amount_cents').notNull(),
    refundedAt: timestamp('refunded_at', { withTimezone: true }).notNull(),
    reference: varchar('reference', { length: 200 }),
    recordedByUserId: text('recorded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_received_payment_refunds_payment_id').on(table.paymentId),
    index('idx_received_payment_refunds_refunded_at').on(table.refundedAt),
    check('received_payment_refunds_amount_check', sql`${table.amountCents} > 0`),
  ],
);

/** The hand writes on a payment that take a client request id (allocate, release, reverse, refund). */
export const RECEIVED_PAYMENT_REQUEST_ACTIONS = [
  'allocate',
  'release',
  'reverse',
  'refund',
] as const;

// The client request id of each hand write on a payment, written in the write's transaction:
// a repeat of the same id returns the payment as it is and records nothing. Never changed or
// deleted.
export const receivedPaymentRequests = pgTable(
  'received_payment_requests',
  {
    requestId: uuid('request_id').primaryKey(),
    paymentId: text('payment_id')
      .notNull()
      .references(() => receivedPayments.id, { onDelete: 'restrict' }),
    action: varchar('action', { length: 16 }).notNull(),
    // SHA-256 of what was asked for: the id with other content is refused. Null before v0.1.57.
    contentHash: varchar('content_hash', { length: 64 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_received_payment_requests_payment_id').on(table.paymentId),
    check(
      'received_payment_requests_action_check',
      sql.raw(
        `"action" IN (${RECEIVED_PAYMENT_REQUEST_ACTIONS.map((action) => `'${action}'`).join(', ')})`,
      ),
    ),
  ],
);
