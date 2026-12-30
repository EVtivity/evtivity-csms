// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName } from '@cantoo/pdf-lib';
import {
  LETTERHEAD_INFLATE_BUDGET_BYTES,
  LETTERHEAD_INSPECTION,
  applyLetterhead,
  hasActiveContent,
  loadedStreamsFit,
  sanitizeLetterheadPdf,
} from '../invoice-letterhead.js';
import { inspectPdf } from '../pdf-inspect.js';
import { pdfObjects } from './helpers/pdf-text.js';
import {
  LETTERHEAD_PAGE_1,
  LETTERHEAD_PAGE_2,
  chainedFilterLetterhead,
  cleanLetterhead,
  contentBombLetterhead,
  damagedAnnotationsLetterhead,
  embeddedFileLetterhead,
  escapedObjectStreamLetterhead,
  hiddenContentBombLetterhead,
  encryptedLetterhead,
  formLetterhead,
  harmlessLetterhead,
  inflateBombLetterhead,
  javascriptLetterhead,
  launchLetterhead,
  letterSizeLetterhead,
  linkLetterhead,
  lzwLetterhead,
  mixedLetterhead,
  oversizedLetterhead,
  sharedActionsLetterhead,
  threePageLetterhead,
  truncatedFlateLetterhead,
  truncatedLetterhead,
} from './helpers/letterhead-fixtures.js';
import { renderTestInvoice } from './helpers/render-invoice.js';
import { goldenCases } from './fixtures/invoice-golden/cases.js';

/** Every text drawn anywhere in the PDF (pages and the form XObjects they draw). */
function allText(pdf: Buffer): string {
  const parts: string[] = [];
  for (const { stream } of pdfObjects(pdf).values()) {
    const content = stream?.toString('latin1') ?? '';
    for (const m of content.matchAll(/\(((?:[^()\\]|\\.)*)\)\s*Tj|<([0-9a-fA-F]+)>\s*Tj/g)) {
      parts.push(m[1] ?? Buffer.from(m[2] ?? '', 'hex').toString('latin1'));
    }
  }
  return parts.join('\n');
}

describe('sanitizeLetterheadPdf', () => {
  it('accepts a clean one-page and two-page A4 letterhead and returns a loadable PDF', async () => {
    for (const pages of [1, 2] as const) {
      const result = await sanitizeLetterheadPdf(await cleanLetterhead(pages));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const reloaded = await PDFDocument.load(result.pdf);
      expect(reloaded.getPageCount()).toBe(pages);
      expect(allText(result.pdf)).toContain(LETTERHEAD_PAGE_1);
      expect(hasActiveContent(result.pdf)).toBe(false);
    }
  });

  it.each([
    ['a JavaScript open action', javascriptLetterhead, ['scripts']],
    ['a Launch page action', launchLetterhead, ['scripts']],
    ['a form field', formLetterhead, ['forms']],
    ['a URI link', linkLetterhead, ['links']],
    ['an embedded file', embeddedFileLetterhead, ['attachments']],
    ['everything at once', mixedLetterhead, ['links', 'forms', 'scripts', 'annotations']],
  ])('removes %s, names it and leaves no active content', async (_name, make, removed) => {
    const input = await make();
    expect(hasActiveContent(input)).toBe(true);
    const result = await sanitizeLetterheadPdf(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.removed).toEqual(removed);
    expect(hasActiveContent(result.pdf)).toBe(false);
    expect(allText(result.pdf)).toContain(LETTERHEAD_PAGE_1);
  });

  it('names nothing for a page without annotations, an empty list and a plain opening view', async () => {
    for (const make of [cleanLetterhead, harmlessLetterhead]) {
      expect(await sanitizeLetterheadPdf(await make())).toMatchObject({ ok: true, removed: [] });
    }
  });

  it('cleans a file whose annotations are damaged', async () => {
    expect(await sanitizeLetterheadPdf(await damagedAnnotationsLetterhead())).toMatchObject({
      ok: true,
      removed: ['annotations'],
    });
  });

  it.each([
    ['encrypted', encryptedLetterhead, 'encrypted'],
    ['three pages', threePageLetterhead, 'too_many_pages'],
    ['US Letter', letterSizeLetterhead, 'not_a4'],
    ['truncated', truncatedLetterhead, 'unreadable'],
    ['over 2 MB', oversizedLetterhead, 'too_large'],
  ] as const)('refuses a letterhead that is %s', async (_name, make, reason) => {
    expect(await sanitizeLetterheadPdf(await make())).toEqual({ ok: false, reason });
  });

  it('refuses an inflate bomb within the inspection budget', async () => {
    const started = performance.now();
    const result = await sanitizeLetterheadPdf(inflateBombLetterhead());
    expect(result.ok).toBe(false);
    expect(performance.now() - started).toBeLessThan(5_000);
  }, 20_000);

  it('reads an action dictionary that every annotation names once', async () => {
    const input = await sharedActionsLetterhead(20_000, 20_000);
    const started = performance.now();
    expect(await sanitizeLetterheadPdf(input)).toMatchObject({ ok: true, removed: ['links'] });
    // 400 million lookups when read for each annotation: minutes, not a second.
    expect(performance.now() - started).toBeLessThan(1_000);
  }, 20_000);

  it('takes a dictionary of more entries than a function call has arguments', async () => {
    const input = await sharedActionsLetterhead(1, 130_000);
    expect(await sanitizeLetterheadPdf(input)).toMatchObject({ ok: true, removed: ['links'] });
  }, 20_000);

  it('refuses a file that is not a PDF', async () => {
    expect(await sanitizeLetterheadPdf(Buffer.from('<html>no</html>'))).toEqual({
      ok: false,
      reason: 'not_a_pdf',
    });
  });
});

