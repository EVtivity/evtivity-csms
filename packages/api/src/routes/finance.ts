// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Finance figures for the Dashboard (GitHub discussion 80): session revenue, invoiced, received, outstanding
// and overdue money, revenue per month or billing period, open invoices by age, payments
// with money to assign and the refund history. Invoice and ledger data spans sites, so
// every route needs access to every site, else 404.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { getCompanyCurrency, getSystemTimezone } from '@evtivity/database';
import {
  PAYMENT_ATTENTION_DESCRIPTION,
  PAYMENT_ATTENTION_REASONS,
} from '@evtivity/services/payment-attention';
import {
  AGE_BUCKETS,
  REFUND_SOURCES,
  MAX_REVENUE_MONTHS,
  financeRevenue,
  financeSummary,
  listRefunds,
  monthStartBefore,
  monthsSpanned,
  outstandingByAge,
  paymentsToAssign,
} from '@evtivity/services/finance-summary.service';
import type { FinanceRange } from '@evtivity/services/finance-summary.service';
import { financeSessionRevenue } from '@evtivity/services/finance-session-revenue.service';
import {
  FINANCE_PAYMENT_METHODS,
  FINANCE_PAYMENT_SOURCES,
  FINANCE_PAYMENT_STATUSES,
  listFinancePayments,
} from '@evtivity/services/finance-payments.service';
import { LIST_SEARCH_MAX } from '@evtivity/lib/list-search';
import { escapeLikePattern } from '@evtivity/lib';
import { RECEIVED_PAYMENT_METHODS } from '@evtivity/lib/invoice-payment-state';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { zodSchema } from '../lib/zod-schema.js';
import { errorWith, itemResponse, paginatedResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { requireAllSiteAccess } from '../lib/site-access.js';
import {
  addCalendarDays,
  calendarDateIn,
  calendarDayBounds,
  parseCalendarDate,
} from '../lib/date-range.js';
import { DASHBOARD_RATE_LIMIT } from '../lib/dashboard-rate-limit.js';
import { financePaymentListSort } from '../lib/sorts/finance-payment-list-sort.js';

const NOT_FOUND = { error: 'Not found', code: 'NOT_FOUND' } as const;

const calendarDate = z.iso.date();

const rangeQuery = z.object({
  from: calendarDate
    .optional()
    .describe('First calendar day (YYYY-MM-DD, system timezone), inclusive'),
  to: calendarDate
    .optional()
    .describe('Last calendar day (YYYY-MM-DD, system timezone), inclusive'),
});

const revenueQuery = rangeQuery.extend({
  groupBy: z
    .enum(['month', 'period'])
    .default('month')
    .describe('month: by issue month; period: by billing period of fleet and member invoices'),
});

const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1).describe('Page number (1-based)'),
  limit: z.coerce.number().int().min(1).max(100).default(10).describe('Items per page (max 100)'),
});

const refundsQuery = rangeQuery.extend(pageQuery.shape).extend({
  source: z
    .enum(REFUND_SOURCES)
    .optional()
    .describe('provider: card payment refunds; recorded: refunds recorded on received payments'),
});

