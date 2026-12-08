// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Golden text of the invoice renderer: the ordered text drawings per page of
// a set of invoices, rendered with the Standard (classic) and Modern system
// documents. The classic files are the contract that the Standard template
// prints what invoices printed before templates (with the planned additions:
// the recipient address, the service period, page numbers, the header row on
// every page, no "credited by" row). A planned change of the printed content
// updates the fixtures with `vitest -u` and is named in the commit.

import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../pdf-fonts.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/services/pdf-fonts')>()),
  CJK_FONT_FILES: {
    regular: fileURLToPath(
      new URL('./fixtures/noto-sans-cjk/NotoSansCJK-Regular-subset.ttc', import.meta.url),
    ),
    bold: fileURLToPath(
      new URL('./fixtures/noto-sans-cjk/NotoSansCJK-Bold-subset.ttc', import.meta.url),
    ),
  },
}));

import { INVOICE_LABELS } from '@evtivity/lib/invoice-labels';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import { renderInvoicePdf } from '../invoice-render.js';
import {
  buildInvoiceSnapshot,
  logoSourceFromSetting,
  readSnapshotSourcesFromSettings,
} from '../invoice-snapshot.js';
import { pdfContent } from './helpers/pdf-text.js';
import { GOLDEN_SETTINGS, goldenCases } from './fixtures/invoice-golden/cases.js';
import type { GoldenCase } from './fixtures/invoice-golden/cases.js';

async function render(c: GoldenCase, style: 'classic' | 'modern'): Promise<string[][]> {
  const base = DEFAULT_INVOICE_DOCUMENTS[style];
  const document = c.document?.(structuredClone(base)) ?? base;
  const settings = { ...GOLDEN_SETTINGS, ...c.settings };
  const snapshot = buildInvoiceSnapshot(readSnapshotSourcesFromSettings(settings), {
    language: c.language,
    numberFormat: document.numberFormat,
    billTo: c.billTo,
    servicePeriod: c.servicePeriod,
    statusAtIssue: c.statusAtIssue,
    paymentTermsDays: 14,
    templateRevisionId: null,
  });
  const logo = logoSourceFromSetting(settings['pdf.logo']);
  const pdf = await renderInvoicePdf({
    detail: c.detail,
    snapshot,
    document,
    logo,
    letterhead: null,
  });
  const { pages, missingGlyphs } = pdfContent(pdf);
  expect(missingGlyphs).toEqual([]);
  return pages;
}

describe('custom columns change the line table only', () => {
  // Display only: the tax summary, totals and payment text after the line table
  // print the same with several custom columns as with the default columns.
  it.each(['classic', 'modern'] as const)(
    '%s prints the same amounts after the table',
    async (style) => {
      const custom = goldenCases().find((c) => c.name === 'custom-columns');
      if (custom == null) throw new Error('custom-columns case missing');
      // The wider table moves the payment block to page 2; the page footers are left out.
      const footer = (line: string): boolean =>
        /^Page \d+ of \d+$/.test(line) || line === 'www.acme.example';
      const tail = (pages: string[][]): string[] => {
        const lines = pages.flat().filter((line) => !footer(line));
        return lines.slice(lines.indexOf(INVOICE_LABELS.en.taxSummary));
      };
      const withCustom = tail(await render(custom, style));
      const plain = tail(await render({ ...custom, document: (d) => d }, style));
      expect(withCustom.length).toBeGreaterThan(3);
      expect(withCustom).toEqual(plain);
    },
  );
});

describe('invoice renderer golden text', () => {
  for (const style of ['classic', 'modern'] as const) {
    for (const c of goldenCases()) {
      it(`${style} ${c.name}`, async () => {
        const pages = await render(c, style);
        await expect(`${JSON.stringify(pages, null, 1)}\n`).toMatchFileSnapshot(
          `./fixtures/invoice-golden/${style}/${c.name}.json`,
        );
      });
    }
  }
});
