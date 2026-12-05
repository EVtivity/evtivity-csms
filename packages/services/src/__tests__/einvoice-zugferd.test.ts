// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

const fontBytes = vi.hoisted(() => ({ missing: false }));
vi.mock('../invoice-font-bytes.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../invoice-font-bytes.js')>();
  return {
    ...actual,
    readInvoiceFontFile: (path: string) => {
      if (fontBytes.missing) throw new Error('missing');
      return actual.readInvoiceFontFile(path);
    },
  };
});

import { buildEInvoiceModel } from '../einvoice/model.js';
import { writeEInvoiceXml } from '../einvoice/formats.js';
import { renderZugferdPdf } from '../einvoice/zugferd.js';
import { InvoicePdfAFontsMissingError } from '../invoice-layout-renderer.js';
import { letterheadPdfAProblem, sanitizeLetterheadPdf } from '../invoice-letterhead.js';
import { goldenCase, modelInput } from './fixtures/einvoice-cases.js';
import { cleanLetterhead, cmykLetterhead, pdfaLetterhead } from './helpers/letterhead-fixtures.js';
import { pdfContent } from './helpers/pdf-text.js';

async function sanitized(pdf: Promise<Buffer>): Promise<Buffer> {
  const result = await sanitizeLetterheadPdf(await pdf);
  if (!result.ok) throw new Error(`letterhead refused: ${result.reason}`);
  return result.pdf;
}

async function renderWith(letterhead: Buffer, log = { warn: vi.fn() }): Promise<Buffer> {
  const input = modelInput(goldenCase('fleet-by-driver'));
  const xml = writeEInvoiceXml(buildEInvoiceModel(input), 'zugferd');
  return renderZugferdPdf(
    {
      detail: input.detail,
      snapshot: input.snapshot,
      document: input.document,
      logo: null,
      letterhead,
      xml,
      createdAt: new Date('2026-06-04T12:00:00Z'),
    },
    log as never,
  );
}

async function render(): Promise<Buffer> {
  const input = modelInput(goldenCase('fleet-by-driver'));
  const xml = writeEInvoiceXml(buildEInvoiceModel(input), 'zugferd');
  return renderZugferdPdf({
    detail: input.detail,
    snapshot: input.snapshot,
    document: { ...input.document, letterheadCarriesSellerDetails: true },
    logo: null,
    xml,
    createdAt: new Date('2026-06-04T12:00:00Z'),
  });
}

describe('renderZugferdPdf', () => {
  it('writes a PDF/A-3b with factur-x.xml attached as the alternative and the Factur-X XMP', async () => {
    const pdf = (await render()).toString('latin1');
    expect(pdf.startsWith('%PDF-1.7')).toBe(true);
    expect(pdf).toContain('<pdfaid:part>3</pdfaid:part>');
    expect(pdf).toContain('<pdfaid:conformance>B</pdfaid:conformance>');
    expect(pdf).toContain('<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>');
    expect(pdf).toContain('<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>');
    expect(pdf).toContain('/AFRelationship /Alternative');
    expect(pdf).toContain('/Subtype /text#2Fxml');
    expect(pdf).toContain('/OutputIntents');
    // PDF/A embeds every font: no standard Helvetica.
    expect(pdf).not.toContain('/BaseFont /Helvetica');
    expect(pdf).toContain('NotoSans');
  });

  it('embeds the template font family and its italic face, never Helvetica', async () => {
    const input = modelInput(goldenCase('fleet-by-driver'));
    const pdf = (
      await renderZugferdPdf({
        detail: input.detail,
        snapshot: input.snapshot,
        document: {
          ...input.document,
          font: 'inter',
          columns: input.document.columns.map((c) => ({
            ...c,
            format: { ...c.format, italic: c.key === 'net' },
          })),
        },
        logo: null,
        xml: writeEInvoiceXml(buildEInvoiceModel(input), 'zugferd'),
        createdAt: new Date('2026-06-04T12:00:00Z'),
      })
    ).toString('latin1');
    expect(pdf).toMatch(/\/BaseFont \/[A-Z]{6}\+Inter-Regular/);
    expect(pdf).toMatch(/\/BaseFont \/[A-Z]{6}\+Inter-Italic/);
    expect(pdf).not.toContain('/BaseFont /Helvetica');
  });

  it('prints the seller details itself, without the letterhead', async () => {
    const { pages } = pdfContent(await render());
    expect(pages.flat().join('\n')).toContain('DE123456789');
  });

  it('refuses to make a copy without the embedded fonts', async () => {
    fontBytes.missing = true;
    vi.resetModules();
    const { renderZugferdPdf: fresh } = await import('../einvoice/zugferd.js');
    const { InvoicePdfAFontsMissingError: FreshError } =
      await import('../invoice-layout-renderer.js');
    const input = modelInput(goldenCase('fleet-by-driver'));
    await expect(
      fresh({
        detail: input.detail,
        snapshot: input.snapshot,
        document: input.document,
        logo: null,
        xml: Buffer.from('<x/>'),
        createdAt: new Date(),
      }),
    ).rejects.toBeInstanceOf(FreshError);
    expect(FreshError.name).toBe(InvoicePdfAFontsMissingError.name);
    fontBytes.missing = false;
  });
});

describe('the letterhead in the ZUGFeRD PDF (OD-19, review L6)', () => {
  it('finds what keeps a letterhead out of PDF/A', async () => {
    expect(await letterheadPdfAProblem(await sanitized(pdfaLetterhead()))).toBeNull();
    // pdf-lib's Helvetica is a standard font: not embedded.
    expect(await letterheadPdfAProblem(await sanitized(cleanLetterhead()))).toBe(
      'font_not_embedded',
    );
    expect(await letterheadPdfAProblem(await sanitized(cmykLetterhead()))).toBe('cmyk_colour');
  });

  it('draws a PDF/A-ready letterhead under every page and keeps the PDF/A parts', async () => {
    const log = { warn: vi.fn() };
    const pdf = (await renderWith(await sanitized(pdfaLetterhead()), log)).toString('latin1');
    expect(log.warn).not.toHaveBeenCalled();
    expect(pdf).toMatch(/\/Letterhead-?\w*/);
    expect(pdf).toContain('<pdfaid:part>3</pdfaid:part>');
    expect(pdf).toContain('/AFRelationship /Alternative');
    expect(pdf).toContain('/OutputIntents');
  });

  it('leaves a letterhead out and logs why when it cannot be PDF/A', async () => {
    const log = { warn: vi.fn() };
    const pdf = await renderWith(await sanitized(cmykLetterhead()), log);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ problem: 'cmyk_colour' }),
      expect.stringContaining('Letterhead left out'),
    );
    expect(pdf.toString('latin1')).not.toMatch(/\/Letterhead/);
    // Without the letterhead the copy prints the seller details itself.
    expect(pdfContent(pdf).pages.flat().join('\n')).toContain('DE123456789');
  });
});