const paymentsQuery = pageQuery.extend({
  source: z
    .enum(FINANCE_PAYMENT_SOURCES)
    .optional()
    .describe(
      'ledger: received payments; provider: payment records of sessions, reservation fees and guest checkout; refund: provider and recorded refunds',
    ),
  method: z
    .enum(FINANCE_PAYMENT_METHODS)
    .optional()
    .describe(
      'Only rows of this method; payment records and their refunds count as provider, or prepaid when debited from a prepaid RFID card',
    ),
  status: z
    .enum(FINANCE_PAYMENT_STATUSES)
    .optional()
    .describe(
      'Only rows in this status (each source has its own status values); not_reversed: every status but reversed',
    ),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional()
    .describe('Only rows in this ISO 4217 currency'),
  from: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('Only rows dated at or after this time (ISO 8601)'),
  to: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('Only rows dated at or before this time (ISO 8601)'),
  search: z
    .string()
    .max(LIST_SEARCH_MAX)
    .optional()
    .describe('Part of the payer name or the reference, ignoring case'),
  unassigned: z
    .enum(['true', 'false'])
    .optional()
    .describe('true lists only received payments that are not reversed and hold money to assign'),
  hideInvoiceAssignments: z
    .enum(['true', 'false'])
    .optional()
    .describe(
      'true leaves out the ledger rows of provider payments assigned to an invoice: the same money is in the list as its payment record',
    ),
  needsAttention: z
    .enum(['true', 'false'])
    .optional()
    .describe(
      'true lists only the payment records an operator has to act on (attentionReason set)',
    ),
  ...financePaymentListSort.query,
});

const cents = (what: string) => z.number().int().describe(`${what}, in cents`);

const sessionRevenueResponse = z
  .object({
    currency: z.string().describe('Company currency every amount is in'),
    from: z.string().describe('First day of the period'),
    to: z.string().describe('Last day of the period'),
    revenueCents: cents('Session revenue of the period, tax included'),
    revenuePerSessionCents: cents('Average revenue of a billed session, tax included'),
    transactions: z
      .number()
      .int()
      .describe('Billed sessions plus reservation fee charges of the period'),
    netRevenueCents: cents('Session revenue of the period, tax excluded'),
    taxCents: cents('Tax included in the session revenue of the period'),
    electricityCostCents: cents(
      'Electricity cost of the billed sessions in the revenue, dated with their revenue',
    ),
    profitCents: cents(
      'Revenue excluding tax minus electricity cost; sessions without a cost and unpaid account sessions left out',
    ),
    costMissingSessionCount: z
      .number()
      .int()
      .describe('Billed sessions without an electricity cost, left out of the profit'),
    costMissingRevenueCents: cents('Revenue of those sessions, tax included'),
    uncollectedCents: cents(
      'Cost of the sessions nobody can be billed for (no driver, no fleet account, no guest payment and no payment), tax included; not part of the revenue',
    ),
    uncollectedSessionCount: z.number().int().describe('Number of those sessions'),
    owedCents: cents(
      'Part of the revenue drivers still owe (a declined or short credit card payment of a session started in the period), tax included',
    ),
    owedSessionCount: z.number().int().describe('Number of the sessions still owed'),
    waitingCents: cents(
      'Part of the revenue the payment provider has not answered for (a capture or a top-up whose answer is missing, of a session started in the period), tax included; not in owedCents',
    ),
    waitingSessionCount: z.number().int().describe('Number of the sessions of waitingCents'),
  })
  .loose();

