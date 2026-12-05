// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Guard: every evtivity_* function of the release migration resolves its
// tables past a temporary table of the same name (security review PL-L1): it
// sets search_path with pg_temp last and names each table with its schema.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const FILE = resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '../migrations/0492_release_0_1_53.sql',
);

interface ReleaseFunction {
  name: string;
  header: string;
  body: string;
}

function evtivityFunctions(text: string): ReleaseFunction[] {
  const out: ReleaseFunction[] = [];
  const pattern =
    /CREATE OR REPLACE FUNCTION public\.(evtivity_\w+)\([^)]*\)([\s\S]*?)AS \$\$([\s\S]*?)\$\$;/g;
  for (const match of text.matchAll(pattern)) {
    out.push({ name: match[1] ?? '', header: match[2] ?? '', body: match[3] ?? '' });
  }
  return out;
}

/** Relations a body reads that carry no schema (IS DISTINCT FROM is no read). */
function unqualifiedRelations(body: string): string[] {
  const found: string[] = [];
  for (const match of body.matchAll(/(?<!DISTINCT\s+)\b(?:FROM|JOIN)\s+("?[A-Za-z_][\w.]*"?)/g)) {
    const relation = match[1] ?? '';
    if (!/^"?(public|pg_catalog)\./.test(relation)) found.push(relation);
  }
  return found;
}

describe('release migration evtivity functions', () => {
  const functions = evtivityFunctions(readFileSync(FILE, 'utf8'));

  it('finds the evidence functions', () => {
    expect(functions.length).toBeGreaterThanOrEqual(15);
    expect(functions.map((f) => f.name)).toContain('evtivity_invoice_is_final');
  });

  it('sets search_path with pg_temp last on every one', () => {
    const missing = functions
      .filter((f) => !f.header.includes('SET search_path = pg_catalog, public, pg_temp'))
      .map((f) => f.name);
    expect(missing).toEqual([]);
  });

  it('names every table it reads with its schema', () => {
    const offenders = functions.flatMap((f) =>
      unqualifiedRelations(f.body).map((relation) => `${f.name}: ${relation}`),
    );
    expect(offenders).toEqual([]);
  });

  it('flags a header without search_path and an unqualified table', () => {
    const [fn] = evtivityFunctions(
      'CREATE OR REPLACE FUNCTION public.evtivity_x() RETURNS boolean\nLANGUAGE sql AS $$ SELECT 1 FROM invoices i $$;',
    );
    expect(fn?.header).not.toContain('search_path');
    expect(unqualifiedRelations(fn?.body ?? '')).toEqual(['invoices']);
  });
});
