// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Letterhead PDFs for the sanitizer tests: clean ones of one and two pages,
// and one for each kind of active content, encryption, size and damage the
// upload must refuse or clean. The E2E tests use the same files written to disk.

import { randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFString, StandardFonts, cmyk, rgb } from '@cantoo/pdf-lib';

const A4: [number, number] = [595.28, 841.89];
const LETTER: [number, number] = [612, 792];

async function document(pages: string[], size: [number, number] = A4): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const page = doc.addPage(size);
    page.drawText(text, { x: 40, y: size[1] - 40, size: 12, font });
    page.drawText(`${text} FOOTER`, { x: 40, y: 20, size: 8, font });
  }
  return doc;
}

async function save(doc: PDFDocument): Promise<Buffer> {
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

export const LETTERHEAD_PAGE_1 = 'LETTERHEAD FIRST PAGE';
export const LETTERHEAD_PAGE_2 = 'LETTERHEAD FOLLOWING PAGES';

export async function cleanLetterhead(pages: 1 | 2 = 1): Promise<Buffer> {
  return save(
    await document(pages === 1 ? [LETTERHEAD_PAGE_1] : [LETTERHEAD_PAGE_1, LETTERHEAD_PAGE_2]),
  );
}

export async function javascriptLetterhead(): Promise<Buffer> {
  const doc = await document([LETTERHEAD_PAGE_1]);
  doc.catalog.set(
    PDFName.of('OpenAction'),
    doc.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert("x")') }),
  );
  return save(doc);
}

export async function launchLetterhead(): Promise<Buffer> {
  const doc = await document([LETTERHEAD_PAGE_1]);
  const page = doc.getPage(0);
  page.node.set(
    PDFName.of('AA'),
    doc.context.obj({ O: { S: 'Launch', F: PDFString.of('calc.exe') } }),
  );
  return save(doc);
}

export async function formLetterhead(): Promise<Buffer> {
  const doc = await document([LETTERHEAD_PAGE_1]);
  const field = doc.getForm().createTextField('iban');
  field.addToPage(doc.getPage(0), { x: 40, y: 400, width: 200, height: 20 });
  return save(doc);
}

export async function linkLetterhead(): Promise<Buffer> {
  const doc = await document([LETTERHEAD_PAGE_1]);
  const link = doc.context.register(
    doc.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [40, 700, 300, 720],
      A: { S: 'URI', URI: PDFString.of('https://phish.example/') },
    }),
  );
  doc.getPage(0).node.set(PDFName.of('Annots'), doc.context.obj([link]));
  return save(doc);
}

export async function embeddedFileLetterhead(): Promise<Buffer> {
  const doc = await document([LETTERHEAD_PAGE_1]);
  await doc.attach(Buffer.from('MZ payload'), 'invoice.exe', {
    mimeType: 'application/octet-stream',
  });
  return save(doc);
}

/** Nothing a reader would miss: an empty annotation list, an opening view and an empty form. */
export async function harmlessLetterhead(): Promise<Buffer> {
  const doc = await document([LETTERHEAD_PAGE_1]);
  const page = doc.getPage(0);
  page.node.set(PDFName.of('Annots'), doc.context.obj([]));
  doc.catalog.set(PDFName.of('OpenAction'), doc.context.obj([page.ref, 'Fit']));
  doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [] }));
  doc.catalog.set(PDFName.of('Names'), doc.context.obj({ Dests: { Names: [] } }));
  return save(doc);
}

/** A link that runs a script, a form field, and a comment with its window, each on page 2. */
export async function mixedLetterhead(): Promise<Buffer> {
  const doc = await document([LETTERHEAD_PAGE_1, LETTERHEAD_PAGE_2]);
  const Rect = [40, 700, 300, 720];
  doc.getPage(1).node.set(
    PDFName.of('Annots'),
    doc.context.obj([
      { Subtype: 'Link', Rect, A: { S: 'JavaScript', JS: PDFString.of('app.alert("x")') } },
      { Subtype: 'Widget', Rect },
      { Subtype: 'Text', Rect },
      { Subtype: 'Popup', Rect },
    ]),
  );
  return save(doc);
}

