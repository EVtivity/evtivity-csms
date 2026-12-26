// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The payment ledger has one writer, packages/services/src/invoice-payment.service.ts:
// received_payments and its allocations, refunds and requests, invoices.amount_paid_cents and the
// invoice status move to paid. Any other writer could break the rule that an invoice's
// paid sum equals its allocations and that it is paid exactly when they reach its total.

const PACKAGES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const SKIP_DIRS = new Set(['__tests__', '__integration__', 'dist', 'generated', 'node_modules']);

const WRITER = 'services/src/invoice-payment.service.ts';

// Each exception with its reason. The demo seeds cannot import the services package:
// seed.ts inserts its one paid demo invoice with its provider payment and allocation in
// one transaction, as the issue transaction does; seed-demo-finance.ts records the finance
// demo payments by the writer's rules (integration 116 compares its ledger with the
// writer's). The commit-time ledger check holds both.
const ALLOWED: ReadonlyMap<string, string> = new Map([
  [WRITER, 'the ledger writer'],
  ['database/src/seed.ts', 'the paid demo invoice with its ledger rows'],
  ['database/src/seed-demo-finance.ts', 'the finance demo payments and allocations'],
]);

const DRIZZLE_TABLES =
  'receivedPayments|receivedPaymentAllocations|receivedPaymentRefunds|receivedPaymentRequests';
const SQL_TABLES =
  'received_payments|received_payment_allocations|received_payment_refunds|received_payment_requests';

const WRITE_VERB = String.raw`(?:INSERT\s+INTO|UPDATE(?:\s+ONLY)?|DELETE\s+FROM(?:\s+ONLY)?|MERGE\s+INTO|TRUNCATE(?:\s+TABLE)?(?:\s+ONLY)?)`;

const WRITE_PATTERNS: RegExp[] = [
  // Drizzle builders of the two ledger tables, also through a namespace import.
  new RegExp(`\\.(?:insert|update|delete)\\(\\s*(?:\\w+\\.)?(?:${DRIZZLE_TABLES})\\s*\\)`, 'g'),
  // Raw SQL by name, also schema-qualified or quoted.
  new RegExp(`\\b${WRITE_VERB}\\s+(?:"?\\w+"?\\.)?"?(?:${SQL_TABLES})"?(?![\\w])`, 'gi'),
  // Raw SQL with the drizzle table interpolated.
  new RegExp(`\\b${WRITE_VERB}\\s+\\$\\{\\s*(?:\\w+\\.)?(?:${DRIZZLE_TABLES})\\s*\\}`, 'gi'),
  new RegExp(`\\bTRUNCATE\\b[^;\`\n]*?\\b(?:${SQL_TABLES})\\b`, 'gi'),
  new RegExp(`\\bsql\\.identifier\\(\\s*['"\`](?:${SQL_TABLES})['"\`]\\s*\\)`, 'g'),
  // invoices.amount_paid_cents: a drizzle set or values with the key, raw SQL SET or INSERT.
  /\.(?:set|values)\([^;]*?\bamountPaidCents\s*:/g,
  /\bSET\b[^;`]*?\bamount_paid_cents"?\s*=/gi,
  /\bINSERT\s+INTO\s+"?invoices"?\s*\([^)]*\bamount_paid_cents\b/gi,
  // invoices.status to paid: a drizzle object key (not a type union) or raw SQL SET.
  /\bstatus\s*:\s*'paid'(?!\s*\|)/g,
  /\bSET\b(?:(?!\bWHERE\b)[^;`])*?\bstatus"?\s*=\s*'paid'/gi,
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...sourceFiles(join(dir, entry.name)));
    } else if (/\.(?:ts|tsx|mts)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function writesIn(text: string): number[] {
  const lines: number[] = [];
  for (const pattern of WRITE_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) != null) {
      lines.push(text.slice(0, match.index).split('\n').length);
    }
  }
  return lines;
}

function findWrites(): string[] {
  const violations: string[] = [];
  for (const pkg of readdirSync(PACKAGES_DIR, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    let files: string[];
    try {
      files = sourceFiles(join(PACKAGES_DIR, pkg.name, 'src'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw err;
    }
    for (const file of files) {
      const rel = relative(PACKAGES_DIR, file).split(sep).join('/');
      if (ALLOWED.has(rel)) continue;
      for (const line of writesIn(readFileSync(file, 'utf8'))) {
        violations.push(`${rel}:${String(line)}`);
      }
    }
  }
  return violations;
}

function matches(sample: string): boolean {
  return writesIn(sample).length > 0;
}

describe('payment ledger single writer', () => {
  it('writes the ledger, the paid sum and the paid status only in the ledger service', () => {
    expect(findWrites()).toEqual([]);
  });

  it('finds each kind of ledger write', () => {
    for (const sample of [
      'await tx.insert(receivedPayments).values({})',
      'await db.update(receivedPaymentAllocations).set({ releasedAt: now })',
      'await db.delete( receivedPayments )',
      'await tx.update(schema.receivedPayments).set({})',
      'INSERT INTO received_payment_allocations (payment_id) VALUES ($1)',
      'UPDATE "public"."received_payments" SET reversed_at = now()',
      'delete from received_payments where id = $1',
      'await sql`UPDATE ${receivedPayments} SET note = ${n}`',
      'TRUNCATE TABLE invoices, received_payment_allocations CASCADE',
      "const t = sql.identifier('received_payments')",
      'await db.update(invoices).set({ amountPaidCents: 0 })',
      'await db.update(invoices).set({\n  status,\n  amountPaidCents: next,\n})',
      'await tx.insert(invoices).values([{ number: n }, { amountPaidCents: 10 }])',
      'UPDATE invoices SET amount_paid_cents = 0 WHERE id = $1',
      'UPDATE invoices SET updated_at = now(), "amount_paid_cents" = $2',
      'INSERT INTO invoices (id, amount_paid_cents) VALUES ($1, 0)',
      "await db.update(invoices).set({ status: 'paid', paidAt })",
      "values({ invoiceNumber, status: 'paid' as const })",
      "UPDATE invoices SET status = 'paid' WHERE id = $1",
      'UPDATE invoices SET paid_at = now(), "status" = \'paid\'',
    ]) {
      expect(matches(sample), sample).toBe(true);
    }
  });

  it('lets reads, types and other tables through', () => {
    for (const sample of [
      'SELECT * FROM received_payments WHERE id = $1',
      'await db.select().from(receivedPaymentAllocations)',
      'JOIN received_payment_allocations a ON a.invoice_id = i.id',
      'UPDATE received_payment_audit_log SET notes = $1',
      'const amountPaidCents = row.amountPaidCents;',
      'select({ amountPaidCents: invoices.amountPaidCents })',
      "status: 'paid' | 'issued';",
      "AND inv.status = 'paid'",
      "UPDATE invoices SET sent_at = now() WHERE status = 'paid'",
      "statusAtIssue: 'paid'",
    ]) {
      expect(matches(sample), sample).toBe(false);
    }
  });

  it('keeps the writer and each listed exception present', () => {
    for (const rel of ALLOWED.keys()) {
      const text = readFileSync(join(PACKAGES_DIR, rel), 'utf8');
      expect(writesIn(text).length, rel).toBeGreaterThan(0);
    }
  });
});