const summaryResponse = z
  .object({
    currency: z.string().describe('Company currency every amount is in'),
    from: z.string().nullable().describe('First day of the range, null when open'),
    to: z.string().nullable().describe('Last day of the range, null when open'),
    issuedCount: z
      .number()
      .int()
      .describe('Invoices issued in the range (drafts and void left out)'),
    invoiced: z
      .object({
        netCents: cents('Net of invoices minus credit notes'),
        taxCents: cents('Tax of invoices minus credit notes'),
        grossCents: cents('Gross of invoices minus credit notes'),
      })
      .loose()
      .describe('Issued in the range'),
    creditNotes: z
      .object({
        count: z.number().int().describe('Credit notes issued in the range'),
        grossCents: cents('Their gross amount, positive'),
      })
      .loose()
      .describe('Credit notes issued in the range'),
    received: z
      .object({
        totalCents: cents(
          'Payments that arrived in the period less the recorded refunds made in the period; may be negative',
        ),
        arrivedCents: cents('Payments that arrived in the period'),
        refundedCents: cents('Recorded refunds made in the period'),
        allocatedCents: cents(
          'Active allocations to invoices of the payments that arrived in the period',
        ),
        unallocatedCents: cents('Credit of recorded payments not yet allocated or refunded'),
        heldCents: cents(
          'Card money a credit note released from a paid invoice, held for the re-bill of its sessions; never assignable',
        ),
        otherCurrencyCount: z
          .number()
          .int()
          .describe('Payments of the range in another currency, in none of these amounts'),
      })
      .loose()
      .describe('Money received in the range by payment date, reversed payments left out'),
    outstandingCents: cents('What open invoices of every period still owe now'),
    overdue: z
      .object({
        cents: cents('Outstanding past the due date now'),
        count: z.number().int().describe('Overdue invoices now'),
      })
      .loose()
      .describe('Overdue invoices of every period now'),
    unpaidCount: z
      .number()
      .int()
      .describe(
        'Invoices of every period with money outstanding now (unpaid, partly paid, overdue)',
      ),
    otherCurrencies: z
      .array(
        z
          .object({
            currency: z.string().describe('ISO 4217 currency'),
            openCount: z.number().int().describe('Its invoices with money outstanding now'),
            overdueCount: z.number().int().describe('Those past their due date'),
          })
          .loose(),
      )
      .describe('Open invoices in another currency, in none of these amounts and counts'),
    partiallyPaid: z
      .object({
        count: z
          .number()
          .int()
          .describe('Invoices of every period partly paid and not past due now'),
        cents: cents('What they still owe'),
      })
      .loose()
      .describe(
        'Invoices in the payment state partially_paid now; a partly paid invoice past its due date counts as overdue',
      ),
    refunds: z
      .object({
        providerCents: cents('Succeeded provider refunds of card payments'),
        providerCount: z.number().int().describe('Their count'),
        recordedCents: cents('Refunds recorded on received payments'),
        recordedCount: z.number().int().describe('Recorded refunds, each counted once'),
      })
      .loose()
      .nullable()
      .describe('Refunds made in the range; null without payments:read'),
    notInvoiced: z
      .object({
        cents: cents('Cost of the sessions, tax included, before a fleet discount'),
        count: z.number().int().describe('Number of the sessions'),
      })
      .loose()
      .nullable()
      .describe(
        'Ended sessions billed on account to a fleet that no invoice holds yet, now; null without payments:read',
      ),
  })
  .loose();

const revenueResponse = z
  .object({
    currency: z.string().describe('Company currency every amount is in'),
    groupBy: z.enum(['month', 'period']).describe('How rows are grouped'),
    from: z.string().describe('First day of the range'),
    to: z.string().describe('Last day of the range'),
    rows: z
      .array(
        z
          .object({
            key: z.string().describe('YYYY-MM for a month, YYYY-MM-DD..YYYY-MM-DD for a period'),
            periodStart: z.string().nullable().describe('First day of the billing period'),
            periodEnd: z.string().nullable().describe('Last day of the billing period'),
            netCents: cents('Net of invoices minus credit notes'),
            taxCents: cents('Tax of invoices minus credit notes'),
            grossCents: cents('Gross of invoices minus credit notes'),
            creditedCents: cents('Gross of credit notes, positive'),
            receivedCents: cents(
              'Money received (month: by payment date; period: allocated to the period invoices)',
            ),
          })
          .loose(),
      )
      .describe('Months oldest first with empty months at 0, or billing periods oldest first'),
  })
  .loose();

const ageResponse = z
  .object({
    currency: z.string().describe('Company currency every amount is in'),
    buckets: z
      .array(
        z
          .object({
            bucket: z
              .enum(AGE_BUCKETS)
              .describe('notDue, then 1 to 30, 31 to 60, 61 to 90 and over 90 days past due'),
            cents: cents('Outstanding amount'),
            count: z.number().int().describe('Open invoices'),
          })
          .loose(),
      )
      .describe('Every bucket in order'),
    totalCents: cents('Outstanding amount of every bucket'),
    totalCount: z.number().int().describe('Open invoices of every bucket'),
    customers: z
      .array(
        z
          .object({
            driverId: z.string().nullable().describe('The driver, null for a fleet'),
            fleetId: z.string().nullable().describe('The fleet, null for a driver'),
            name: z.string().nullable().describe('Recipient name of the invoices'),
            cents: cents('What the customer still owes on all open invoices'),
            count: z.number().int().describe('Open invoices'),
          })
          .loose(),
      )
      .describe('The five customers who owe the most, highest first'),
  })
  .loose();

