// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Received payments (GitHub discussion 80, the payment ledger): money that arrived outside
// a payment provider and its allocation to invoices. Every write goes through the single
// writer `invoice-payment.service` (safety spec I1 to I9); this file only reads the ledger
// tables. Ledger data is company-wide money, so every route needs access to every site,
// else 404 (P11). Fleet users never reach the ledger (no fleet scope).

import { PAYMENT_MAX_CENTS } from '@evtivity/lib/finance-lists';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, asc, count, eq, gte, ilike, isNull, lte, ne, sql, type SQL } from 'drizzle-orm';
import {
  db,
  drivers,
  fleets,
  invoices,
  receivedPaymentAllocations,
  receivedPaymentRefunds,
  receivedPayments,
  users,
} from '@evtivity/database';
import { escapeLikePattern } from '@evtivity/lib';
import {
  RECEIVED_PAYMENT_METHODS,
  RECORDABLE_PAYMENT_METHODS,
} from '@evtivity/lib/invoice-payment-state';
import {
  allocatePayment,
  recordPayment,
  recordRefund,
  releaseAllocation,
  reversePayment,
} from '@evtivity/services/invoice-payment.service';
import type { RecordPaymentInput } from '@evtivity/services/invoice-payment.service';
import { refundItem } from './finance.js';
import { listRefunds } from '@evtivity/services/finance-summary.service';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import {
  arrayResponse,
  errorWith,
  itemResponse,
  paginatedResponse,
} from '../lib/response-schemas.js';
import { ERROR_CODES, type ErrorCode } from '../lib/error-codes.generated.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { requireAllSiteAccess } from '../lib/site-access.js';
import { receivedPaymentListSort } from '../lib/sorts/received-payment-list-sort.js';

const paymentAccessDenied = {
  error: 'Received payment not found',
  code: 'RECEIVED_PAYMENT_NOT_FOUND',
} as const;
const invoiceAccessDenied = { error: 'Invoice not found', code: 'INVOICE_NOT_FOUND' } as const;

const cents = z.number().int().min(1).max(PAYMENT_MAX_CENTS);

const receivedPaymentItem = z
  .object({
    id: z.string().describe('Received payment ID (rpy_ prefix)'),
    currency: z.string().length(3).describe('ISO 4217 currency of the payment'),
    amountCents: z.number().int().describe('Amount that arrived, in cents'),
    allocatedCents: z
      .number()
      .int()
      .describe('Sum of the active allocations to invoices, in cents'),
    remainderCents: z
      .number()
      .int()
      .describe(
        'Unallocated money: amount less the active allocations and the recorded refunds, in cents. Zero for a reversed payment. For a provider payment it is card money a credit note released, held for the re-bill of its sessions and never assignable',
      ),
    receivedAt: z.coerce.date().describe('When the money arrived'),
    method: z.enum(RECEIVED_PAYMENT_METHODS).describe('How the money arrived'),
    reference: z.string().nullable().describe('Bank or other reference of the payment'),
    note: z.string().nullable().describe('Free-text note of the operator'),
    payerDriverId: z.string().nullable().describe('Driver who paid, null when not recorded'),
    payerFleetId: z.string().nullable().describe('Fleet that paid, null when not recorded'),
    refundedCents: z
      .number()
      .int()
      .describe('Unallocated money refunded outside EVtivity, the sum of every refund, in cents'),
    refundedAt: z.coerce
      .date()
      .nullable()
      .describe('When the refund recorded last was made; the detail lists every refund'),
    refundReference: z.string().nullable().describe('Reference of the refund recorded last'),
    reversedAt: z.coerce
      .date()
      .nullable()
      .describe('When the payment was reversed as a mistake, null while it stands'),
    reversedReason: z.string().nullable().describe('Why the payment was reversed'),
    recordedByUserId: z
      .string()
      .nullable()
      .describe('User who recorded the payment, null for the system'),
    createdAt: z.coerce.date().describe('When the payment was recorded'),
    updatedAt: z.coerce.date().describe('When the payment last changed'),
  })
  .loose();

const allocationItem = z
  .object({
    id: z.number().int().describe('Allocation ID'),
    invoiceId: z.string().describe('Invoice the money is allocated to'),
    invoiceNumber: z.string().describe('Number of that invoice'),
    amountCents: z.number().int().describe('Allocated amount, in cents'),
    releasedAt: z.coerce
      .date()
      .nullable()
      .describe('When the allocation was released, null while it is active'),
    releasedReason: z.string().nullable().describe('Why the allocation was released'),
    createdAt: z.coerce.date().describe('When the money was allocated'),
  })
  .loose();