const STRICT = LETTERHEAD_INSPECTION;

/** Refused by the inspection before pdf-lib, and by the sanitizer as unreadable. */
async function expectRefusedBeforeLoad(pdf: Buffer): Promise<void> {
  expect(inspectPdf(pdf, 2, STRICT).ok).toBe(false);
  expect(await sanitizeLetterheadPdf(pdf)).toEqual({ ok: false, reason: 'unreadable' });
}

describe('letterhead stream filters and inflate budget', () => {
  it('inspects with strict filters and a 32 MB inflate budget', () => {
    expect(LETTERHEAD_INFLATE_BUDGET_BYTES).toBe(32 * 1024 * 1024);
    expect(LETTERHEAD_INSPECTION).toEqual({
      inflateBudgetBytes: LETTERHEAD_INFLATE_BUDGET_BYTES,
      strictFilters: true,
    });
  });

  it.each([
    ['one stream of 40 MB', [40]],
    ['two streams of 20 MB', [20, 20]],
  ])(
    'refuses a letterhead whose page content inflates past the budget (%s)',
    async (_name, sizes) => {
      await expectRefusedBeforeLoad(contentBombLetterhead(sizes));
    },
    20_000,
  );

  it('refuses a content bomb behind an object whose string holds the word stream', async () => {
    await expectRefusedBeforeLoad(hiddenContentBombLetterhead());
  }, 20_000);

  it('refuses an object stream whose Type or Filter name is escaped', async () => {
    await expectRefusedBeforeLoad(escapedObjectStreamLetterhead());
  }, 20_000);

  it.each([
    '/Filter /LZWDecode',
    '/Filter /LZW#44ecode',
    '/Filter [/LZWDecode]',
    '/Fil#74er /LZWDecode',
  ])('refuses an LZW stream (%s)', async (filter) => {
    await expectRefusedBeforeLoad(lzwLetterhead(filter));
  });

  it('refuses chained filters', async () => {
    await expectRefusedBeforeLoad(chainedFilterLetterhead());
  });

  it('refuses a Flate stream that does not inflate to its end', async () => {
    await expectRefusedBeforeLoad(truncatedFlateLetterhead());
  });

  it('accepts the clean letterheads with the strict inspection', async () => {
    for (const pages of [1, 2] as const) {
      expect(inspectPdf(await cleanLetterhead(pages), 2, STRICT)).toEqual({
        ok: true,
        pageCount: pages,
      });
    }
  });
});

