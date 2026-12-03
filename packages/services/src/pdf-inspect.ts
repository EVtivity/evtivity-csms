// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { inflateRawSync } from 'node:zlib';

/** What inspectPdf found: the page count, or why the file is refused. */
export type PdfInspection =
  | { ok: true; pageCount: number }
  | { ok: false; reason: string; tooManyPages: boolean };

export interface PdfInspectOptions {
  /** Bytes all Flate streams of the file may inflate to, summed. */
  inflateBudgetBytes?: number;
  /**
   * Allow only streams with no filter, one FlateDecode or one DCTDecode, and
   * refuse a Flate stream that does not inflate cleanly.
   */
  strictFilters?: boolean;
}

/** Default inflate budget over every Flate stream of the file. */
export const PDF_INFLATE_BUDGET_BYTES = 64 * 1024 * 1024;
/** Streams inside inflated streams (object streams, chained Flate) are followed this deep. */
const MAX_STREAM_DEPTH = 4;

// A name ends at whitespace or a delimiter.
const NAME_END = String.raw`(?![^\s()<>[\]{}/%])`;
const PAGE_OBJECT = new RegExp(String.raw`\/Type\s*\/Page${NAME_END}`, 'g');
const ENCRYPT = new RegExp(String.raw`\/Encrypt${NAME_END}`);
const OBJECT_STREAM = new RegExp(String.raw`\/Type\s*\/ObjStm${NAME_END}`);
/** A /Filter key and its value: a name, an array, or anything else (a reference). */
const FILTER_ENTRY = new RegExp(
  String.raw`\/Filter${NAME_END}(?:\s|%[^\r\n]*)*(\/[^\s()<>[\]{}/%]*|\[[^\]]*\]?|[^\s/]*)`,
  'g',
);
const ALLOWED_FILTERS = new Set(['/FlateDecode', '/DCTDecode']);

/** Reasons the inspection refuses a file for its streams. */
export const PDF_OVER_BUDGET = 'PDF streams exceed the inflate budget';
export const PDF_UNSUPPORTED_FILTER = 'PDF uses an unsupported stream filter';
export const PDF_BAD_STREAM = 'PDF stream could not be read';

/** Decode `#xx` escapes the way PDF names are read, so escaped names match. */
export function decodePdfNames(text: string): string {
  return text.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
}

/** The zlib header checks pdf-lib makes before it inflates a Flate stream. */
function hasZlibHeader(data: Uint8Array): boolean {
  const cmf = data[0];
  const flg = data[1];
  if (cmf == null || flg == null) return false;
  return (cmf & 0x0f) === 0x08 && ((cmf << 8) + flg) % 31 === 0 && (flg & 0x20) === 0;
}

export type InflateOutcome =
  | { ok: true; data: Buffer }
  | { ok: false; overBudget: boolean; message: string };

/**
 * Inflate one Flate stream to at most `maxBytes`. The header is skipped and
 * the checksum not read, as pdf-lib does, so both see the same data.
 */
export function inflatePdfStream(data: Uint8Array, maxBytes: number): InflateOutcome {
  if (!hasZlibHeader(data)) return { ok: false, overBudget: false, message: 'bad zlib header' };
  if (maxBytes <= 0) return { ok: false, overBudget: true, message: PDF_OVER_BUDGET };
  try {
    return { ok: true, data: inflateRawSync(data.subarray(2), { maxOutputLength: maxBytes }) };
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    const overBudget = code === 'ERR_BUFFER_TOO_LARGE';
    return {
      ok: false,
      overBudget,
      message: overBudget ? PDF_OVER_BUDGET : err instanceof Error ? err.message : String(err),
    };
  }
}

/** True when a /Filter value is none, one FlateDecode or one DCTDecode. */
function allowedFilterValue(value: string): boolean {
  if (ALLOWED_FILTERS.has(value)) return true;
  if (!value.startsWith('[') || !value.endsWith(']')) return false;
  const inner = value.slice(1, -1).trim();
  return ALLOWED_FILTERS.has(inner);
}

interface ScanState {
  budget: number;
  pages: number;
  strict: boolean;
}

