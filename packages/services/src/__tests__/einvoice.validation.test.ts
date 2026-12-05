// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Every e-invoice format of every golden invoice through the official
// validators: KoSIT validator 1.6.3 with the XRechnung 3.0.2 configuration
// 2026-08-31 (EN 16931 CEN rules 1.3.16 and the XRechnung CIUS), and Mustang
// 2.26.0 (ZUGFeRD 2.5.2 / Factur-X 1.09.2 EN 16931 rules). Run with
// `npm run test:einvoice` (Java 11 or later); the validators are fetched by
// scripts/einvoice-validators.mjs into a cache, never committed.

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';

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

import type { EInvoiceFormat } from '@evtivity/lib/einvoice-countries';
import { INVOICE_FONTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceFontFamily } from '../invoice-fonts.js';
import { pdfContent } from './helpers/pdf-text.js';
import { buildEInvoiceModel } from '../einvoice/model.js';
import { writeEInvoiceXml } from '../einvoice/formats.js';
import { renderZugferdPdf } from '../einvoice/zugferd.js';
import { sanitizeLetterheadPdf } from '../invoice-letterhead.js';
import { pdfaLetterhead } from './helpers/letterhead-fixtures.js';
import {
  ALL_FORMATS,
  EINVOICE_CASE_NAMES,
  PEPPOL_FORMATS,
  goldenCase,
  modelInput,
  peppolInput,
  reverseChargeCase,
} from './fixtures/einvoice-cases.js';
import type { PeppolFormat } from './fixtures/einvoice-cases.js';
import { einvoiceModelProblems } from '../einvoice/model.js';
import { kositValidate, mustangValidate, validatorsDir } from './helpers/einvoice-validators.js';
import type { KositResult, ValidatorMessage } from './helpers/einvoice-validators.js';

/**
 * Mustang findings that do not make a ZUGFeRD file invalid and are accepted:
 * PEPPOL-EN16931-R008, the empty header delivery element the CII schema
 * requires when the invoice states a billing period instead of a delivery
 * date; type 10, Mustang's recalculation of the tax per rate, which differs by
 * at most one cent from the stored per-line tax the PDF prints (EN 16931
 * BR-CO-17 allows that); notices of the XRechnung rules, which Mustang reports
 * for every CII file and which do not apply to the ZUGFeRD EN 16931 profile.
 */
function unexpected(messages: ValidatorMessage[]): ValidatorMessage[] {
  return messages.filter(
    (m) =>
      !(m.level === 'warning' && (m.code === 'PEPPOL-EN16931-R008' || m.code === '10')) &&
      m.level !== 'notice',
  );
}

const FONT_FAMILIES = INVOICE_FONTS.filter((f): f is InvoiceFontFamily => f !== 'helvetica');

/** The PostScript name prefix of each family's embedded subsets. */
const FONT_POSTSCRIPT: Record<InvoiceFontFamily, string> = {
  notoSans: 'NotoSans',
  inter: 'Inter',
  roboto: 'Roboto',
  openSans: 'OpenSans',
  ibmPlexSans: 'IBMPlexSans',
  notoSerif: 'NotoSerif',
  sourceSerif4: 'SourceSerif4',
  merriweather: 'Merriweather',
};

interface Generated {
  name: string;
  format: EInvoiceFormat;
  path: string;
}

let dir = '';
let out = '';
const generated: Generated[] = [];
let kosit: KositResult[] = [];
let peppol: KositResult[] = [];
/** The Peppol files the model refused, with its problems (no file is made for them). */
const refused = new Map<string, string[]>();

function cases() {
  return [...EINVOICE_CASE_NAMES.map(goldenCase), reverseChargeCase()];
}

const pdfs = new Map<string, string>();