const paymentToAssignItem = z
  .object({
    id: z.string().describe('Received payment ID'),
    currency: z.string().describe('ISO 4217 currency'),
    amountCents: cents('Amount that arrived'),
    remainderCents: cents('Unallocated money still to assign'),
    receivedAt: z.coerce.date().describe('When the money arrived'),
    method: z.enum(RECEIVED_PAYMENT_METHODS).describe('How the money arrived'),
    reference: z.string().nullable().describe('Reference of the payment'),
    payerDriverId: z.string().nullable().describe('Driver who paid'),
    payerFleetId: z.string().nullable().describe('Fleet that paid'),
    payerName: z.string().nullable().describe('Fleet name, else driver name'),
  })
  .loose();

const paymentsToAssignResponse = z
  .object({
    currency: z.string().describe('Company currency'),
    data: z.array(paymentToAssignItem),
    total: z.number().int().describe('Payments with money to assign'),
    totalUnassignedCents: cents('Unallocated money of every such payment'),
    otherCurrencyCount: z
      .number()
      .int()
      .describe('Payments with money to assign in another currency, not listed here'),
  })
  .loose();

/** A refund row, also of the refunds of one invoice (`received-payments.ts`). */
export const refundItem = z
  .object({
    id: z.string().describe('provider:<payment record>:<refund id> or recorded:<recorded refund>'),
    source: z.enum(REFUND_SOURCES).describe('Provider refund or refund recorded on the ledger'),
    refundedAt: z.coerce
      .date()
      .describe('When the refund settled (else was requested) or was made'),
    amountCents: cents('Refunded amount'),
    currency: z.string().describe('ISO 4217 currency of the refund'),
    state: z.enum(['pending', 'succeeded', 'failed']).describe('Refund state'),
    provider: z.string().nullable().describe('Payment provider of a provider refund'),
    method: z.string().nullable().describe('Method of the received payment of a recorded refund'),
    reference: z.string().nullable().describe('Provider refund id or the recorded reference'),
    paymentRecordId: z.number().int().nullable().describe('Payment record of a provider refund'),
    sessionId: z.string().nullable().describe('Session the payment record pays'),
    reservationId: z.string().nullable().describe('Reservation of a fee payment record'),
    receivedPaymentId: z.string().nullable().describe('Received payment of a recorded refund'),
    invoiceId: z.string().nullable().describe('Invoice of the fee or session, when there is one'),
    driverId: z.string().nullable().describe('Driver of the payment'),
  })
  .loose();