/** Refusal reason for the names in `text`, or null. */
function checkNames(text: string, state: ScanState, countPages: boolean): string | null {
  if (countPages) {
    if (ENCRYPT.test(text)) return 'PDF is encrypted';
    state.pages += text.match(PAGE_OBJECT)?.length ?? 0;
  }
  if (!state.strict) return null;
  for (const match of text.matchAll(FILTER_ENTRY)) {
    if (!allowedFilterValue(match[1] ?? '')) return PDF_UNSUPPORTED_FILTER;
  }
  return null;
}

/** Inflate a Flate stream against the budget, then scan what it holds. */
function inflateCounted(
  data: Uint8Array,
  depth: number,
  state: ScanState,
  objectStream: boolean,
): string | null {
  if (depth > MAX_STREAM_DEPTH) return state.strict ? PDF_BAD_STREAM : null;
  const inflated = inflatePdfStream(data, state.budget);
  if (!inflated.ok) {
    if (inflated.overBudget) return PDF_OVER_BUDGET;
    return state.strict || objectStream ? `${PDF_BAD_STREAM}: ${inflated.message}` : null;
  }
  state.budget -= inflated.data.length;
  // Chained Flate: the inflated data is itself a Flate stream.
  if (hasZlibHeader(inflated.data)) {
    const chained = inflateCounted(inflated.data, depth + 1, state, objectStream);
    if (chained != null) return chained;
  }
  return scanStreams(inflated.data, depth + 1, state, objectStream);
}

/**
 * Check the names in `bytes` and inflate every Flate stream in it. Every
 * `stream` keyword starts a candidate, even inside another candidate, so text
 * that only looks like a stream cannot hide the real one after it.
 */
function scanStreams(
  bytes: Buffer,
  depth: number,
  state: ScanState,
  countPages: boolean,
): string | null {
  const raw = bytes.toString('latin1');
  const named = checkNames(decodePdfNames(raw), state, countPages);
  if (named != null) return named;
  let pos = 0;
  for (;;) {
    const keyword = raw.indexOf('stream', pos);
    if (keyword < 0) return null;
    pos = keyword + 6;
    if (raw.slice(keyword - 3, keyword) === 'end') continue;
    let start = keyword + 6;
    if (raw[start] === ' ' && raw[start + 1] === '\r' && raw[start + 2] === '\n') start++;
    if (raw[start] === '\r') start++;
    if (raw[start] === '\n') start++;
    const end = raw.indexOf('endstream', start);
    if (end < 0) return null;
    const data = bytes.subarray(start, end);
    if (!hasZlibHeader(data)) continue;
    const objStart = raw.lastIndexOf(' obj', keyword);
    const dict = decodePdfNames(raw.slice(Math.max(objStart, keyword - 4096, 0), keyword));
    const refused = inflateCounted(data, depth, state, OBJECT_STREAM.test(dict));
    if (refused != null) return refused;
  }
}

/**
 * Inspect a PDF without rendering it: `%PDF-` header and `%%EOF` trailer,
 * no encryption dictionary, and a page count between 1 and `maxPages`.
 * Every Flate stream is inflated against one shared budget, so an inflate
 * bomb is refused; pages inside object streams (PDF 1.5) are counted.
 */
export function inspectPdf(
  bytes: Buffer,
  maxPages: number,
  options: PdfInspectOptions = {},
): PdfInspection {
  const raw = bytes.toString('latin1');
  if (!raw.startsWith('%PDF-')) return refused('missing PDF header');
  if (!raw.slice(-4096).includes('%%EOF')) return refused('PDF is truncated');

  const state: ScanState = {
    budget: options.inflateBudgetBytes ?? PDF_INFLATE_BUDGET_BYTES,
    pages: 0,
    strict: options.strictFilters === true,
  };
  const streams = scanStreams(bytes, 0, state, true);
  if (streams != null) return refused(streams);

  if (state.pages === 0) return refused('PDF has no readable pages');
  if (state.pages > maxPages) {
    return {
      ok: false,
      reason: `PDF has ${String(state.pages)} pages, the limit is ${String(maxPages)}`,
      tooManyPages: true,
    };
  }
  return { ok: true, pageCount: state.pages };
}

function refused(reason: string): PdfInspection {
  return { ok: false, reason, tooManyPages: false };
}