beforeAll(async () => {
  dir = validatorsDir();
  out = mkdtempSync(join(tmpdir(), 'einvoice-'));
  for (const c of cases()) {
    const model = buildEInvoiceModel(modelInput(c, { reverseCharge: c.name === 'reverse-charge' }));
    for (const format of ALL_FORMATS) {
      const path = join(out, `${c.name}.${format}.xml`);
      writeFileSync(path, writeEInvoiceXml(model, format));
      generated.push({ name: c.name, format, path });
    }
    const input = modelInput(c, { reverseCharge: c.name === 'reverse-charge' });
    const pdf = await renderZugferdPdf({
      detail: input.detail,
      snapshot: input.snapshot,
      document: input.document,
      logo: null,
      xml: writeEInvoiceXml(model, 'zugferd'),
      createdAt: new Date('2026-06-04T12:00:00Z'),
    });
    const pdfPath = join(out, `${c.name}.zugferd.pdf`);
    writeFileSync(pdfPath, pdf);
    pdfs.set(c.name, pdfPath);
  }
  // The fleet invoice with a two-page letterhead under its pages (OD-19).
  const letterhead = await sanitizeLetterheadPdf(await pdfaLetterhead(2));
  if (!letterhead.ok) throw new Error(`letterhead refused: ${letterhead.reason}`);
  const withHead = modelInput(goldenCase('fleet-by-driver'));
  const headPdf = await renderZugferdPdf({
    detail: withHead.detail,
    snapshot: withHead.snapshot,
    document: withHead.document,
    logo: null,
    letterhead: letterhead.pdf,
    xml: writeEInvoiceXml(buildEInvoiceModel(withHead), 'zugferd'),
    createdAt: new Date('2026-06-04T12:00:00Z'),
  });
  const headPath = join(out, 'fleet-by-driver-letterhead.zugferd.pdf');
  writeFileSync(headPath, headPdf);
  pdfs.set('fleet-by-driver-letterhead', headPath);

  // DIN 5008 Form A and Form B first pages, with fold marks, as PDF/A-3.
  for (const preset of ['din5008A', 'din5008B'] as const) {
    const din = modelInput(goldenCase('fleet-by-driver'));
    const dinPdf = await renderZugferdPdf({
      detail: din.detail,
      snapshot: din.snapshot,
      document: { ...din.document, addressPreset: preset, printFoldMarks: true },
      logo: null,
      xml: writeEInvoiceXml(buildEInvoiceModel(din), 'zugferd'),
      createdAt: new Date('2026-06-04T12:00:00Z'),
    });
    const dinPath = join(out, `fleet-by-driver-${preset}.zugferd.pdf`);
    writeFileSync(dinPath, dinPdf);
    pdfs.set(`fleet-by-driver-${preset}`, dinPath);
  }

  // Each template font, with italic and underlined cells, embeds its own files; an INR
  // invoice prints the rupee sign, which Open Sans lacks (it falls back to Noto Sans).
  for (const font of FONT_FAMILIES) {
    const base = goldenCase('fleet-by-driver');
    const inr = modelInput({
      ...base,
      detail: { ...base.detail, invoice: { ...base.detail.invoice, currency: 'INR' } },
    });
    const fontPdf = await renderZugferdPdf({
      detail: inr.detail,
      snapshot: inr.snapshot,
      document: {
        ...inr.document,
        font,
        columns: inr.document.columns.map((c) => ({
          ...c,
          format: { ...c.format, italic: true, underline: c.key === 'net' },
        })),
      },
      logo: null,
      xml: writeEInvoiceXml(buildEInvoiceModel(inr), 'zugferd'),
      createdAt: new Date('2026-06-04T12:00:00Z'),
    });
    const fontPath = join(out, `fleet-by-driver-inr-${font}.zugferd.pdf`);
    writeFileSync(fontPath, fontPdf);
    pdfs.set(`fleet-by-driver-inr-${font}`, fontPath);
  }

  // A file without its buyer reference (BT-10, BR-DE-15) shows the validator refuses.
  const broken = join(out, 'broken.xrechnung_ubl.xml');
  const model = buildEInvoiceModel(modelInput(goldenCase('fleet-by-driver')));
  writeFileSync(
    broken,
    writeEInvoiceXml(model, 'xrechnung_ubl')
      .toString('utf8')
      .replace(/\s*<cbc:BuyerReference>[^<]*<\/cbc:BuyerReference>/, ''),
  );
  kosit = kositValidate(dir, [
    ...generated.filter((g) => g.format !== 'zugferd').map((g) => g.path),
    broken,
  ]);

  const peppolFiles: string[] = [];
  for (const c of cases()) {
    for (const format of PEPPOL_FORMATS) {
      if (c.name === 'reverse-charge' && format !== 'peppol_bis') continue;
      const input = peppolInput(c, format, { reverseCharge: c.name === 'reverse-charge' });
      const model = buildEInvoiceModel(input);
      const problems = einvoiceModelProblems(model, input.detail, format);
      if (problems.length > 0) {
        refused.set(`${c.name}.${format}`, problems);
        continue;
      }
      const path = join(out, `${c.name}.${format}.xml`);
      writeFileSync(path, writeEInvoiceXml(model, format));
      peppolFiles.push(path);
    }
  }
  // A file without the seller's registered endpoint (PEPPOL-EN16931-R020) shows the rules refuse.
  const noEndpoint = join(out, 'broken.peppol_bis.xml');
  const peppolModel = buildEInvoiceModel(peppolInput(goldenCase('fleet-by-driver'), 'peppol_bis'));
  writeFileSync(
    noEndpoint,
    writeEInvoiceXml(peppolModel, 'peppol_bis')
      .toString('utf8')
      .replace(/<cbc:EndpointID[^>]*>[^<]*<\/cbc:EndpointID>/, ''),
  );
  // A JP PINT file whose seller tax id is no registered issuer number (aligned-ibr-jp-01).
  const noRegistration = join(out, 'broken.jp_pint.xml');
  const jpModel = buildEInvoiceModel(peppolInput(goldenCase('fleet-by-driver'), 'jp_pint'));
  writeFileSync(
    noRegistration,
    writeEInvoiceXml(jpModel, 'jp_pint')
      .toString('utf8')
      .replace('T1234567890123', '1234567890123'),
  );
  peppol = kositValidate(dir, [...peppolFiles, noEndpoint, noRegistration], 'peppol');
}, 300_000);

