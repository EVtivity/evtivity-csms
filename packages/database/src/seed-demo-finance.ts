// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import argon2 from 'argon2';
import { FINANCE_DEFAULTS, FINANCE_ROLE_NAME } from '@evtivity/lib';
import { writeAudit } from './lib/audit.js';
import { createId } from './lib/id.js';
import { invoiceAuditLog, receivedPaymentAuditLog, userAuditLog } from './schema/audit.js';
import {
  DAY_MS,
  FLEET_BILLING_DEMO,
  insertDemoAccountSession,
  insertDemoInvoice,
  insertDemoLineItems,
  issueDemoInvoice,
  loadDemoStationPlace,
  monthBounds,
} from './seed-fleet-billing.js';
import type { DemoLineSession } from './seed-fleet-billing.js';

// Demo data of the finance pages (GitHub discussion 80): a Finance Manager user and a
// fleet whose invoices show every payment state. One bank transfer paid two invoices,
// one invoice is partly paid and past due, one is unpaid and further past due, and one
// overpayment paid an invoice and left credit on the payment (Payments to Assign).
//
// The payment ledger's writer (`@evtivity/services` invoice-payment.service.ts) cannot
// be imported here, so this file is a named exception of that single writer
// (single-writers.md, guard invoice-payment-single-writer.test.ts). It applies the
// writer's rules: each payment in one transaction that locks its invoices by id, then
// checks each invoice is an issued invoice in the payment's currency with enough left to
// pay; the invoice's paid sum moves by each allocation, and it becomes paid, with the
// payment date, exactly when the sum reaches its total. The commit-time ledger triggers
// refuse any sum the writer would refuse, and integration 116 checks that the seeded
// ledger equals what the writer records for the same payments.
//
// Fixed ids and request ids, ON CONFLICT DO NOTHING on every insert: a rerun adds
// nothing and moves no amount. A payment whose invoices an operator changed meanwhile
// (paid, credited) is left out rather than forced.

/** Sign-in password of the demo Finance Manager, like the other demo users. */
export const DEMO_FINANCE_USER_PASSWORD = 'finance123';

/** Credit the overpayment leaves on its payment. */
export const FINANCE_DEMO_CREDIT_CENTS = 5000;

const PAYMENT_TERMS_DAYS = 14;
const TAX_RATE = 0.08;
/** The demo price of a kWh, for the session energy. */
const CENTS_PER_KWH = 35;

/** The fixed ids of the finance demo (screenshots and tests look them up). */
export const FINANCE_DEMO = {
  userEmail: 'finance@evtivity.local',
  fleetId: 'flt_demofinc0001',
  invoices: {
    /** Paid with transferSecond by one bank transfer. */
    transferFirst: 'inv_demofinc0001',
    /** Unpaid, 31 to 60 days past due. */
    overdue: 'inv_demofinc0002',
    /** Paid with transferFirst by one bank transfer. */
    transferSecond: 'inv_demofinc0003',
    /** Partly paid, 1 to 30 days past due. */
    partial: 'inv_demofinc0004',
    /** Paid by an overpayment that leaves credit. */
    overpaid: 'inv_demofinc0005',
  },
  payments: {
    transfer: { id: 'rpy_demofinc0001', requestId: '5d0f3c1e-8a42-4b6e-9f10-000000000801' },
    partial: { id: 'rpy_demofinc0002', requestId: '5d0f3c1e-8a42-4b6e-9f10-000000000802' },
    overpayment: { id: 'rpy_demofinc0003', requestId: '5d0f3c1e-8a42-4b6e-9f10-000000000803' },
  },
} as const;

const FLEET_NAME = 'Fabrikam Logistics';

const BILL_TO = {
  name: 'Fabrikam Logistics LLC',
  street: '75 Commerce Drive',
  city: 'Schenectady',
  state: 'NY',
  zip: '12305',
  country: 'United States',
  taxId: 'US-27-7654321',
};

