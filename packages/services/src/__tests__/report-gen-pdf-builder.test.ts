// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// PdfReportBuilder edges: the text of each cell type, given column widths, a
// table without rows, and the default logo when pdfkit refuses the company logo.

import { afterEach, describe, expect, it, vi } from 'vitest';
import PDFDocument from 'pdfkit';
import { PdfReportBuilder } from '../report-generators/pdf-builder.js';
import { getReportLabels } from '@evtivity/lib/report-labels';
import type { PdfBranding } from '../pdf-branding.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const BRANDING: PdfBranding = { logo: PNG, isDefaultLogo: false, footer: '' };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PdfReportBuilder cells', () => {
  it('writes null as empty, numbers, booleans and bigints as text, objects as JSON', async () => {
    const text = vi.spyOn(PDFDocument.prototype, 'text');
    const pdf = await new PdfReportBuilder('en', BRANDING)
      .addTable(
        ['A', 'B', 'C', 'D', 'E', 'F'],
        [[null, 12.5, true, 10n, { k: 1 }, 'plain']],
        [60, 60, 60, 60, 80, 40],
      )
      .build();
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    const drawn = text.mock.calls.map((c) => [
      c[0],
      (c[3] as { width?: number } | undefined)?.width,
    ]);
    expect(drawn).toEqual(
      expect.arrayContaining([
        ['', 54],
        ['12.5', 54],
        ['true', 54],
        ['10', 54],
        ['{"k":1}', 74],
        ['plain', 34],
      ]),
    );
  });

  it('draws a header for a table without rows and a missing cell as empty', async () => {
    const text = vi.spyOn(PDFDocument.prototype, 'text');
    await new PdfReportBuilder('en', BRANDING)
      .addTable(['Only'], [])
      .addTable(['X', 'Y'], [['1']])
      .build();
    const labels = text.mock.calls.map((c) => c[0]);
    expect(labels).toContain('Only');
    expect(labels).toEqual(expect.arrayContaining(['X', 'Y', '1', '']));
  });

  it('says in words that a table has no rows', async () => {
    const text = vi.spyOn(PDFDocument.prototype, 'text');
    await new PdfReportBuilder('de', BRANDING).addTable(['Station'], []).build();
    const labels = text.mock.calls.map((c) => c[0]);
    expect(labels).toContain(getReportLabels('de').common.noData);
  });

  it.each(['en', 'de', 'es'] as const)(
    'breaks no word of the widest table, the revenue by site, in %s',
    async (language) => {
      const { revenue, columns, common } = getReportLabels(language);
      const c = revenue.columns;
      const money = (label: string, tax?: string): string =>
        `${label} (${tax != null ? `${tax}, ` : ''}USD)`;
      const headers = [
        columns.site,
        money(c.revenue, common.inclTax),
        money(c.tax),
        money(c.revenue, common.exclTax),
        money(c.electricityCost),
        money(c.profit),
        money(c.billedOnAccount, common.inclTax),
        money(c.uncollected, common.inclTax),
        columns.sessions,
        c.sessionsWithoutElectricityCost,
        columns.energyKwh,
      ];
      const text = vi.spyOn(PDFDocument.prototype, 'text');
      const sizes = vi.spyOn(PDFDocument.prototype, 'fontSize');
      const row = [
        'Parkhaus am Hauptbahnhof',
        ...headers.slice(1).map(() => '1.234.567,89\u00a0$'),
      ];
      await new PdfReportBuilder(language, BRANDING).addTable(headers, [row]).build();
      const size = Math.min(...sizes.mock.calls.map(([value]) => value as number));
      expect(size).toBeGreaterThanOrEqual(6);
      const measure = new PDFDocument().fontSize(size).font('Helvetica-Bold');
      const drawn = text.mock.calls.filter(([label]) => headers.includes(String(label)));
      expect(drawn).toHaveLength(headers.length);
      let right = 0;
      for (const [label, x, , options] of drawn) {
        const { width } = options as { width: number };
        for (const word of String(label).split(' ')) {
          // pdfkit breaks a word that does not fit with the space after it.
          expect(measure.widthOfString(`${word} `), word).toBeLessThanOrEqual(width);
        }
        right = Math.max(right, (x as number) + width);
      }
      // A4 landscape less its margin.
      expect(right).toBeLessThanOrEqual(792);
    },
  );

  it('falls back to the default logo when pdfkit refuses the company logo', async () => {
    const image = vi.spyOn(PDFDocument.prototype, 'image');
    const pdf = await new PdfReportBuilder('en', {
      logo: Buffer.from('not an image'),
      isDefaultLogo: false,
      footer: '',
    })
      .addTitle('Report')
      .build();
    expect(image).toHaveBeenCalledTimes(2);
    expect(Buffer.isBuffer(image.mock.calls[1]![0])).toBe(true);
    expect(pdf.length).toBeGreaterThan(0);
  });
});
