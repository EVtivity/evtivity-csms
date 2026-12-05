// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import { readStoredDocument } from '../invoice-template.service.js';

/** A stored version 1 revision: the classic defaults without the version 2 fields. */
function storedVersionOne(): Record<string, unknown> {
  const stored = structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic) as unknown as Record<
    string,
    unknown
  >;
  delete stored['pageNumber'];
  delete stored['sellerFields'];
  delete stored['recipientFields'];
  return { ...stored, version: 1 };
}

describe('readStoredDocument', () => {
  it('reads a version 1 revision as version 2 with the defaults', () => {
    const stored = { ...storedVersionOne(), accentColor: '#123456' };
    expect(readStoredDocument(stored)).toEqual({
      ...DEFAULT_INVOICE_DOCUMENTS.classic,
      accentColor: '#123456',
    });
  });

  it('keeps the own values of a version 1 revision that predates a label', () => {
    const stored = storedVersionOne() as {
      accentColor: string;
      labels: { en: Record<string, string> };
    };
    stored.accentColor = '#123456';
    stored.labels.en['title'] = 'BILL';
    delete stored.labels.en['pageNumber'];
    const read = readStoredDocument(stored);
    expect(read.version).toBe(2);
    expect(read.accentColor).toBe('#123456');
    expect(read.labels.en.title).toBe('BILL');
    expect(read.labels.en.pageNumber).toBe(DEFAULT_INVOICE_DOCUMENTS.classic.labels.en.pageNumber);
    expect(read.sellerFields).toEqual(DEFAULT_INVOICE_DOCUMENTS.classic.sellerFields);
  });
});
