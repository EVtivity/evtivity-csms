// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Guard: an invoice line discount has one rule, applyInvoiceDiscount and
// negateDiscountedLines in lib invoice-discount.ts. Elsewhere a discount,
// list net or list tax amount is only copied from that result or a stored
// line, negated for a credit note, or empty; it is never computed.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');
const OWNERS = new Set([
  'packages/lib/src/invoice-discount.ts',
  'packages/lib/src/testing/invoice-discount-oracle.ts',
]);

const FIELD =
  /\b(discountCents|listNetCents|listTaxCents|discount_cents|list_net_cents|list_tax_cents)[ \t]*[:=](?!=)[ \t]*([^,;\n]+)/g;

/** A value that copies, negates or empties an amount, or is a type or schema. */
const ALLOWED_VALUE = [
  /^(null|0|number|integer|number \| null)\b/,
  /^[A-Za-z_.?]+\.(discountCents|listNetCents|listTaxCents)\s*(\?\?\s*null)?\s*$/,
  /^[A-Za-z_.?]+\.(discountCents|listNetCents|listTaxCents)\s*==\s*null\s*\?\s*null\s*:\s*negate\([A-Za-z_.?]+\)\s*$/,
  /^negate\([A-Za-z_.?]+\)\s*$/,
  /^z\b/,
  /^integer\(/,
];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('__')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

/** A raw SQL insert or update that writes the discount columns itself. */
const SQL_WRITE =
  /(INSERT\s+INTO\s+"?invoice_line_items"?\s*\([^)]*\b(discount_cents|list_net_cents|list_tax_cents)\b|\bSET\b[^;]*\b(discount_cents|list_net_cents|list_tax_cents)\s*=)/is;

/** Rounding or scaling money next to a discount: a second discount formula (review D-5). */
const ROUNDING = /Math\.(round|floor|ceil|trunc)\(|\*\s*Number\(|\/\s*100\b/;

export function discountGuardProblems(files: Array<{ path: string; text: string }>): string[] {
  const problems: string[] = [];
  for (const { path, text } of files) {
    if (OWNERS.has(path)) continue;
    const sql = SQL_WRITE.exec(text);
    if (sql != null) problems.push(`${path}: SQL writes ${sql[2] ?? sql[3] ?? 'discount columns'}`);
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      if (!/discount/i.test(line)) return;
      const window = lines.slice(i, i + 4).join('\n');
      if (ROUNDING.test(window))
        problems.push(`${path}:${String(i + 1)}: rounding near a discount`);
    });
    for (const match of text.matchAll(FIELD)) {
      const value = (match[2] ?? '').trim();
      if (!ALLOWED_VALUE.some((re) => re.test(value))) {
        problems.push(`${path}: ${match[1] ?? ''} = ${value}`);
      }
    }
  }
  return problems;
}

describe('invoice discount single rule', () => {
  it('computes discount amounts only in invoice-discount.ts', () => {
    const files = readdirSync(join(ROOT, 'packages'))
      .map((pkg) => join(ROOT, 'packages', pkg, 'src'))
      .filter((dir) => {
        try {
          return statSync(dir).isDirectory();
        } catch {
          // fail-open: a package without a src folder has nothing to scan
          return false;
        }
      })
      .flatMap((dir) => sourceFiles(dir))
      .map((path) => ({ path: relative(ROOT, path), text: readFileSync(path, 'utf8') }));
    expect(files.length).toBeGreaterThan(100);
    expect(discountGuardProblems(files)).toEqual([]);
  });

  it('fails on a discount computed outside the rule', () => {
    expect(
      discountGuardProblems([
        {
          path: 'packages/services/src/x.ts',
          text: 'const a = { discountCents: Math.round(net * 0.1), listNetCents: line.netCents };',
        },
        { path: 'packages/services/src/y.ts', text: 'row.discount_cents = list - net;' },
      ]),
    ).toEqual([
      'packages/services/src/x.ts:1: rounding near a discount',
      'packages/services/src/x.ts: discountCents = Math.round(net * 0.1)',
      'packages/services/src/x.ts: listNetCents = line.netCents }',
      'packages/services/src/y.ts: discount_cents = list - net',
    ]);
  });

  it('fails on a discount returned by a second formula and on raw SQL writing the columns', () => {
    expect(
      discountGuardProblems([
        {
          path: 'packages/csms/src/lib/x.ts',
          text: 'export function percentDiscount(net: number, p: string): number {\n  return Math.round((net * Number(p)) / 100);\n}',
        },
        {
          path: 'packages/services/src/z.ts',
          text: 'await sql`INSERT INTO invoice_line_items (invoice_id, total_cents, discount_cents) VALUES (1, 2, 3)`;',
        },
      ]),
    ).toEqual([
      'packages/csms/src/lib/x.ts:1: rounding near a discount',
      'packages/services/src/z.ts: SQL writes discount_cents',
    ]);
  });
});