const MEMBERS = [
  {
    id: 'drv_demofinc0001',
    firstName: 'Priya',
    lastName: 'Raman',
    email: 'priya.raman@fabrikam.example',
  },
  {
    id: 'drv_demofinc0002',
    firstName: 'Marcus',
    lastName: 'Webb',
    email: 'marcus.webb@fabrikam.example',
  },
] as const;

interface FinanceDemoInvoice {
  id: string;
  /** The billing month, months before the run's month: one fleet invoice per period. */
  periodMonthsAgo: number;
  /** Days before the seed run the invoice was issued; due PAYMENT_TERMS_DAYS later. */
  issuedDaysAgo: number;
  /** The gross cost of each billed session. */
  sessionCents: number[];
}

/** In issue order, so the invoice numbers follow the issue dates. */
const INVOICES: FinanceDemoInvoice[] = [
  {
    id: FINANCE_DEMO.invoices.transferFirst,
    periodMonthsAgo: 5,
    issuedDaysAgo: 80,
    sessionCents: [2140, 3385, 1960],
  },
  {
    id: FINANCE_DEMO.invoices.overdue,
    periodMonthsAgo: 4,
    issuedDaysAgo: 60,
    sessionCents: [2875, 1720, 3310],
  },
  {
    id: FINANCE_DEMO.invoices.transferSecond,
    periodMonthsAgo: 3,
    issuedDaysAgo: 50,
    sessionCents: [1845, 2960, 2415],
  },
  {
    id: FINANCE_DEMO.invoices.partial,
    periodMonthsAgo: 2,
    issuedDaysAgo: 30,
    sessionCents: [3120, 2280, 2735],
  },
  {
    id: FINANCE_DEMO.invoices.overpaid,
    periodMonthsAgo: 1,
    issuedDaysAgo: 6,
    sessionCents: [1990, 2650, 3045],
  },
];

function daysAgo(now: Date, days: number, hour: number): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days, hour));
}

function sessionNumber(invoiceIndex: number, sessionIndex: number): string {
  return String(invoiceIndex * 10 + sessionIndex + 1).padStart(4, '0');
}

export type FinanceUserOutcome = 'created' | 'present' | 'no_role';

/**
 * The demo Finance Manager: all sites, the role's default permissions, an audit row.
 * Only while the email is free: a rerun keeps the user, its password and permissions.
 */
export async function seedDemoFinanceUser(sql: postgres.Sql): Promise<FinanceUserOutcome> {
  const [role] = await sql<{ id: string }[]>`
    SELECT id FROM roles WHERE name = ${FINANCE_ROLE_NAME}
  `;
  if (role == null) return 'no_role';
  const [present] = await sql`SELECT 1 FROM users WHERE email = ${FINANCE_DEMO.userEmail}`;
  if (present != null) return 'present';
  const passwordHash = await argon2.hash(DEMO_FINANCE_USER_PASSWORD);
  const created = await sql.begin(async (tx) => {
    const rows = await tx<{ id: string }[]>`
      INSERT INTO users (id, email, password_hash, first_name, last_name, role_id,
        has_all_site_access, access_scope)
      VALUES (${createId('user')}, ${FINANCE_DEMO.userEmail}, ${passwordHash}, 'Dana', 'Okafor',
        ${role.id}, true, 'sites')
      ON CONFLICT (email) DO NOTHING
      RETURNING id
    `;
    const user = rows[0];
    if (user == null) return null;
    for (const permission of FINANCE_DEFAULTS) {
      await tx`
        INSERT INTO user_permissions (user_id, permission)
        VALUES (${user.id}, ${permission})
        ON CONFLICT DO NOTHING
      `;
    }
    return user;
  });
  if (created == null) return 'present';
  await writeAudit(
    { table: userAuditLog, idColumn: 'user_id' },
    {
      entityId: created.id,
      entityIdSnapshot: created.id,
      action: 'created',
      actor: 'system',
      before: null,
      after: {
        email: FINANCE_DEMO.userEmail,
        role: FINANCE_ROLE_NAME,
        hasAllSiteAccess: true,
        permissions: [...FINANCE_DEFAULTS],
      },
      notes: 'Demo data: finance user',
    },
  );
  return 'created';
}