const financePaymentItem = z
  .object({
    id: z
      .string()
      .describe('ledger:<received payment>, provider:<payment record> or refund:<refund row id>'),
    source: z.enum(FINANCE_PAYMENT_SOURCES).describe('Where the row comes from'),
    occurredAt: z.coerce
      .date()
      .describe('When the money arrived (ledger), the payment started (provider) or was refunded'),
    amountCents: cents('Amount, positive; a refund row is money paid back'),
    currency: z.string().describe('ISO 4217 currency of the row'),
    status: z.string().describe('Status of the row in the vocabulary of its source'),
    method: z.string().describe('Ledger payment method; provider or prepaid for payment records'),
    reference: z.string().nullable().describe('Payment, provider payment or refund reference'),
    payerName: z.string().nullable().describe('Fleet name, else driver name'),
    payerDriverId: z.string().nullable().describe('Driver who paid'),
    payerFleetId: z.string().nullable().describe('Fleet that paid (ledger rows)'),
    allocatedCents: z
      .number()
      .int()
      .nullable()
      .describe('Ledger rows: active allocations, in cents'),
    remainderCents: z
      .number()
      .int()
      .nullable()
      .describe('Ledger rows: money still to assign, in cents (0 when reversed)'),
    owedCents: z
      .number()
      .int()
      .nullable()
      .describe(
        'Payments of a session only: what the driver still owes after a failed or partly captured payment, in cents, 0 once its invoice is paid',
      ),
    waitingCents: z
      .number()
      .int()
      .nullable()
      .describe(
        'Payments of a session only: the part of the cost the payment provider has not answered for, in cents. It may be paid already, so it is not in owedCents',
      ),
    attentionReason: z
      .enum(PAYMENT_ATTENTION_REASONS)
      .nullable()
      .describe(
        `Payment records only: why an operator has to act. ${PAYMENT_ATTENTION_DESCRIPTION}`,
      ),
    provider: z.string().nullable().describe('Payment provider of a payment record or refund'),
    paymentSource: z.string().nullable().describe('How a payment record was paid'),
    receivedPaymentId: z.string().nullable().describe('Received payment of the row'),
    paymentRecordId: z.number().int().nullable().describe('Payment record of the row'),
    sessionId: z.string().nullable().describe('Session the payment record pays'),
    reservationId: z.string().nullable().describe('Reservation of a fee payment record'),
    invoiceId: z.string().nullable().describe('Invoice of the payment record, when known'),
  })
  .loose();

const notFound = errorWith('The user is restricted to some sites', [ERROR_CODES.NOT_FOUND]);
const badRange = errorWith('Invalid range', [ERROR_CODES.VALIDATION_ERROR]);

async function allSites(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  return requireAllSiteAccess(request, reply, NOT_FOUND);
}

async function sendBadRange(reply: FastifyReply, message: string): Promise<void> {
  await reply.status(400).send({ error: message, code: 'VALIDATION_ERROR' });
}

/** The default period of the session revenue: the last 30 days, as the Dashboard shows. */
const SESSION_REVENUE_DEFAULT_DAYS = 30;

/** Turns calendar days into instants in the system timezone; an inverted range is null. */
function instantRange(
  from: string | undefined,
  to: string | undefined,
  timeZone: string,
): FinanceRange | null {
  if (from != null && to != null && from > to) return null;
  return {
    since: from == null ? undefined : calendarDayBounds(from, timeZone).since,
    until: to == null ? undefined : calendarDayBounds(to, timeZone).until,
  };
}

const datesValid = (...dates: Array<string | undefined>): boolean =>
  dates.every((d) => d == null || parseCalendarDate(d) != null);