/** Annotations that are no dictionary, name a missing object or have no kind. */
export async function damagedAnnotationsLetterhead(): Promise<Buffer> {
  const doc = await document([LETTERHEAD_PAGE_1]);
  doc
    .getPage(0)
    .node.set(
      PDFName.of('Annots'),
      doc.context.obj([7, doc.context.nextRef(), { Rect: [0, 0, 1, 1], A: 5, AA: 5 }]),
    );
  return save(doc);
}

/** `annotations` links that all name one action dictionary of `events` page actions. */
export async function sharedActionsLetterhead(
  annotations: number,
  events: number,
): Promise<Buffer> {
  const doc = await document([LETTERHEAD_PAGE_1]);
  const { context } = doc;
  const jump = context.register(context.obj({ S: 'GoTo' }));
  const shared = context.obj({});
  for (let i = 0; i < events; i++) shared.set(PDFName.of(`E${String(i)}`), jump);
  const actions = context.register(shared);
  const links = Array.from({ length: annotations }, () =>
    context.obj({ Subtype: 'Link', AA: actions }),
  );
  doc.getPage(0).node.set(PDFName.of('Annots'), context.obj(links));
  return save(doc);
}

export async function threePageLetterhead(): Promise<Buffer> {
  return save(await document(['P1', 'P2', 'P3']));
}

export async function letterSizeLetterhead(): Promise<Buffer> {
  return save(await document([LETTERHEAD_PAGE_1], LETTER));
}

export async function truncatedLetterhead(): Promise<Buffer> {
  const clean = await cleanLetterhead();
  return clean.subarray(0, clean.length - 200);
}

/** A PDF with an /Encrypt dictionary in its trailer. */
export async function encryptedLetterhead(): Promise<Buffer> {
  const clean = (await cleanLetterhead()).toString('latin1');
  return Buffer.from(
    clean.replace('trailer\n<<', 'trailer\n<<\n/Encrypt << /Filter /Standard /V 1 /R 2 >>'),
    'latin1',
  );
}

/** A small file whose compressed object stream inflates past the 64 MB inspection budget. */
export function inflateBombLetterhead(): Buffer {
  const bomb = deflateSync(Buffer.alloc(70 * 1024 * 1024, 0x20), { level: 9 });
  const head = Buffer.from(
    '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
      '2 0 obj\n<< /Type /Pages /Count 1 /Kids [4 0 R] >>\nendobj\n' +
      `3 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter /FlateDecode /Length ${String(bomb.length)} >>\nstream\n`,
    'latin1',
  );
  const tail = Buffer.from(
    '\nendstream\nendobj\n4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
    'latin1',
  );
  return Buffer.concat([head, bomb, tail]);
}

/** One stream of a hand-written letterhead: its dictionary entries and its data. */
interface RawStream {
  dict: string;
  data: Buffer;
}

/**
 * A one-page A4 PDF written by hand, loadable by pdf-lib: the page draws the
 * given content streams (objects 5 and up). `before` is raw text placed ahead
 * of the stream objects.
 */