export interface FinanceDemoInput {
  now: Date;
  currency: string;
  stationId: string;
  evseId: string | null;
}

/**
 * The demo fleet, its members, billed sessions and five issued invoices. Returns the
 * number of sessions inserted.
 */
export async function seedFinanceDemoInvoices(
  sql: postgres.Sql,
  input: FinanceDemoInput,
): Promise<number> {
  const { now, currency } = input;
  await sql`
    INSERT INTO fleets (id, name, description, account_billing_enabled, billing_contact_emails,
      billing_legal_name, billing_street, billing_city, billing_state, billing_zip,
      billing_country, billing_tax_id, invoice_language, payment_terms_days, auto_invoice)
    VALUES (${FINANCE_DEMO.fleetId}, ${FLEET_NAME}, ${'Box trucks charged on account, paid by bank transfer'},
      true, ${['payables@fabrikam.example']}, ${BILL_TO.name}, ${BILL_TO.street}, ${BILL_TO.city},
      ${BILL_TO.state}, ${BILL_TO.zip}, ${BILL_TO.country}, ${BILL_TO.taxId}, 'en',
      ${PAYMENT_TERMS_DAYS}, false)
    ON CONFLICT (id) DO NOTHING
  `;
  for (const [i, member] of MEMBERS.entries()) {
    await sql`
      INSERT INTO drivers (id, first_name, last_name, email, registration_source, is_active,
        email_verified, created_at)
      VALUES (${member.id}, ${member.firstName}, ${member.lastName}, ${member.email}, 'admin',
        true, true, ${daysAgo(now, 150 - i, 9)})
      ON CONFLICT (id) DO NOTHING
    `;
    await sql`
      INSERT INTO fleet_drivers (fleet_id, driver_id, created_at)
      VALUES (${FINANCE_DEMO.fleetId}, ${member.id}, ${daysAgo(now, 140 - i, 9)})
      ON CONFLICT (fleet_id, driver_id) DO NOTHING
    `;
  }

  const place = await loadDemoStationPlace(sql, input.stationId);
  let inserted = 0;
  for (const [invoiceIndex, invoice] of INVOICES.entries()) {
    const period = monthBounds(now, invoice.periodMonthsAgo);
    // Never before the day after its billing period ends, never after the run.
    const afterPeriod = Date.parse(`${period.end}T09:00:00Z`) + DAY_MS;
    const issuedAt = new Date(
      Math.min(
        Math.max(daysAgo(now, invoice.issuedDaysAgo, 9).getTime(), afterPeriod),
        now.getTime(),
      ),
    );
    const sessions = invoice.sessionCents.map((costCents, sessionIndex) => {
      const member = MEMBERS[sessionIndex % MEMBERS.length] ?? MEMBERS[0];
      const startedAt = new Date(period.startsAt.getTime() + (4 + 8 * sessionIndex) * DAY_MS);
      startedAt.setUTCHours(10);
      const number = sessionNumber(invoiceIndex, sessionIndex);
      return {
        id: `ses_demofinc${number}`,
        transactionId: `DEMOFIN-${number}`,
        startedAt,
        endedAt: new Date(startedAt.getTime() + 50 * 60_000),
        energyWh: Math.round((costCents * 1000) / CENTS_PER_KWH),
        costCents,
        member,
      };
    });
    const lines: DemoLineSession[] = sessions.map((session) => ({
      id: session.id,
      endedAt: session.endedAt,
      energyWh: session.energyWh,
      costCents: session.costCents,
      driverId: session.member.id,
      driverName: `${session.member.firstName} ${session.member.lastName}`,
    }));
    // The invoice first (as a draft): the sessions reference it.
    await insertDemoInvoice(sql, invoice.id, {
      kind: 'invoice',
      status: 'issued',
      issuedAt,
      period: { start: period.start, end: period.end },
      sessions: lines,
      taxRate: TAX_RATE,
      sign: 1,
      creditedInvoiceId: null,
      creditReason: null,
      fleetId: FINANCE_DEMO.fleetId,
      driverId: null,
      memberBilled: false,
      billTo: BILL_TO,
      language: 'en',
      currency,
      paymentTermsDays: PAYMENT_TERMS_DAYS,
    });
    for (const session of sessions) {
      inserted += await insertDemoAccountSession(sql, {
        id: session.id,
        transactionId: session.transactionId,
        startedAt: session.startedAt,
        endedAt: session.endedAt,
        energyWh: session.energyWh,
        costCents: session.costCents,
        invoiceId: invoice.id,
        stationId: input.stationId,
        evseId: input.evseId,
        driverId: session.member.id,
        fleetId: FINANCE_DEMO.fleetId,
        memberBilled: false,
        taxRate: TAX_RATE,
        currency,
        electricityCostCents: place.electricityCostOf(session.endedAt, session.energyWh),
      });
    }
    await insertDemoLineItems(sql, invoice.id, lines, 1, {
      stationName: place.stationName,
      taxRate: TAX_RATE,
    });
    await issueDemoInvoice(sql, invoice.id, 'issued');
  }
  return inserted;
}