const paymentRefundItem = z
  .object({
    id: z.number().int().describe('Refund ID'),
    amountCents: z.number().int().describe('Refunded amount, in cents'),
    refundedAt: z.coerce.date().describe('When the refund was made'),
    reference: z.string().nullable().describe('Reference of the refund'),
    recordedByUserId: z
      .string()
      .nullable()
      .describe('User who recorded the refund, null when unknown'),
    recordedByName: z
      .string()
      .nullable()
      .describe('Name of that user, else the email address, null when unknown'),
    createdAt: z.coerce.date().describe('When the refund was recorded'),
  })
  .loose();

const receivedPaymentDetail = receivedPaymentItem
  .extend({
    payerName: z.string().nullable().describe('Fleet name, else driver name, of the payer'),
    allocations: z
      .array(allocationItem)
      .describe('Every allocation of the payment, active and released, oldest first'),
    refunds: z.array(paymentRefundItem).describe('Every recorded refund, by date, oldest first'),
  })
  .loose();

const invoicePaymentItem = z
  .object({
    allocationId: z.number().int().describe('Allocation ID'),
    paymentId: z.string().describe('Received payment the money came from'),
    amountCents: z.number().int().describe('Allocated amount, in cents'),
    currency: z.string().length(3).describe('ISO 4217 currency'),
    method: z.enum(RECEIVED_PAYMENT_METHODS).describe('How the money arrived'),
    receivedAt: z.coerce.date().describe('When the money arrived'),
    reference: z.string().nullable().describe('Reference of the payment'),
    paymentReversedAt: z.coerce
      .date()
      .nullable()
      .describe('When the payment was reversed, null while it stands'),
    releasedAt: z.coerce
      .date()
      .nullable()
      .describe('When the allocation was released, null while it is active'),
    releasedReason: z.string().nullable().describe('Why the allocation was released'),
    createdAt: z.coerce.date().describe('When the money was allocated'),
  })
  .loose();

const paymentParams = z.object({
  id: ID_PARAMS.receivedPaymentId.describe('Received payment ID'),
});
const allocationParams = paymentParams.extend({
  allocationId: z.coerce.number().int().min(1).describe('Allocation ID'),
});
const invoiceParams = z.object({ id: ID_PARAMS.invoiceId.describe('Invoice ID') });

const listQuery = paginationQuery.extend({
  search: z.string().max(200).optional().describe('Matches part of the payment reference'),
  method: z.enum(RECEIVED_PAYMENT_METHODS).optional().describe('Only payments of this method'),
  payerDriverId: ID_PARAMS.driverId.optional().describe('Only payments of this driver'),
  payerFleetId: ID_PARAMS.fleetId.optional().describe('Only payments of this fleet'),
  receivedFrom: z.iso.datetime().optional().describe('Only payments received at or after'),
  receivedTo: z.iso.datetime().optional().describe('Only payments received at or before'),
  unallocated: z
    .enum(['true', 'false'])
    .optional()
    .describe(
      'true lists only recorded payments (not provider) that are not reversed and have unallocated money',
    ),
  ...receivedPaymentListSort.query,
});

const confirmOtherPayerInvoiceIds = z
  .array(ID_PARAMS.invoiceId)
  .max(100)
  .optional()
  .describe(
    "Invoices billed to another driver or fleet than the payment's payer that the caller confirmed this payment settles; an allocation to such an invoice not listed here is 409 PAYMENT_PAYER_MISMATCH. The audit rows record the confirmation",
  );

const allocationRequest = z.object({
  invoiceId: ID_PARAMS.invoiceId.describe('Invoice to allocate to'),
  amountCents: cents.describe('Amount to allocate, in cents'),
});

