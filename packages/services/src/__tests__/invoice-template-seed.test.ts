// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The system templates the release migration inserts hold the code defaults.
// A later change of a default label or field needs a new system revision in a
// later migration, generated from the same code defaults.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INVOICE_DOCUMENTS,
  parseInvoiceTemplateDocument,
} from '@evtivity/lib/invoice-template-document';

const migration = readFileSync(
  new URL('../../../database/src/migrations/0492_release_0_1_53.sql', import.meta.url),
  'utf8',
);

function seededDocuments(): unknown[] {
  const block = migration.slice(
    migration.indexOf('-- invoice-template-sql:begin'),
    migration.indexOf('-- invoice-template-sql:end'),
  );
  return [...block.matchAll(/'((?:[^']|'')*)'::jsonb/g)].map((m) =>
    JSON.parse((m[1] ?? '').replaceAll("''", "'")),
  );
}

describe('system invoice templates in the release migration', () => {
  it('Standard and Modern hold DEFAULT_INVOICE_DOCUMENTS', () => {
    expect(seededDocuments()).toEqual([
      DEFAULT_INVOICE_DOCUMENTS.classic,
      DEFAULT_INVOICE_DOCUMENTS.modern,
    ]);
  });

  it('both seeded documents pass the document schema', () => {
    for (const document of seededDocuments()) {
      expect(parseInvoiceTemplateDocument(document).ok).toBe(true);
    }
  });
});