/** One demo payment as the ledger writer would be asked to record it. */
export interface FinanceDemoPayment {
  id: string;
  requestId: string;
  amountCents: number;
  receivedAt: Date;
  reference: string;
  note: string;
  allocations: Array<{ invoiceId: string; amountCents: number }>;
}

/** The demo payments, from the invoice totals. */
export function financeDemoPayments(
  totals: ReadonlyMap<string, number>,
  now: Date,
): FinanceDemoPayment[] | null {
  const ids = FINANCE_DEMO.invoices;
  const first = totals.get(ids.transferFirst);
  const second = totals.get(ids.transferSecond);
  const partial = totals.get(ids.partial);
  const overpaid = totals.get(ids.overpaid);
  if (first == null || second == null || partial == null || overpaid == null) return null;
  const partialCents = Math.round(partial * 0.4);
  return [
    {
      ...FINANCE_DEMO.payments.transfer,
      amountCents: first + second,
      receivedAt: daysAgo(now, 38, 10),
      reference: 'FBK-REM-1001',
      note: 'One bank transfer for two invoices',
      allocations: [
        { invoiceId: ids.transferFirst, amountCents: first },
        { invoiceId: ids.transferSecond, amountCents: second },
      ],
    },
    {
      ...FINANCE_DEMO.payments.partial,
      amountCents: partialCents,
      receivedAt: daysAgo(now, 9, 10),
      reference: 'FBK-REM-1002',
      note: 'Part payment, the rest promised next month',
      allocations: [{ invoiceId: ids.partial, amountCents: partialCents }],
    },
    {
      ...FINANCE_DEMO.payments.overpayment,
      amountCents: overpaid + FINANCE_DEMO_CREDIT_CENTS,
      receivedAt: daysAgo(now, 2, 10),
      reference: 'FBK-REM-1003',
      note: 'Paid more than the invoice; the rest stays as credit',
      allocations: [{ invoiceId: ids.overpaid, amountCents: overpaid }],
    },
  ];
}

interface LockedInvoice {
  id: string;
  invoice_number: string;
  kind: string;
  status: string;
  currency: string;
  total_cents: number;
  amount_paid_cents: number;
  paid_at: Date | null;
}

type PaymentOutcome = 'created' | 'present' | 'skipped';

function invoiceAmounts(row: LockedInvoice): Record<string, unknown> {
  return {
    status: row.status,
    totalCents: row.total_cents,
    amountPaidCents: row.amount_paid_cents,
    paidAt: row.paid_at,
  };
}