const createBody = z.object({
  requestId: z
    .guid()
    .describe(
      'Client id of this request: a repeat with the same id and the same request returns the first payment (200) and records nothing; the id sent with another request is 409 PAYMENT_REQUEST_ID_REUSED',
    ),
  amountCents: cents.describe('Amount that arrived, in cents'),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .describe(
      'ISO 4217 currency of the payment: the company currency or a supported code (400 PAYMENT_CURRENCY_UNSUPPORTED)',
    ),
  receivedAt: z.iso
    .datetime()
    .describe('When the money arrived; not in the future (400 VALIDATION_ERROR)'),
  method: z
    .enum(RECORDABLE_PAYMENT_METHODS as [string, ...string[]])
    .describe('How the money arrived; provider is set only by the invoice issue'),
  reference: z.string().max(200).nullable().optional().describe('Bank or other reference'),
  note: z.string().max(500).nullable().optional().describe('Free-text note'),
  payerDriverId: ID_PARAMS.driverId
    .nullable()
    .optional()
    .describe('Driver who paid; needs drivers:read'),
  payerFleetId: ID_PARAMS.fleetId
    .nullable()
    .optional()
    .describe('Fleet that paid; needs fleets:read'),
  allocations: z
    .array(allocationRequest)
    .max(100)
    .optional()
    .describe('Parts to allocate to invoices in the same transaction; needs invoices:read'),
  confirmOtherPayerInvoiceIds,
  refuseSimilar: z
    .boolean()
    .optional()
    .describe(
      'true: 409 PAYMENT_SIMILAR_RECORDED when the same payment (payer, amount, currency, reference, day) was recorded in the last 15 minutes, so a form can ask first. Default false',
    ),
});

/** The client's id of a hand write, created once per form: a retry repeats it. */
const writeRequestId = z
  .guid()
  .describe(
    'Client id of this request: a repeat with the same id returns the payment as it is (200) and records nothing; an id used for another payment or action is 400 VALIDATION_ERROR, with other values 409 PAYMENT_REQUEST_ID_REUSED',
  );

const allocateBody = z.object({
  requestId: writeRequestId,
  allocations: z.array(allocationRequest).min(1).max(100).describe('Parts to allocate'),
  confirmOtherPayerInvoiceIds,
});
const reasonBody = z.object({
  requestId: writeRequestId,
  reason: z.string().min(1).max(500).describe('Why, kept in the ledger and its audit log'),
});
const refundBody = z.object({
  requestId: writeRequestId,
  amountCents: cents.describe('Unallocated money refunded outside EVtivity, in cents'),
  refundedAt: z.iso
    .datetime()
    .describe(
      'When the refund was made; not in the future and not before the payment arrived (400 VALIDATION_ERROR)',
    ),
  reference: z.string().max(200).nullable().optional().describe('Reference of the refund'),
});

const paymentNotFound = errorWith(
  'Received payment or allocation not found, or the user is restricted to some sites',
  [ERROR_CODES.RECEIVED_PAYMENT_NOT_FOUND],
);
const invoiceNotFound = errorWith('Invoice not found, or the user is restricted to some sites', [
  ERROR_CODES.INVOICE_NOT_FOUND,
]);
const insufficient = errorWith('Missing permission', [ERROR_CODES.INSUFFICIENT_PERMISSIONS]);

// The SQL sum of a payment's active allocations. Qualified by hand: drizzle leaves the
// columns of a single-table select unqualified, which the subquery would resolve to itself.
const allocatedSql = sql<number>`COALESCE((
  SELECT SUM(rpa.amount_cents) FROM received_payment_allocations rpa
  WHERE rpa.payment_id = "received_payments"."id" AND rpa.released_at IS NULL
), 0)::int`;

const paymentColumns = {
  id: receivedPayments.id,
  currency: receivedPayments.currency,
  amountCents: receivedPayments.amountCents,
  allocatedCents: allocatedSql,
  receivedAt: receivedPayments.receivedAt,
  method: receivedPayments.method,
  reference: receivedPayments.reference,
  note: receivedPayments.note,
  payerDriverId: receivedPayments.payerDriverId,
  payerFleetId: receivedPayments.payerFleetId,
  refundedCents: receivedPayments.refundedCents,
  refundedAt: receivedPayments.refundedAt,
  refundReference: receivedPayments.refundReference,
  reversedAt: receivedPayments.reversedAt,
  reversedReason: receivedPayments.reversedReason,
  recordedByUserId: receivedPayments.recordedByUserId,
  createdAt: receivedPayments.createdAt,
  updatedAt: receivedPayments.updatedAt,
};