describe('XRechnung 3.0.2 (KoSIT validator)', () => {
  for (const name of [...EINVOICE_CASE_NAMES, 'reverse-charge']) {
    for (const format of ['xrechnung_cii', 'xrechnung_ubl'] as const) {
      it(`${name} ${format} is accepted without errors or warnings`, () => {
        const result = kosit.find((r) => r.file === `${name}.${format}`);
        expect(result?.messages).toEqual([]);
        expect(result?.valid).toBe(true);
      });
    }
  }

  it('refuses a file without the buyer reference', () => {
    const result = kosit.find((r) => r.file === 'broken.xrechnung_ubl');
    expect(result?.valid).toBe(false);
    expect(result?.messages.map((m) => m.code)).toContain('BR-DE-15');
  });
});

describe('ZUGFeRD 2.5.2 EN 16931 XML (Mustang)', () => {
  for (const name of [...EINVOICE_CASE_NAMES, 'reverse-charge']) {
    it(`${name} is valid`, () => {
      const file = generated.find((g) => g.name === name && g.format === 'zugferd');
      const result = mustangValidate(dir, file?.path ?? '');
      expect(unexpected(result.messages)).toEqual([]);
      expect(result.valid).toBe(true);
    }, 60_000);
  }

  for (const name of [...EINVOICE_CASE_NAMES, 'reverse-charge']) {
    it(`${name} ZUGFeRD PDF is valid PDF/A-3 with valid EN 16931 XML`, () => {
      const result = mustangValidate(dir, pdfs.get(name) ?? '');
      expect(unexpected(result.messages)).toEqual([]);
      expect(result.pdfValid).toBe(true);
      expect(result.valid).toBe(true);
    }, 60_000);
  }

  it.each(FONT_FAMILIES)(
    'fleet-by-driver in INR, font %s, with italic and underlined cells is valid PDF/A-3',
    (font) => {
      const path = pdfs.get(`fleet-by-driver-inr-${font}`) ?? '';
      const pdf = readFileSync(path);
      expect(pdf.toString('latin1')).toContain(`+${FONT_POSTSCRIPT[font]}-`);
      expect(pdfContent(pdf).missingGlyphs).toEqual([]);
      expect(pdfContent(pdf).text).toContain('₹');
      const result = mustangValidate(dir, path);
      expect(unexpected(result.messages)).toEqual([]);
      expect(result.pdfValid).toBe(true);
      expect(result.valid).toBe(true);
    },
    60_000,
  );

  it('fleet-by-driver with a letterhead stays valid PDF/A-3 with valid EN 16931 XML (OD-19)', () => {
    const result = mustangValidate(dir, pdfs.get('fleet-by-driver-letterhead') ?? '');
    expect(unexpected(result.messages)).toEqual([]);
    expect(result.pdfValid).toBe(true);
    expect(result.valid).toBe(true);
  }, 60_000);

  it.each(['din5008A', 'din5008B'])(
    'fleet-by-driver on a DIN 5008 %s template with fold marks is valid PDF/A-3',
    (preset) => {
      const path = pdfs.get(`fleet-by-driver-${preset}`) ?? '';
      expect(pdfContent(readFileSync(path)).text).toContain('Northwind Logistics GmbH');
      const result = mustangValidate(dir, path);
      expect(unexpected(result.messages)).toEqual([]);
      expect(result.pdfValid).toBe(true);
      expect(result.valid).toBe(true);
    },
    60_000,
  );

  it('refuses a file without its seller', () => {
    const model = buildEInvoiceModel(modelInput(goldenCase('fleet-by-driver')));
    const path = join(out, 'broken.zugferd.xml');
    writeFileSync(
      path,
      writeEInvoiceXml(model, 'zugferd')
        .toString('utf8')
        .replace(/<ram:SellerTradeParty>[\s\S]*?<\/ram:SellerTradeParty>/, ''),
    );
    expect(mustangValidate(dir, path).valid).toBe(false);
  }, 60_000);
});

