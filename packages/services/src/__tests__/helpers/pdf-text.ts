// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { inflateSync } from 'node:zlib';

interface PdfObject {
  dict: string;
  stream: Buffer | null;
}

/**
 * Every `N 0 obj` of an uncompressed-xref PDF with its dictionary and inflated
 * stream. A stream is read by its /Length, so compressed bytes that happen to
 * hold "endstream" or "endobj" do not cut it short.
 */
export function pdfObjects(pdf: Buffer): Map<number, PdfObject> {
  const raw = pdf.toString('latin1');
  const objects = new Map<number, PdfObject>();
  const objectRe = /(\d+) 0 obj\s*/g;
  for (let m = objectRe.exec(raw); m != null; m = objectRe.exec(raw)) {
    const start = m.index + m[0].length;
    const streamAt = /stream\r?\n/.exec(raw.slice(start));
    const endAt = raw.indexOf('\nendobj', start);
    let dict = raw.slice(start, endAt < 0 ? undefined : endAt);
    let stream: Buffer | null = null;
    const head = streamAt != null ? raw.slice(start, start + streamAt.index) : '';
    const length = /\/Length (\d+)(?! \d+ R)/.exec(head)?.[1];
    if (streamAt != null && length != null && (endAt < 0 || start + streamAt.index < endAt)) {
      dict = head;
      const dataStart = start + streamAt.index + streamAt[0].length;
      const data = Buffer.from(raw.slice(dataStart, dataStart + Number(length)), 'latin1');
      try {
        stream = inflateSync(data);
      } catch {
        // fail-open: an uncompressed stream is read as it is
        stream = data;
      }
      objectRe.lastIndex = raw.indexOf('endobj', dataStart + Number(length));
    } else if (endAt >= 0) {
      const s = /stream\r?\n([\s\S]*?)\r?\nendstream/.exec(dict);
      if (s != null) {
        const data = Buffer.from(s[1] ?? '', 'latin1');
        try {
          stream = inflateSync(data);
        } catch {
          // fail-open: an uncompressed stream is read as it is
          stream = data;
        }
        dict = dict.slice(0, s.index);
      }
      objectRe.lastIndex = endAt;
    }
    objects.set(Number(m[1]), { dict, stream });
  }
  return objects;
}

/** Glyph code to text, from a pdfkit ToUnicode CMap (`<start> <end> [<utf16> ...]`). */
export function parseToUnicode(cmap: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const range of cmap.matchAll(/<([0-9a-fA-F]{4})> <[0-9a-fA-F]{4}> \[([^\]]*)\]/g)) {
    let code = parseInt(range[1] ?? '0', 16);
    for (const entry of (range[2] ?? '').matchAll(/<([0-9a-fA-F ]+)>/g)) {
      const units = (entry[1] ?? '').split(' ').map((hex) => parseInt(hex, 16));
      map.set(code++, String.fromCharCode(...units));
    }
  }
  return map;
}

export interface PdfContent {
  /** The text drawn on the pages, in drawing order. */
  text: string;
  /** BaseFont names of the fonts the pages use. */
  fonts: string[];
  /** Characters drawn with the .notdef glyph (code 0 of an embedded subset). */
  missingGlyphs: string[];
  /** Each page's text drawing operations in order, one string per operation. */
  pages: string[][];
}

/**
 * Text drawn on pdfkit pages. Embedded fonts (Identity-H) are decoded through
 * their ToUnicode CMap; the standard fonts are WinAnsi bytes, decoded as latin1.
 * Pages are the page objects in /Kids order.
 */
export function pdfContent(pdf: Buffer): PdfContent {
  const objects = pdfObjects(pdf);
  const fontRefs = new Map<string, number>();
  for (const { dict } of objects.values()) {
    for (const ref of dict.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
      fontRefs.set(ref[1] ?? '', Number(ref[2]));
    }
  }
  const baseFonts = new Map<string, string>();
  const toUnicode = new Map<string, Map<number, string>>();
  for (const [id, objectId] of fontRefs) {
    const dict = objects.get(objectId)?.dict ?? '';
    baseFonts.set(id, /\/BaseFont \/(\S+)/.exec(dict)?.[1] ?? '');
    const cmapRef = /\/ToUnicode (\d+) 0 R/.exec(dict)?.[1];
    const cmap = cmapRef != null ? objects.get(Number(cmapRef))?.stream : null;
    if (cmap != null) toUnicode.set(id, parseToUnicode(cmap.toString('latin1')));
  }

  const missingGlyphs: string[] = [];
  const decodeOp = (font: string, hexes: string[]): string => {
    const cmap = toUnicode.get(font);
    let out = '';
    for (const hex of hexes) {
      if (cmap == null) {
        out += Buffer.from(hex, 'hex').toString('latin1');
        continue;
      }
      for (let i = 0; i < hex.length; i += 4) {
        const code = parseInt(hex.slice(i, i + 4), 16);
        const char = cmap.get(code) ?? '�';
        if (code === 0) missingGlyphs.push(char);
        out += char;
      }
    }
    return out;
  };

  const contentIds: number[] = [];
  const kids = [...objects.values()]
    .map((o) => /\/Type \/Pages[\s\S]*?\/Kids \[([^\]]*)\]/.exec(o.dict)?.[1])
    .find((k) => k != null);
  for (const ref of (kids ?? '').matchAll(/(\d+) 0 R/g)) {
    const page = objects.get(Number(ref[1]));
    const contents = /\/Contents (\d+) 0 R/.exec(page?.dict ?? '')?.[1];
    if (contents != null) contentIds.push(Number(contents));
  }

  const pages: string[][] = [];
  for (const id of contentIds) {
    const content = objects.get(id)?.stream?.toString('latin1') ?? '';
    const ops: string[] = [];
    let font = '';
    for (const token of content.matchAll(
      /\/(F\d+) [\d.]+ Tf|\[([^\]]*)\] TJ|<([0-9a-fA-F]*)> Tj/g,
    )) {
      if (token[1] != null) {
        font = token[1];
        continue;
      }
      const hexes =
        token[2] != null
          ? [...token[2].matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => h[1] ?? '')
          : [token[3] ?? ''];
      ops.push(decodeOp(font, hexes));
    }
    pages.push(ops);
  }
  return {
    text: pages.map((p) => p.join('')).join(''),
    fonts: [...new Set(baseFonts.values())].sort(),
    missingGlyphs,
    pages,
  };
}