// The payer's name for the detail page: the fleet's name, else the driver's full name.
const payerNameSql = sql<string | null>`COALESCE(
  (SELECT f.name FROM fleets f WHERE f.id = "received_payments"."payer_fleet_id"),
  (SELECT NULLIF(trim(concat_ws(' ', d.first_name, d.last_name)), '') FROM drivers d
    WHERE d.id = "received_payments"."payer_driver_id")
)`;

type PaymentRow = {
  [K in keyof typeof paymentColumns]: unknown;
} & { amountCents: number; allocatedCents: number; refundedCents: number; reversedAt: Date | null };

function withRemainder<T extends PaymentRow>(row: T): T & { remainderCents: number } {
  const remainderCents =
    row.reversedAt != null ? 0 : row.amountCents - row.refundedCents - row.allocatedCents;
  return { ...row, remainderCents };
}

async function loadPaymentDetail(id: string) {
  const [row] = await db
    .select({ ...paymentColumns, payerName: payerNameSql })
    .from(receivedPayments)
    .where(eq(receivedPayments.id, id));
  if (row == null) return null;
  const allocations = await db
    .select({
      id: receivedPaymentAllocations.id,
      invoiceId: receivedPaymentAllocations.invoiceId,
      invoiceNumber: invoices.invoiceNumber,
      amountCents: receivedPaymentAllocations.amountCents,
      releasedAt: receivedPaymentAllocations.releasedAt,
      releasedReason: receivedPaymentAllocations.releasedReason,
      createdAt: receivedPaymentAllocations.createdAt,
    })
    .from(receivedPaymentAllocations)
    .innerJoin(invoices, eq(invoices.id, receivedPaymentAllocations.invoiceId))
    .where(eq(receivedPaymentAllocations.paymentId, id))
    .orderBy(asc(receivedPaymentAllocations.id));
  const refunds = await db
    .select({
      id: receivedPaymentRefunds.id,
      amountCents: receivedPaymentRefunds.amountCents,
      refundedAt: receivedPaymentRefunds.refundedAt,
      reference: receivedPaymentRefunds.reference,
      recordedByUserId: receivedPaymentRefunds.recordedByUserId,
      recordedByName: sql<
        string | null
      >`COALESCE(NULLIF(trim(concat_ws(' ', ${users.firstName}, ${users.lastName})), ''), ${users.email})`,
      createdAt: receivedPaymentRefunds.createdAt,
    })
    .from(receivedPaymentRefunds)
    .leftJoin(users, eq(users.id, receivedPaymentRefunds.recordedByUserId))
    .where(eq(receivedPaymentRefunds.paymentId, id))
    .orderBy(asc(receivedPaymentRefunds.refundedAt), asc(receivedPaymentRefunds.id));
  return { ...withRemainder(row), allocations, refunds };
}

/** The detail after a write; the payment exists, the service just wrote it. */
async function paymentAfterWrite(id: string) {
  const detail = await loadPaymentDetail(id);
  if (detail == null) throw new Error(`Received payment ${id} missing after its write`);
  return detail;
}

/** Ledger data is company-wide money: all-site users only, else 404. */
async function ledgerAccess(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  return requireAllSiteAccess(request, reply, paymentAccessDenied);
}