function rawLetterhead(streams: RawStream[], before = ''): Buffer {
  const refs = streams.map((_, i) => `${String(5 + i)} 0 R`).join(' ');
  const parts: Buffer[] = [
    Buffer.from(
      '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
        '2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n' +
        `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << >> /Contents [${refs}] >>\nendobj\n` +
        before,
      'latin1',
    ),
  ];
  streams.forEach((stream, i) => {
    parts.push(
      Buffer.from(
        `${String(5 + i)} 0 obj\n<< ${stream.dict} /Length ${String(stream.data.length)} >>\nstream\n`,
        'latin1',
      ),
      stream.data,
      Buffer.from('\nendstream\nendobj\n', 'latin1'),
    );
  });
  parts.push(Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1'));
  return Buffer.concat(parts);
}

const MB = 1024 * 1024;

/** Spaces (a valid, empty drawing) compressed with Flate. */
function spaces(megabytes: number): Buffer {
  return deflateSync(Buffer.alloc(megabytes * MB, 0x20), { level: 9 });
}

/** Page content streams of the given sizes in MB, each one Flate. */
export function contentBombLetterhead(sizesMb: number[]): Buffer {
  return rawLetterhead(sizesMb.map((mb) => ({ dict: '/Filter /FlateDecode', data: spaces(mb) })));
}

/** A content bomb behind an object whose string holds the word stream. */
export function hiddenContentBombLetterhead(): Buffer {
  return rawLetterhead(
    [{ dict: '/Filter /FlateDecode', data: spaces(40) }],
    '4 0 obj\n<< /Title (a >> stream of text) >>\nendobj\n',
  );
}

/** A compressed object stream typed and filtered through `#xx` escaped names. */
export function escapedObjectStreamLetterhead(): Buffer {
  const objects = Buffer.concat([Buffer.from('9 0 ', 'latin1'), Buffer.alloc(40 * MB, 0x20)]);
  return rawLetterhead([
    { dict: '/Filter /FlateDecode', data: deflateSync(Buffer.from('q Q', 'latin1')) },
    {
      dict: '/Type /Obj#53tm /N 1 /First 4 /Filter /Flate#44ecode',
      data: deflateSync(objects, { level: 9 }),
    },
  ]);
}

/** LZW codes (9 bits, most significant first): clear, each byte, end of data. */
function lzw(bytes: Buffer): Buffer {
  const codes = [256, ...bytes, 257];
  let bits = '';
  for (const code of codes) bits += code.toString(2).padStart(9, '0');
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
  const out = Buffer.alloc(bits.length / 8);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return out;
}

/** A page content stream encoded with LZW; `filter` is how the Filter entry is written. */
export function lzwLetterhead(filter = '/Filter /LZWDecode'): Buffer {
  return rawLetterhead([{ dict: filter, data: lzw(Buffer.from('q Q', 'latin1')) }]);
}

/** A page content stream compressed twice, with a chained filter array. */
export function chainedFilterLetterhead(): Buffer {
  return rawLetterhead([
    {
      dict: '/Filter [/FlateDecode /FlateDecode]',
      data: deflateSync(deflateSync(Buffer.from('q Q', 'latin1'))),
    },
  ]);
}

/** A Flate page content stream cut short, so it never inflates to its end. */
export function truncatedFlateLetterhead(): Buffer {
  const full = deflateSync(Buffer.alloc(MB, 0x20));
  return rawLetterhead([{ dict: '/Filter /FlateDecode', data: full.subarray(0, full.length - 8) }]);
}

export async function oversizedLetterhead(): Promise<Buffer> {
  const doc = await document([LETTERHEAD_PAGE_1]);
  // Incompressible noise in a metadata stream pushes the file past 2 MB.
  doc.catalog.set(PDFName.of('PieceInfo'), doc.context.stream(randomBytes(2 * 1024 * 1024 + 10)));
  return save(doc);
}

/** A letterhead a PDF/A-3b copy can carry: RGB vector graphics only, no font (OD-19). */
export async function pdfaLetterhead(pages: 1 | 2 = 2): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage(A4);
    page.drawRectangle({
      x: 0,
      y: A4[1] - 24,
      width: A4[0],
      height: 24,
      color: rgb(0.1, 0.3, 0.6),
    });
    page.drawRectangle({ x: 0, y: 0, width: A4[0], height: 12 + i * 6, color: rgb(0.8, 0.2, 0.1) });
  }
  return save(doc);
}

/** A letterhead in CMYK colour, which the sRGB output intent of a PDF/A copy does not cover. */
export async function cmykLetterhead(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc
    .addPage(A4)
    .drawRectangle({ x: 0, y: 0, width: A4[0], height: 30, color: cmyk(0, 0.5, 1, 0) });
  return save(doc);
}