export function financeRoutes(app: FastifyInstance): void {
  app.get(
    '/finance/summary',
    {
      onRequest: [authorize('invoices:read')],
      config: DASHBOARD_RATE_LIMIT,
      schema: {
        tags: ['Finance'],
        summary: 'Finance summary',
        operationId: 'getFinanceSummary',
        description:
          'Invoiced, credited and received money in the range (issue and payment dates), and the position now over every period: outstanding, overdue and unpaid invoices. Company currency only. refunds needs payments:read, else null. A user restricted to some sites gets 404 NOT_FOUND.',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(rangeQuery),
        response: { 200: itemResponse(summaryResponse), 400: badRange, 404: notFound },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { from, to } = request.query as z.infer<typeof rangeQuery>;
      if (!datesValid(from, to)) return sendBadRange(reply, 'Not a calendar date');
      const range = instantRange(from, to, await getSystemTimezone());
      if (range == null) return sendBadRange(reply, 'from is after to');
      const summary = await financeSummary({
        range,
        now: new Date(),
        currency: await getCompanyCurrency(),
        includeRefunds: await requestHasPermission(request, 'payments:read'),
      });
      return { ...summary, from: from ?? null, to: to ?? null };
    },
  );

  app.get(
    '/finance/session-revenue',
    {
      onRequest: [authorize('payments:read')],
      config: DASHBOARD_RATE_LIMIT,
      schema: {
        tags: ['Finance'],
        summary: 'Session revenue of a period',
        operationId: 'getFinanceSessionRevenue',
        description: `Session revenue of the period (ended sessions and reservation fees, minus refunds, by session start, the invoice payment date of a paid account session, or fee charge, in the system timezone): revenue with and without tax, tax, revenue per session, transactions, the electricity cost of the same billed sessions (dated with their revenue) and the profit, all totals of the period. Defaults to the last ${String(SESSION_REVENUE_DEFAULT_DAYS)} days up to today. Company currency only, every site. A user restricted to some sites gets 404 NOT_FOUND.`,
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(rangeQuery),
        response: { 200: itemResponse(sessionRevenueResponse), 400: badRange, 404: notFound },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const query = request.query as z.infer<typeof rangeQuery>;
      if (!datesValid(query.from, query.to)) return sendBadRange(reply, 'Not a calendar date');
      const timeZone = await getSystemTimezone();
      const toDate = query.to ?? calendarDateIn(new Date(), timeZone);
      const fromDate = query.from ?? addCalendarDays(toDate, 1 - SESSION_REVENUE_DEFAULT_DAYS);
      const range = instantRange(fromDate, toDate, timeZone);
      if (range?.since == null || range.until == null) {
        return sendBadRange(reply, 'from is after to');
      }
      const figures = await financeSessionRevenue({
        since: range.since,
        until: range.until,
        currency: await getCompanyCurrency(),
      });
      return { ...figures, from: fromDate, to: toDate };
    },
  );

  app.get(
    '/finance/revenue',
    {
      onRequest: [authorize('invoices:read')],
      config: DASHBOARD_RATE_LIMIT,
      schema: {
        tags: ['Finance'],
        summary: 'Finance revenue by month or billing period',
        operationId: 'getFinanceRevenue',
        description: `Net, tax and gross of invoices minus credit notes, credited and received money per month (issue month in the system timezone; every month of the range, empty ones at 0) or per billing period of fleet and member invoices that overlaps the range. Defaults to the 12 months up to this month. At most ${String(MAX_REVENUE_MONTHS)} months. Company currency only. A user restricted to some sites gets 404 NOT_FOUND.`,
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(revenueQuery),
        response: { 200: itemResponse(revenueResponse), 400: badRange, 404: notFound },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const query = request.query as z.infer<typeof revenueQuery>;
      if (!datesValid(query.from, query.to)) return sendBadRange(reply, 'Not a calendar date');
      const timeZone = await getSystemTimezone();
      const toDate = query.to ?? calendarDateIn(new Date(), timeZone);
      const fromDate = query.from ?? monthStartBefore(toDate, 11);
      const range = instantRange(fromDate, toDate, timeZone);
      if (range?.since == null || range.until == null) {
        return sendBadRange(reply, 'from is after to');
      }
      if (monthsSpanned(fromDate, toDate) > MAX_REVENUE_MONTHS) {
        return sendBadRange(
          reply,
          `The range spans more than ${String(MAX_REVENUE_MONTHS)} months`,
        );
      }
      const currency = await getCompanyCurrency();
      const rows = await financeRevenue({
        groupBy: query.groupBy,
        fromDate,
        toDate,
        since: range.since,
        until: range.until,
        timeZone,
        currency,
      });
      return { currency, groupBy: query.groupBy, from: fromDate, to: toDate, rows };
    },
  );

  app.get(
    '/finance/outstanding-by-age',
    {
      onRequest: [authorize('invoices:read')],
      config: DASHBOARD_RATE_LIMIT,
      schema: {
        tags: ['Finance'],
        summary: 'Outstanding invoices by age',
        operationId: 'getFinanceOutstandingByAge',
        description:
          'What open invoices of every period still owe now, by days past the due date: not yet due, 1 to 30, 31 to 60, 61 to 90 and over 90. An invoice is past due from the instant after its due date. Company currency only. A user restricted to some sites gets 404 NOT_FOUND.',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(ageResponse), 404: notFound },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      return outstandingByAge({ now: new Date(), currency: await getCompanyCurrency() });
    },
  );

  app.get(
    '/finance/payments-to-assign',
    {
      onRequest: [authorize('payments:read')],
      config: DASHBOARD_RATE_LIMIT,
      schema: {
        tags: ['Finance'],
        summary: 'Received payments with money to assign',
        operationId: 'listFinancePaymentsToAssign',
        description:
          'Received payments that are not reversed and hold unallocated money (amount less the recorded refunds and the active allocations), newest first, with the total unassigned amount. Company currency only. A user restricted to some sites gets 404 NOT_FOUND.',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(pageQuery),
        response: { 200: itemResponse(paymentsToAssignResponse), 404: notFound },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const { page, limit } = request.query as z.infer<typeof pageQuery>;
      return paymentsToAssign({ currency: await getCompanyCurrency(), page, limit });
    },
  );

  app.get(
    '/finance/refunds',
    {
      onRequest: [authorize('payments:read')],
      config: DASHBOARD_RATE_LIMIT,
      schema: {
        tags: ['Finance'],
        summary: 'Refund history',
        operationId: 'listFinanceRefunds',
        description:
          'Every refund, newest first: provider refunds of card payments (one row per refund, any state) and refunds of unallocated money recorded on received payments (one row per refund, reversed payments left out). Each row keeps its own currency and links its payment record, session, reservation, received payment or invoice. A user restricted to some sites gets 404 NOT_FOUND.',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(refundsQuery),
        response: { 200: paginatedResponse(refundItem), 400: badRange, 404: notFound },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const query = request.query as z.infer<typeof refundsQuery>;
      if (!datesValid(query.from, query.to)) return sendBadRange(reply, 'Not a calendar date');
      const range = instantRange(query.from, query.to, await getSystemTimezone());
      if (range == null) return sendBadRange(reply, 'from is after to');
      return listRefunds({ range, source: query.source, page: query.page, limit: query.limit });
    },
  );

  app.get(
    '/finance/payments',
    {
      onRequest: [authorize('payments:read')],
      schema: {
        tags: ['Finance'],
        summary: 'Every payment in one list',
        operationId: 'listFinancePayments',
        description:
          'The Payments page list, newest first: received payments of the ledger, payment records of sessions, reservation fees and guest checkout (conformance stations left out), and refunds (the refund history rows). Each row keeps its own currency; no totals. A failed payment of a session shows the cost still owed, not the amount once held. Recording and allocating apply to ledger rows only. A user restricted to some sites gets 404 NOT_FOUND.',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(paymentsQuery),
        response: { 200: paginatedResponse(financePaymentItem), 400: badRange, 404: notFound },
      },
    },
    async (request, reply) => {
      if (!(await allSites(request, reply))) return;
      const query = request.query as z.infer<typeof paymentsQuery>;
      const from = query.from == null ? undefined : new Date(query.from);
      const to = query.to == null ? undefined : new Date(query.to);
      if (from != null && to != null && from > to) return sendBadRange(reply, 'from is after to');
      const term = query.search?.trim() ?? '';
      return listFinancePayments({
        source: query.source,
        method: query.method,
        status: query.status,
        currency: query.currency,
        from,
        to,
        searchPattern: term === '' ? undefined : `%${escapeLikePattern(term)}%`,
        unassigned: query.unassigned === 'true',
        needsAttention: query.needsAttention === 'true',
        hideInvoiceAssignments: query.hideInvoiceAssignments === 'true',
        page: query.page,
        limit: query.limit,
        orderBy: financePaymentListSort.orderBy(query),
      });
    },
  );
}