/** Allocating names invoices, so it needs invoices:read on top of payments:write. */
async function refuseWithoutInvoiceRead(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<boolean> {
  if (await requestHasPermission(request, 'invoices:read')) return false;
  await reply.status(403).send({
    error: 'Allocating a payment to invoices needs the invoices:read permission',
    code: 'INSUFFICIENT_PERMISSIONS',
  });
  return true;
}

async function refuseWithoutPayerRead(
  request: FastifyRequest,
  reply: FastifyReply,
  permission: 'drivers:read' | 'fleets:read',
): Promise<boolean> {
  if (await requestHasPermission(request, permission)) return false;
  await reply.status(403).send({
    error: `Naming the payer needs the ${permission} permission`,
    code: 'INSUFFICIENT_PERMISSIONS',
  });
  return true;
}

const LEDGER_409: readonly [ErrorCode, ...ErrorCode[]] = [
  ERROR_CODES.INVOICE_PAYMENT_EXCEEDS_OUTSTANDING,
  ERROR_CODES.PAYMENT_ALLOCATION_EXCEEDS_REMAINDER,
  ERROR_CODES.INVOICE_NOT_PAYABLE,
  ERROR_CODES.PAYMENT_ALLOCATION_EXISTS,
  ERROR_CODES.PAYMENT_ALREADY_REVERSED,
  ERROR_CODES.PAYMENT_PAYER_MISMATCH,
];

export function receivedPaymentRoutes(app: FastifyInstance): void {
  app.get(
    '/received-payments',
    {
      onRequest: [authorize('payments:read')],
      schema: {
        tags: ['Received Payments'],
        summary: 'List received payments',
        operationId: 'listReceivedPayments',
        description:
          'Money recorded as received outside a payment provider, newest first, with its allocated and unallocated amounts. search matches part of the reference. Ledger data spans sites, so a user restricted to some sites gets 404 RECEIVED_PAYMENT_NOT_FOUND.',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(listQuery),
        response: {
          200: paginatedResponse(receivedPaymentItem),
          404: paymentNotFound,
        },
      },
    },
    async (request, reply) => {
      if (!(await ledgerAccess(request, reply))) return;
      const query = request.query as z.infer<typeof listQuery>;
      const { page, limit } = query;
      const conditions: SQL[] = [];
      const term = query.search?.trim() ?? '';
      if (term !== '') {
        conditions.push(ilike(receivedPayments.reference, `%${escapeLikePattern(term)}%`));
      }
      if (query.method != null) conditions.push(eq(receivedPayments.method, query.method));
      if (query.payerDriverId != null) {
        conditions.push(eq(receivedPayments.payerDriverId, query.payerDriverId));
      }
      if (query.payerFleetId != null) {
        conditions.push(eq(receivedPayments.payerFleetId, query.payerFleetId));
      }
      if (query.receivedFrom != null) {
        conditions.push(gte(receivedPayments.receivedAt, new Date(query.receivedFrom)));
      }
      if (query.receivedTo != null) {
        conditions.push(lte(receivedPayments.receivedAt, new Date(query.receivedTo)));
      }
      if (query.unallocated === 'true') {
        conditions.push(
          isNull(receivedPayments.reversedAt),
          ne(receivedPayments.method, 'provider'),
          sql`${receivedPayments.amountCents} - ${receivedPayments.refundedCents} - ${allocatedSql} > 0`,
        );
      }
      const where = conditions.length > 0 ? and(...conditions) : undefined;
      const [rows, totals] = await Promise.all([
        db
          .select(paymentColumns)
          .from(receivedPayments)
          .where(where)
          .orderBy(...receivedPaymentListSort.orderBy(query))
          .limit(limit)
          .offset((page - 1) * limit),
        db.select({ count: count() }).from(receivedPayments).where(where),
      ]);
      const data = rows.map(withRemainder);
      return { data, total: totals[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  app.get(
    '/received-payments/:id',
    {
      onRequest: [authorize('payments:read')],
      schema: {
        tags: ['Received Payments'],
        summary: 'Get a received payment',
        operationId: 'getReceivedPayment',
        description:
          'The payment with every allocation (active and released) and the invoice number of each, its refund and its reversal.',
        security: [{ bearerAuth: [] }],
        params: zodSchema(paymentParams),
        response: {
          200: itemResponse(receivedPaymentDetail),
          404: paymentNotFound,
        },
      },
    },
    async (request, reply) => {
      if (!(await ledgerAccess(request, reply))) return;
      const { id } = request.params as z.infer<typeof paymentParams>;
      const detail = await loadPaymentDetail(id);
      if (detail == null) {
        await reply.status(404).send(paymentAccessDenied);
        return;
      }
      return detail;
    },
  );

  app.post(
    '/received-payments',
    {
      onRequest: [authorize('payments:write')],
      schema: {
        tags: ['Received Payments'],
        summary: 'Record a received payment',
        operationId: 'recordReceivedPayment',
        description:
          'Records money that arrived (bank transfer, cash, direct debit, a card payment outside EVtivity, other) and optionally allocates parts of it to issued invoices in the same transaction. An invoice whose allocated sum reaches its total moves to paid. Allocations need invoices:read, naming the payer driver drivers:read and the payer fleet fleets:read (403 INSUFFICIENT_PERMISSIONS, the same for an unknown id). A repeat with the same requestId and the same request returns the first payment with 200 and records nothing; the requestId sent with another request is 409 PAYMENT_REQUEST_ID_REUSED. With refuseSimilar the same payment recorded in the last 15 minutes is 409 PAYMENT_SIMILAR_RECORDED. 400 PAYMENT_CURRENCY_MISMATCH when an invoice is in another currency, 400 PAYMENT_CURRENCY_UNSUPPORTED for a currency that is neither the company currency nor a supported code, 409 PAYMENT_PAYER_MISMATCH for an invoice of another payer not listed in confirmOtherPayerInvoiceIds, 409 when an allocation is above what an invoice still owes or what the payment has left, or the invoice cannot take a payment.',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createBody),
        response: {
          200: itemResponse(receivedPaymentDetail),
          201: itemResponse(receivedPaymentDetail),
          400: errorWith('Invalid payment or an invoice in another currency', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.PAYMENT_CURRENCY_MISMATCH,
            ERROR_CODES.PAYMENT_CURRENCY_UNSUPPORTED,
          ]),
          403: insufficient,
          404: errorWith('Site-restricted user, or an invoice, driver or fleet not found', [
            ERROR_CODES.RECEIVED_PAYMENT_NOT_FOUND,
            ERROR_CODES.INVOICE_NOT_FOUND,
            ERROR_CODES.DRIVER_NOT_FOUND,
            ERROR_CODES.FLEET_NOT_FOUND,
          ]),
          409: errorWith(
            'The allocation cannot be made, or the requestId was used for another payment',
            [
              ...LEDGER_409,
              ERROR_CODES.PAYMENT_REQUEST_ID_REUSED,
              ERROR_CODES.PAYMENT_SIMILAR_RECORDED,
            ],
          ),
        },
      },
    },
    async (request, reply) => {
      if (!(await ledgerAccess(request, reply))) return;
      const body = request.body as z.infer<typeof createBody>;
      const allocations = body.allocations ?? [];
      if (allocations.length > 0 && (await refuseWithoutInvoiceRead(request, reply))) return;
      // Naming a payer needs the right to read it, decided before the lookup, so an
      // unknown id answers like an existing one (review PP-I3).
      if (
        (body.payerDriverId != null &&
          (await refuseWithoutPayerRead(request, reply, 'drivers:read'))) ||
        (body.payerFleetId != null && (await refuseWithoutPayerRead(request, reply, 'fleets:read')))
      ) {
        return;
      }
      if (body.payerDriverId != null) {
        const [driver] = await db
          .select({ id: drivers.id })
          .from(drivers)
          .where(eq(drivers.id, body.payerDriverId));
        if (driver == null) {
          await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
          return;
        }
      }
      if (body.payerFleetId != null) {
        const [fleet] = await db
          .select({ id: fleets.id })
          .from(fleets)
          .where(eq(fleets.id, body.payerFleetId));
        if (fleet == null) {
          await reply.status(404).send({ error: 'Fleet not found', code: 'FLEET_NOT_FOUND' });
          return;
        }
      }
      const result = await recordPayment(
        {
          requestId: body.requestId,
          amountCents: body.amountCents,
          currency: body.currency,
          receivedAt: new Date(body.receivedAt),
          method: body.method as RecordPaymentInput['method'],
          reference: body.reference ?? null,
          note: body.note ?? null,
          payerDriverId: body.payerDriverId ?? null,
          payerFleetId: body.payerFleetId ?? null,
          allocations,
          confirmOtherPayerInvoiceIds: body.confirmOtherPayerInvoiceIds ?? [],
          refuseSimilar: body.refuseSimilar === true,
        },
        getAuditActor(request),
        request.log,
      );
      await reply
        .status(result.created ? 201 : 200)
        .send(await paymentAfterWrite(result.payment.id));
    },
  );

  app.post(
    '/received-payments/:id/allocations',
    {
      onRequest: [authorize('payments:write', 'invoices:read')],
      schema: {
        tags: ['Received Payments'],
        summary: 'Allocate a received payment to invoices',
        operationId: 'allocateReceivedPayment',
        description:
          'Allocates parts of the unallocated money of a recorded payment to issued invoices, in one transaction. An invoice whose allocated sum reaches its total moves to paid, dated when the last of its money arrived and never before its issue (a prepayment pays it on its issue date). 409 PROVIDER_PAYMENT_LOCKED for a provider payment, 409 PAYMENT_PAYER_MISMATCH for an invoice billed to another driver or fleet than the payment names, unless confirmOtherPayerInvoiceIds lists it.',
        security: [{ bearerAuth: [] }],
        params: zodSchema(paymentParams),
        body: zodSchema(allocateBody),
        response: {
          200: itemResponse(receivedPaymentDetail),
          400: errorWith('Invalid allocation or an invoice in another currency', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.PAYMENT_CURRENCY_MISMATCH,
          ]),
          404: errorWith('Payment or invoice not found, or a site-restricted user', [
            ERROR_CODES.RECEIVED_PAYMENT_NOT_FOUND,
            ERROR_CODES.INVOICE_NOT_FOUND,
          ]),
          409: errorWith('The allocation cannot be made', [
            ...LEDGER_409,
            ERROR_CODES.PROVIDER_PAYMENT_LOCKED,
            ERROR_CODES.PAYMENT_REQUEST_ID_REUSED,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await ledgerAccess(request, reply))) return;
      const { id } = request.params as z.infer<typeof paymentParams>;
      const body = request.body as z.infer<typeof allocateBody>;
      await allocatePayment(id, body.allocations, getAuditActor(request), request.log, {
        requestId: body.requestId,
        confirmOtherPayerInvoiceIds: body.confirmOtherPayerInvoiceIds ?? [],
      });
      return paymentAfterWrite(id);
    },
  );

  app.post(
    '/received-payments/:id/allocations/:allocationId/release',
    {
      onRequest: [authorize('payments:write', 'invoices:read')],
      schema: {
        tags: ['Received Payments'],
        summary: 'Release an allocation',
        operationId: 'releaseReceivedPaymentAllocation',
        description:
          'Releases one active allocation: its money becomes unallocated on the payment again and a paid invoice moves back to issued. The allocation row stays, marked released with the reason. 409 PROVIDER_PAYMENT_LOCKED for a provider payment.',
        security: [{ bearerAuth: [] }],
        params: zodSchema(allocationParams),
        body: zodSchema(reasonBody),
        response: {
          200: itemResponse(receivedPaymentDetail),
          400: errorWith('Invalid reason', [ERROR_CODES.VALIDATION_ERROR]),
          404: paymentNotFound,
          409: errorWith('The allocation was already released', [
            ERROR_CODES.PAYMENT_ALLOCATION_ALREADY_RELEASED,
            ERROR_CODES.PROVIDER_PAYMENT_LOCKED,
            ERROR_CODES.PAYMENT_REQUEST_ID_REUSED,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await ledgerAccess(request, reply))) return;
      const { id, allocationId } = request.params as z.infer<typeof allocationParams>;
      const { reason, requestId } = request.body as z.infer<typeof reasonBody>;
      await releaseAllocation(id, allocationId, reason, getAuditActor(request), request.log, {
        requestId,
      });
      return paymentAfterWrite(id);
    },
  );

  app.post(
    '/received-payments/:id/reverse',
    {
      onRequest: [authorize('payments:write')],
      schema: {
        tags: ['Received Payments'],
        summary: 'Reverse a received payment',
        operationId: 'reverseReceivedPayment',
        description:
          'Marks a payment recorded by mistake as reversed: every active allocation is released and its invoices move back to issued. Nothing is deleted. A second reversal answers 409 PAYMENT_ALREADY_REVERSED, a provider payment 409 PROVIDER_PAYMENT_LOCKED.',
        security: [{ bearerAuth: [] }],
        params: zodSchema(paymentParams),
        body: zodSchema(reasonBody),
        response: {
          200: itemResponse(receivedPaymentDetail),
          400: errorWith('Invalid reason', [ERROR_CODES.VALIDATION_ERROR]),
          404: paymentNotFound,
          409: errorWith('The payment was already reversed, or a provider captured it', [
            ERROR_CODES.PAYMENT_ALREADY_REVERSED,
            ERROR_CODES.PROVIDER_PAYMENT_LOCKED,
            ERROR_CODES.PAYMENT_REQUEST_ID_REUSED,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await ledgerAccess(request, reply))) return;
      const { id } = request.params as z.infer<typeof paymentParams>;
      const { reason, requestId } = request.body as z.infer<typeof reasonBody>;
      await reversePayment(id, reason, getAuditActor(request), request.log, { requestId });
      return paymentAfterWrite(id);
    },
  );

  app.post(
    '/received-payments/:id/refund',
    {
      onRequest: [authorize('payments:write')],
      schema: {
        tags: ['Received Payments'],
        summary: 'Record a refund of unallocated money',
        operationId: 'recordReceivedPaymentRefund',
        description:
          'Records that unallocated money of the payment (an overpayment) was refunded outside EVtivity. No payment provider is called. 409 PAYMENT_REFUND_EXCEEDS_REMAINDER when the refund is more than the payment has left, 409 PAYMENT_ALREADY_REVERSED for a reversed payment, 409 PROVIDER_PAYMENT_LOCKED for a provider payment.',
        security: [{ bearerAuth: [] }],
        params: zodSchema(paymentParams),
        body: zodSchema(refundBody),
        response: {
          200: itemResponse(receivedPaymentDetail),
          400: errorWith('Invalid refund', [ERROR_CODES.VALIDATION_ERROR]),
          404: paymentNotFound,
          409: errorWith('The refund cannot be recorded', [
            ERROR_CODES.PAYMENT_REFUND_EXCEEDS_REMAINDER,
            ERROR_CODES.PAYMENT_ALREADY_REVERSED,
            ERROR_CODES.PROVIDER_PAYMENT_LOCKED,
            ERROR_CODES.PAYMENT_REQUEST_ID_REUSED,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await ledgerAccess(request, reply))) return;
      const { id } = request.params as z.infer<typeof paymentParams>;
      const body = request.body as z.infer<typeof refundBody>;
      await recordRefund(
        id,
        {
          requestId: body.requestId,
          amountCents: body.amountCents,
          refundedAt: new Date(body.refundedAt),
          reference: body.reference ?? null,
        },
        getAuditActor(request),
        request.log,
      );
      return paymentAfterWrite(id);
    },
  );

  app.get(
    '/invoices/:id/payments',
    {
      onRequest: [authorize('invoices:read', 'payments:read')],
      schema: {
        tags: ['Received Payments'],
        summary: 'List the payments of an invoice',
        operationId: 'listInvoicePayments',
        description:
          'Every allocation to the invoice, active and released, oldest first, with the method, date and reference of its payment. Invoices span sites, so a user restricted to some sites gets 404 INVOICE_NOT_FOUND.',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invoiceParams),
        response: {
          200: arrayResponse(invoicePaymentItem),
          404: invoiceNotFound,
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, invoiceAccessDenied))) return;
      const { id } = request.params as z.infer<typeof invoiceParams>;
      const [invoice] = await db
        .select({ id: invoices.id })
        .from(invoices)
        .where(eq(invoices.id, id));
      if (invoice == null) {
        await reply.status(404).send(invoiceAccessDenied);
        return;
      }
      return db
        .select({
          allocationId: receivedPaymentAllocations.id,
          paymentId: receivedPayments.id,
          amountCents: receivedPaymentAllocations.amountCents,
          currency: receivedPayments.currency,
          method: receivedPayments.method,
          receivedAt: receivedPayments.receivedAt,
          reference: receivedPayments.reference,
          paymentReversedAt: receivedPayments.reversedAt,
          releasedAt: receivedPaymentAllocations.releasedAt,
          releasedReason: receivedPaymentAllocations.releasedReason,
          createdAt: receivedPaymentAllocations.createdAt,
        })
        .from(receivedPaymentAllocations)
        .innerJoin(receivedPayments, eq(receivedPayments.id, receivedPaymentAllocations.paymentId))
        .where(eq(receivedPaymentAllocations.invoiceId, id))
        .orderBy(asc(receivedPaymentAllocations.id));
    },
  );

  app.get(
    '/invoices/:id/refunds',
    {
      onRequest: [authorize('invoices:read', 'payments:read')],
      schema: {
        tags: ['Received Payments'],
        summary: 'Refunds of the payments on an invoice',
        operationId: 'listInvoiceRefunds',
        description:
          'The credit card refunds of the sessions and reservation fees the invoice bills, newest first (at most 100). A refund pays money back and never changes the issued invoice. Invoices span sites, so a user restricted to some sites gets 404 INVOICE_NOT_FOUND.',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invoiceParams),
        response: { 200: arrayResponse(refundItem), 404: invoiceNotFound },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, invoiceAccessDenied))) return;
      const { id } = request.params as z.infer<typeof invoiceParams>;
      const [invoice] = await db
        .select({ id: invoices.id })
        .from(invoices)
        .where(eq(invoices.id, id));
      if (invoice == null) {
        await reply.status(404).send(invoiceAccessDenied);
        return;
      }
      const { data } = await listRefunds({ range: {}, invoiceId: id, page: 1, limit: 100 });
      return data;
    },
  );
}