export interface PdfTextRun {
  text: string;
  /** The text origin in PDF points, from the bottom left corner of the page. */
  x: number;
  y: number;
}

/** Each page's text drawing operations with the text matrix origin pdfkit set for them. */
export function pdfTextRuns(pdf: Buffer): PdfTextRun[][] {
  const { pages } = pdfContent(pdf);
  const objects = pdfObjects(pdf);
  const contentIds: number[] = [];
  const kids = [...objects.values()]
    .map((o) => /\/Type \/Pages[\s\S]*?\/Kids \[([^\]]*)\]/.exec(o.dict)?.[1])
    .find((k) => k != null);
  for (const ref of (kids ?? '').matchAll(/(\d+) 0 R/g)) {
    const page = objects.get(Number(ref[1]));
    const contents = /\/Contents (\d+) 0 R/.exec(page?.dict ?? '')?.[1];
    if (contents != null) contentIds.push(Number(contents));
  }
  return contentIds.map((id, pageIndex) => {
    const content = objects.get(id)?.stream?.toString('latin1') ?? '';
    const texts = pages[pageIndex] ?? [];
    const runs: PdfTextRun[] = [];
    let x = 0;
    let y = 0;
    for (const token of content.matchAll(
      /1 0 0 1 (-?[\d.]+) (-?[\d.]+) Tm|\[[^\]]*\] TJ|<[0-9a-fA-F]*> Tj/g,
    )) {
      if (token[1] != null) {
        x = Number(token[1]);
        y = Number(token[2]);
        continue;
      }
      runs.push({ text: texts[runs.length] ?? '', x, y });
    }
    return runs;
  });
}

export interface PdfTextStyle {
  text: string;
  /** BaseFont name of the font the text is drawn in. */
  font: string;
  size: number;
}

/** Each page's text drawing operations with the font and size they are drawn in. */
export function pdfTextStyles(pdf: Buffer): PdfTextStyle[][] {
  const { pages } = pdfContent(pdf);
  const objects = pdfObjects(pdf);
  const baseFonts = new Map<string, string>();
  for (const { dict } of objects.values()) {
    for (const ref of dict.matchAll(/\/(F\d+) (\d+) 0 R/g)) {
      const fontDict = objects.get(Number(ref[2]))?.dict ?? '';
      baseFonts.set(ref[1] ?? '', /\/BaseFont \/(\S+)/.exec(fontDict)?.[1] ?? '');
    }
  }
  const contentIds: number[] = [];
  const kids = [...objects.values()]
    .map((o) => /\/Type \/Pages[\s\S]*?\/Kids \[([^\]]*)\]/.exec(o.dict)?.[1])
    .find((k) => k != null);
  for (const ref of (kids ?? '').matchAll(/(\d+) 0 R/g)) {
    const page = objects.get(Number(ref[1]));
    const contents = /\/Contents (\d+) 0 R/.exec(page?.dict ?? '')?.[1];
    if (contents != null) contentIds.push(Number(contents));
  }
  return contentIds.map((id, pageIndex) => {
    const content = objects.get(id)?.stream?.toString('latin1') ?? '';
    const texts = pages[pageIndex] ?? [];
    const styles: PdfTextStyle[] = [];
    let font = '';
    let size = 0;
    for (const token of content.matchAll(/\/(F\d+) ([\d.]+) Tf|\[[^\]]*\] TJ|<[0-9a-fA-F]*> Tj/g)) {
      if (token[1] != null) {
        font = baseFonts.get(token[1]) ?? '';
        size = Number(token[2]);
        continue;
      }
      styles.push({ text: texts[styles.length] ?? '', font, size });
    }
    return styles;
  });
}