/** Records one demo payment and its allocations, by the ledger writer's rules. */
async function recordDemoPayment(
  sql: postgres.Sql,
  payment: FinanceDemoPayment,
): Promise<PaymentOutcome> {
  const audit: Array<{
    table: 'payment' | 'invoice';
    entityId: string;
    action: string;
    before: unknown;
    after: unknown;
    notes: string | null;
  }> = [];
  const outcome = await sql.begin(async (tx): Promise<PaymentOutcome> => {
    const [earlier] = await tx`
      SELECT 1 FROM received_payments WHERE id = ${payment.id} OR request_id = ${payment.requestId}
    `;
    if (earlier != null) return 'present';
    // Lock the invoices by id, ascending, as the writer does.
    const invoiceIds = payment.allocations.map((a) => a.invoiceId).sort();
    const locked = await tx<LockedInvoice[]>`
      SELECT id, invoice_number, kind, status, currency, total_cents, amount_paid_cents, paid_at
      FROM invoices WHERE id = ANY(${invoiceIds}::text[])
      ORDER BY id FOR UPDATE
    `;
    const byId = new Map(locked.map((row) => [row.id, row]));
    const currency = locked[0]?.currency;
    for (const allocation of payment.allocations) {
      const invoice = byId.get(allocation.invoiceId);
      if (
        invoice == null ||
        invoice.kind !== 'invoice' ||
        invoice.status !== 'issued' ||
        invoice.currency !== currency ||
        allocation.amountCents <= 0 ||
        allocation.amountCents > invoice.total_cents - invoice.amount_paid_cents
      ) {
        return 'skipped';
      }
    }
    const allocatedTotal = payment.allocations.reduce((sum, a) => sum + a.amountCents, 0);
    if (currency == null || allocatedTotal > payment.amountCents) return 'skipped';

    const inserted = await tx<{ id: string }[]>`
      INSERT INTO received_payments (id, currency, amount_cents, received_at, method, reference,
        note, payer_fleet_id, request_id)
      VALUES (${payment.id}, ${currency}, ${payment.amountCents}, ${payment.receivedAt},
        'bank_transfer', ${payment.reference}, ${payment.note}, ${FINANCE_DEMO.fleetId},
        ${payment.requestId})
      ON CONFLICT DO NOTHING
      RETURNING id
    `;
    if (inserted.length === 0) return 'present';
    audit.push({
      table: 'payment',
      entityId: payment.id,
      action: 'payment_recorded',
      before: null,
      after: { amountCents: payment.amountCents, currency, method: 'bank_transfer' },
      notes: payment.reference,
    });
    let allocated = 0;
    for (const allocation of payment.allocations) {
      const invoice = byId.get(allocation.invoiceId) as LockedInvoice;
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO received_payment_allocations (payment_id, invoice_id, amount_cents)
        VALUES (${payment.id}, ${invoice.id}, ${allocation.amountCents})
        RETURNING id
      `;
      // The paid sum moves by the allocation; the invoice is paid, on the payment date,
      // exactly when the sum reaches its total.
      const [updated] = await tx<LockedInvoice[]>`
        UPDATE invoices SET
          amount_paid_cents = amount_paid_cents + ${allocation.amountCents},
          status = CASE WHEN amount_paid_cents + ${allocation.amountCents} = total_cents
            THEN 'paid'::invoice_status ELSE status END,
          paid_at = CASE WHEN amount_paid_cents + ${allocation.amountCents} = total_cents
            THEN ${payment.receivedAt}::timestamptz ELSE paid_at END,
          updated_at = now()
        WHERE id = ${invoice.id} AND amount_paid_cents = ${invoice.amount_paid_cents}
        RETURNING id, invoice_number, kind, status, currency, total_cents, amount_paid_cents, paid_at
      `;
      if (row == null || updated == null) {
        throw new Error(`Invoice ${invoice.id} changed while it was locked`);
      }
      const allocatedAfter = allocated + allocation.amountCents;
      const remainder = (sum: number): number => payment.amountCents - sum;
      audit.push(
        {
          table: 'payment',
          entityId: payment.id,
          action: 'payment_allocated',
          before: { allocatedCents: allocated, remainderCents: remainder(allocated) },
          after: {
            allocatedCents: allocatedAfter,
            remainderCents: remainder(allocatedAfter),
            allocationId: row.id,
          },
          notes: `${String(allocation.amountCents)} to invoice ${invoice.invoice_number}`,
        },
        {
          table: 'invoice',
          entityId: invoice.id,
          action: 'payment_allocated',
          before: invoiceAmounts(invoice),
          after: { ...invoiceAmounts(updated), paymentId: payment.id, allocationId: row.id },
          notes: `${String(allocation.amountCents)} from payment ${payment.id}`,
        },
      );
      allocated = allocatedAfter;
    }
    return 'created';
  });
  if (outcome !== 'created') return outcome;
  for (const entry of audit) {
    await writeAudit(
      entry.table === 'payment'
        ? { table: receivedPaymentAuditLog, idColumn: 'payment_id' }
        : { table: invoiceAuditLog, idColumn: 'invoice_id' },
      {
        entityId: entry.entityId,
        entityIdSnapshot: entry.entityId,
        action: entry.action,
        actor: 'system',
        actorLabel: 'demo-seed',
        before: entry.before,
        after: entry.after,
        notes: `Demo data: ${entry.notes ?? ''}`.trim(),
      },
    );
  }
  return 'created';
}

export interface FinanceLedgerCounts {
  created: number;
  present: number;
  skipped: number;
}

/** Records the demo payments on the demo invoices, each once. */
export async function seedFinanceDemoLedger(
  sql: postgres.Sql,
  now: Date,
): Promise<FinanceLedgerCounts> {
  const counts: FinanceLedgerCounts = { created: 0, present: 0, skipped: 0 };
  const rows = await sql<{ id: string; total_cents: number }[]>`
    SELECT id, total_cents FROM invoices
    WHERE id = ANY(${Object.values(FINANCE_DEMO.invoices)}::text[])
  `;
  const payments = financeDemoPayments(new Map(rows.map((r) => [r.id, r.total_cents])), now);
  if (payments == null) return { ...counts, skipped: 3 };
  for (const payment of payments) {
    counts[await recordDemoPayment(sql, payment)] += 1;
  }
  return counts;
}

export interface FinanceDemoCounts {
  financeUser: FinanceUserOutcome;
  sessions: number;
  payments: FinanceLedgerCounts;
}

/** The whole finance demo: the Finance Manager, the invoices and the ledger. */
export async function seedFinanceDemo(
  sql: postgres.Sql,
  input: FinanceDemoInput,
): Promise<FinanceDemoCounts> {
  const financeUser = await seedDemoFinanceUser(sql);
  const sessions = await seedFinanceDemoInvoices(sql, input);
  const payments = await seedFinanceDemoLedger(sql, input.now);
  return { financeUser, sessions, payments };
}

/**
 * The station of the fleet billing demo's sessions, where the finance demo bills its
 * sessions on a demo database seeded earlier. Null when that demo is missing.
 */
export async function financeDemoStation(
  sql: postgres.Sql,
): Promise<{ stationId: string; evseId: string | null } | null> {
  const [anchor] = await sql<{ station_id: string; evse_id: string | null }[]>`
    SELECT station_id, evse_id FROM charging_sessions
    WHERE left(id, 12) = 'ses_demoacct' AND billing_fleet_id = ${FLEET_BILLING_DEMO.fleetId}
    ORDER BY id LIMIT 1
  `;
  return anchor == null ? null : { stationId: anchor.station_id, evseId: anchor.evse_id };
}
