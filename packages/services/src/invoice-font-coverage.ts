// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The characters a TrueType font draws, read from its `cmap` table: every
 * code point that maps to a glyph other than 0 (.notdef). Read from the font
 * file itself, so the coverage always matches the shipped files. Supports the
 * Unicode subtables of format 4 (BMP) and format 12 (full range), which every
 * invoice font has.
 */
export function fontCodePoints(font: Buffer): Set<number> {
  const cmap = tableOffset(font, 'cmap');
  if (cmap == null) throw new Error('The font has no cmap table');
  const subtables = font.readUInt16BE(cmap + 2);
  let best: { offset: number; rank: number } | null = null;
  for (let i = 0; i < subtables; i++) {
    const record = cmap + 4 + i * 8;
    const platform = font.readUInt16BE(record);
    const encoding = font.readUInt16BE(record + 2);
    const offset = cmap + font.readUInt32BE(record + 4);
    const format = font.readUInt16BE(offset);
    const rank = subtableRank(platform, encoding, format);
    if (rank > 0 && (best == null || rank > best.rank)) best = { offset, rank };
  }
  if (best == null) throw new Error('The font has no Unicode cmap subtable');
  return font.readUInt16BE(best.offset) === 12
    ? format12CodePoints(font, best.offset)
    : format4CodePoints(font, best.offset);
}

/** Higher is better: a full-range table before a BMP one; 0 for a table this reader skips. */
function subtableRank(platform: number, encoding: number, format: number): number {
  const unicode = platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10));
  if (!unicode) return 0;
  if (format === 12) return 2;
  if (format === 4) return 1;
  return 0;
}

function tableOffset(font: Buffer, tag: string): number | null {
  const tables = font.readUInt16BE(4);
  for (let i = 0; i < tables; i++) {
    const entry = 12 + i * 16;
    if (font.toString('latin1', entry, entry + 4) === tag) return font.readUInt32BE(entry + 8);
  }
  return null;
}

function format4CodePoints(font: Buffer, offset: number): Set<number> {
  const points = new Set<number>();
  const segments = font.readUInt16BE(offset + 6) / 2;
  const ends = offset + 14;
  const starts = ends + segments * 2 + 2;
  const deltas = starts + segments * 2;
  const rangeOffsets = deltas + segments * 2;
  for (let s = 0; s < segments; s++) {
    const end = font.readUInt16BE(ends + s * 2);
    const start = font.readUInt16BE(starts + s * 2);
    const delta = font.readInt16BE(deltas + s * 2);
    const rangeOffsetAt = rangeOffsets + s * 2;
    const rangeOffset = font.readUInt16BE(rangeOffsetAt);
    for (let code = start; code <= end && code !== 0xffff; code++) {
      let glyph: number;
      if (rangeOffset === 0) {
        glyph = (code + delta) & 0xffff;
      } else {
        const raw = font.readUInt16BE(rangeOffsetAt + rangeOffset + (code - start) * 2);
        glyph = raw === 0 ? 0 : (raw + delta) & 0xffff;
      }
      if (glyph !== 0) points.add(code);
    }
  }
  return points;
}

function format12CodePoints(font: Buffer, offset: number): Set<number> {
  const points = new Set<number>();
  const groups = font.readUInt32BE(offset + 12);
  for (let g = 0; g < groups; g++) {
    const group = offset + 16 + g * 12;
    const start = font.readUInt32BE(group);
    const end = font.readUInt32BE(group + 4);
    const firstGlyph = font.readUInt32BE(group + 8);
    for (let code = start; code <= end; code++) {
      if (firstGlyph + (code - start) !== 0) points.add(code);
    }
  }
  return points;
}

/** Characters pdfkit lays out instead of drawing (line breaks, tabs) and other control codes. */
function isControl(code: number): boolean {
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

/**
 * A text test true when every character of the text has a glyph in each of
 * the fonts (control characters do not print and always pass).
 */
export function fontCoverage(fonts: Buffer[]): (text: string) => boolean {
  const sets = fonts.map(fontCodePoints);
  return (text) => {
    for (const char of text) {
      const code = char.codePointAt(0) ?? 0;
      if (isControl(code)) continue;
      if (!sets.every((set) => set.has(code))) return false;
    }
    return true;
  };
}