describe('Peppol BIS 3.0.22 and PINT A-NZ 1.1.3, SG 1.4.1, JP 1.1.3 (KoSIT, official schematrons)', () => {
  const expectedRefusals: Record<string, string[]> = {
    // Singapore codes a 0 % line by its reason (ZR, ES33, ESN33, OS), which EVtivity does not know.
    'zero-rate-line.pint_sg': ['tax_category'],
  };

  for (const name of [...EINVOICE_CASE_NAMES, 'reverse-charge']) {
    for (const format of PEPPOL_FORMATS) {
      if (name === 'reverse-charge' && format !== 'peppol_bis') continue;
      const key = `${name}.${format}`;
      it(`${key} is accepted without errors or warnings`, () => {
        if (expectedRefusals[key] != null) {
          expect(refused.get(key)).toEqual(expectedRefusals[key]);
          return;
        }
        expect(refused.get(key)).toBeUndefined();
        const result = peppol.find((r) => r.file === key);
        expect(result?.messages).toEqual([]);
        expect(result?.valid).toBe(true);
      });
    }
  }

  it.each([
    ['broken.peppol_bis', 'PEPPOL-EN16931-R020'],
    ['broken.jp_pint', 'aligned-ibr-jp-01'],
  ] satisfies Array<[string, string]>)('refuses %s with %s', (file, code) => {
    const result = peppol.find((r) => r.file === file);
    expect(result?.valid).toBe(false);
    expect(result?.messages.map((m) => m.code)).toContain(code);
  });

  it('validated every Peppol format', () => {
    const formats = new Set(peppol.map((r) => r.file.split('.')[1] as PeppolFormat));
    expect([...formats].sort()).toEqual([...PEPPOL_FORMATS].sort());
  });
});
