// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The system templates the release migration inserts hold the code defaults:
// revision 1 the version 1 document issued invoices already name, revision 2
// the version 2 defaults. A later change of a default label or field needs a
// new system revision, generated from the same code defaults.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INVOICE_DOCUMENTS,
  parseInvoiceTemplateDocument,
} from '@evtivity/lib/invoice-template-document';
import { readStoredDocument } from '../invoice-template.service.js';

const migration = readFileSync(
  new URL('../../../database/src/migrations/0492_release_0_1_53.sql', import.meta.url),
  'utf8',
);

function seededBlock(): string {
  return migration.slice(
    migration.indexOf('-- invoice-template-sql:begin'),
    migration.indexOf('-- invoice-template-sql:end'),
  );
}

/** Each seeded revision id with its document, in the order the block inserts them. */
function seededRevisions(): Array<{ id: string; document: Record<string, unknown> }> {
  return [
    ...seededBlock().matchAll(/'(ivr_\d{12})', 'ivt_\d{12}', \d+, '((?:[^']|'')*)'::jsonb/g),
  ].map((m) => ({
    id: m[1] ?? '',
    document: JSON.parse((m[2] ?? '').replaceAll("''", "'")) as Record<string, unknown>,
  }));
}

describe('system invoice templates in the release migration', () => {
  it('revision 1 of Standard and Modern is the version 1 document that reads as the defaults', () => {
    const revisions = seededRevisions();
    expect(revisions.map((r) => r.id).slice(0, 2)).toEqual([
      'ivr_000000000001',
      'ivr_000000000002',
    ]);
    const [standard, modern] = revisions;
    expect(standard?.document['version']).toBe(1);
    expect(modern?.document['version']).toBe(1);
    // Labels added after the first ship are left out of revision 1 and read from the defaults.
    expect(readStoredDocument(standard?.document)).toEqual(DEFAULT_INVOICE_DOCUMENTS.classic);
    expect(readStoredDocument(modern?.document)).toEqual(DEFAULT_INVOICE_DOCUMENTS.modern);
  });

  it('revision 2 of Standard and Modern holds DEFAULT_INVOICE_DOCUMENTS', () => {
    const revisions = seededRevisions();
    expect(revisions.map((r) => r.id).slice(2)).toEqual(['ivr_000000000003', 'ivr_000000000004']);
    expect(revisions.slice(2).map((r) => r.document)).toEqual([
      DEFAULT_INVOICE_DOCUMENTS.classic,
      DEFAULT_INVOICE_DOCUMENTS.modern,
    ]);
  });

  it('moves a system template to revision 2 only while it is still on revision 1', () => {
    const block = seededBlock();
    for (const [template, first, second] of [
      ['ivt_000000000001', 'ivr_000000000001', 'ivr_000000000003'],
      ['ivt_000000000002', 'ivr_000000000002', 'ivr_000000000004'],
    ] as const) {
      expect(block).toContain(
        `UPDATE "invoice_templates" SET "current_revision_id" = '${second}'\nWHERE "id" = '${template}' AND "current_revision_id" = '${first}'`,
      );
    }
  });

  it('every version 2 seeded document passes the document schema', () => {
    for (const { document } of seededRevisions().slice(2)) {
      expect(parseInvoiceTemplateDocument(document).ok).toBe(true);
    }
  });
});