describe('hasActiveContent', () => {
  it.each([
    '/GoTo',
    '/GoToR',
    '/GoToE',
    '/Named',
    '/Hide',
    '/SetOCGState',
    '/Rendition',
    '/Sound',
    '/Movie',
    '/ResetForm',
    '/SubmitForm',
    '/ImportData',
    '/JavaScript',
    '/JS',
    '/Launch',
    '/URI',
    '/RichMedia',
    '/3D',
  ])('finds the action name %s', (name) => {
    expect(hasActiveContent(Buffer.from(`<< /S ${name} >>`, 'latin1'))).toBe(true);
  });

  it('finds an action name written with #xx escapes', () => {
    expect(hasActiveContent(Buffer.from('<< /S /Java#53cript >>', 'latin1'))).toBe(true);
    expect(hasActiveContent(Buffer.from('<< /S /Go#54o >>', 'latin1'))).toBe(true);
  });

  it('ignores a longer name that only starts with an action name', () => {
    expect(hasActiveContent(Buffer.from('<< /S /GoToX /Sounds 1 >>', 'latin1'))).toBe(false);
  });
});

describe('loadedStreamsFit', () => {
  const load = (pdf: Buffer): Promise<PDFDocument> =>
    PDFDocument.load(pdf, { updateMetadata: false });

  it('accepts a clean letterhead', async () => {
    expect(loadedStreamsFit(await load(await cleanLetterhead(2)))).toBe(true);
  });

  it.each([
    ['a page content over the budget', () => contentBombLetterhead([40])],
    ['page contents over the budget together', () => contentBombLetterhead([20, 20])],
    ['an LZW stream', () => lzwLetterhead()],
    ['chained filters', () => chainedFilterLetterhead()],
    ['a Flate stream cut short', () => truncatedFlateLetterhead()],
  ])(
    'refuses %s as pdf-lib parsed it',
    async (_name, make) => {
      expect(loadedStreamsFit(await load(make()))).toBe(false);
    },
    20_000,
  );
});

describe('applyLetterhead', () => {
  it('lays page 1 under the first invoice page and page 2 under the later pages', async () => {
    const long = goldenCases().find((c) => c.name === 'long-40-lines');
    if (long == null) throw new Error('missing case');
    // 40 lines plus a third page: duplicate the lines.
    const detail = {
      ...long.detail,
      lineItems: [...long.detail.lineItems, ...long.detail.lineItems],
    };
    const sanitized = await sanitizeLetterheadPdf(await cleanLetterhead(2));
    if (!sanitized.ok) throw new Error('fixture refused');
    const invoice = await renderTestInvoice(detail);
    const merged = await applyLetterhead(invoice, sanitized.pdf);
    const doc = await PDFDocument.load(merged);
    expect(doc.getPageCount()).toBe(3);
    expect(hasActiveContent(merged)).toBe(false);
    const text = allText(merged);
    expect(text).toContain(LETTERHEAD_PAGE_1);
    expect(text).toContain(LETTERHEAD_PAGE_2);
    // The letterhead forms: page 1 uses the first, pages 2 and 3 the second.
    const forms = doc.getPages().map((page) => {
      const xobjects = page.node.Resources()?.lookup(PDFName.of('XObject'), PDFDict);
      return xobjects?.keys().map((k) => String(xobjects.get(k))) ?? [];
    });
    expect(forms[0]?.[0]).not.toBe(forms[1]?.[0]);
    expect(forms[1]?.[0]).toBe(forms[2]?.[0]);
  }, 30_000);

  it('lays page 1 under every page of a one-page letterhead', async () => {
    const sanitized = await sanitizeLetterheadPdf(await cleanLetterhead(1));
    if (!sanitized.ok) throw new Error('fixture refused');
    const c = goldenCases().find((x) => x.name === 'long-40-lines');
    if (c == null) throw new Error('missing case');
    const merged = await applyLetterhead(await renderTestInvoice(c.detail), sanitized.pdf);
    const doc = await PDFDocument.load(merged);
    expect(doc.getPageCount()).toBe(2);
    expect(allText(merged)).not.toContain(LETTERHEAD_PAGE_2);
  }, 30_000);
});

describe('pdf-lib import guard', () => {
  it('no module but invoice-letterhead.ts imports @cantoo/pdf-lib', () => {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const importers: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '__tests__') continue;
        const path = `${dir}${entry.name}`;
        if (entry.isDirectory()) walk(`${path}/`);
        else if (
          entry.name.endsWith('.ts') &&
          /from '@cantoo\/pdf-lib'/.test(readFileSync(path, 'utf8'))
        ) {
          importers.push(path.slice(root.length));
        }
      }
    };
    walk(root);
    expect(importers).toEqual(['invoice-letterhead.ts']);
  });
});
