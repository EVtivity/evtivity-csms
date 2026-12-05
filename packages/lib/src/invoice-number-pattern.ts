// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { isValidTimezone } from './timezone.js';

/**
 * Invoice number patterns: literal text with the tokens {YYYY}, {YY}, {MM},
 * {DD} and one {SEQ} or {SEQ:n} (the counter, zero-padded to at least n
 * digits). A pattern, its counter reset and its start number form a number
 * series. `patternOverlap` decides whether two patterns can print the same
 * number. Browser-safe (`@evtivity/lib/invoice-number-pattern`).
 */

export const INVOICE_NUMBER_RESETS = ['never', 'yearly', 'monthly'] as const;
export type InvoiceNumberReset = (typeof INVOICE_NUMBER_RESETS)[number];

/** The `invoices.invoice_number` column width. */
export const INVOICE_NUMBER_MAX_LENGTH = 50;
export const INVOICE_NUMBER_PATTERN_MAX_LENGTH = 100;
export const INVOICE_NUMBER_START_MAX = 999_999_999;
/** The widest counter value a length check assumes, in digits. */
export const INVOICE_NUMBER_SEQUENCE_WIDEST = 10;

export const invoiceNumberingSchema = z
  .object({
    invoicePattern: z.string().max(INVOICE_NUMBER_PATTERN_MAX_LENGTH),
    creditNotePattern: z.string().max(INVOICE_NUMBER_PATTERN_MAX_LENGTH),
    reset: z.enum(INVOICE_NUMBER_RESETS),
    startAt: z.number().int().min(1).max(INVOICE_NUMBER_START_MAX),
  })
  .strict();

export type InvoiceNumbering = z.infer<typeof invoiceNumberingSchema>;

/** Today's numbering: INV and CN, year and month, a 4-digit counter that never resets. */
export const DEFAULT_INVOICE_NUMBERING: Readonly<InvoiceNumbering> = {
  invoicePattern: 'INV-{YYYY}{MM}-{SEQ:4}',
  creditNotePattern: 'CN-{YYYY}{MM}-{SEQ:4}',
  reset: 'never',
  startAt: 1,
};

/** The document kinds that draw numbers. */
export type InvoiceNumberKind = 'invoice' | 'credit_note';

/** One number series: a normalized pattern, its reset and its start number. */
export interface InvoiceNumberSeriesKey {
  pattern: string;
  reset: InvoiceNumberReset;
  startAt: number;
}

export type InvoiceNumberPatternProblem =
  | 'empty'
  | 'invalid_character'
  | 'unknown_token'
  | 'sequence_missing'
  | 'sequence_repeated'
  | 'too_long'
  | 'reset_needs_year'
  | 'reset_needs_month';

type Token =
  | { kind: 'literal'; text: string }
  | { kind: 'year4' | 'year2' | 'month' | 'day' }
  | { kind: 'seq'; width: number };

const LITERAL = /^[A-Za-z0-9_./-]$/;
const FIXED_TOKENS: Record<string, Token> = {
  YYYY: { kind: 'year4' },
  YY: { kind: 'year2' },
  MM: { kind: 'month' },
  DD: { kind: 'day' },
};
const TOKEN_WIDTH = { year4: 4, year2: 2, month: 2, day: 2 } as const;

function tokenize(pattern: string): Token[] | InvoiceNumberPatternProblem {
  const tokens: Token[] = [];
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern.charAt(i);
    if (ch === '{') {
      const close = pattern.indexOf('}', i);
      if (close < 0) return 'unknown_token';
      const name = pattern.slice(i + 1, close);
      const fixed = FIXED_TOKENS[name];
      const seq = /^SEQ(?::([1-9]|10))?$/.exec(name);
      if (fixed != null) tokens.push(fixed);
      else if (seq != null) tokens.push({ kind: 'seq', width: Number(seq[1] ?? '1') });
      else return 'unknown_token';
      i = close + 1;
    } else {
      if (!LITERAL.test(ch)) return 'invalid_character';
      const last = tokens.at(-1);
      if (last?.kind === 'literal') last.text += ch;
      else tokens.push({ kind: 'literal', text: ch });
      i += 1;
    }
  }
  return tokens;
}

function tokenSource(token: Token): string {
  switch (token.kind) {
    case 'literal':
      return token.text;
    case 'year4':
      return '{YYYY}';
    case 'year2':
      return '{YY}';
    case 'month':
      return '{MM}';
    case 'day':
      return '{DD}';
    case 'seq':
      return `{SEQ:${String(token.width)}}`;
  }
}

function widestLength(tokens: readonly Token[]): number {
  return tokens.reduce((sum, token) => {
    if (token.kind === 'literal') return sum + token.text.length;
    if (token.kind === 'seq') return sum + Math.max(token.width, INVOICE_NUMBER_SEQUENCE_WIDEST);
    return sum + TOKEN_WIDTH[token.kind];
  }, 0);
}

/** The problems of a pattern under a reset; empty when it is valid. */
export function invoiceNumberPatternProblems(
  pattern: string,
  reset: InvoiceNumberReset,
): InvoiceNumberPatternProblem[] {
  if (pattern === '') return ['empty'];
  const tokens = tokenize(pattern);
  if (typeof tokens === 'string') return [tokens];
  const problems: InvoiceNumberPatternProblem[] = [];
  const sequences = tokens.filter((t) => t.kind === 'seq').length;
  if (sequences === 0) problems.push('sequence_missing');
  if (sequences > 1) problems.push('sequence_repeated');
  if (widestLength(tokens) > INVOICE_NUMBER_MAX_LENGTH) problems.push('too_long');
  const hasYear = tokens.some((t) => t.kind === 'year4' || t.kind === 'year2');
  if (reset !== 'never' && !hasYear) problems.push('reset_needs_year');
  if (reset === 'monthly' && !tokens.some((t) => t.kind === 'month')) {
    problems.push('reset_needs_month');
  }
  return problems;
}

function validTokens(pattern: string): Token[] {
  const tokens = tokenize(pattern);
  const problems = invoiceNumberPatternProblems(pattern, 'never');
  if (typeof tokens === 'string' || problems.length > 0) {
    throw new Error(`Invalid invoice number pattern: ${problems.join(', ')}`);
  }
  return tokens;
}

/** The tokens of a pattern whose syntax is valid; it may lack its sequence. */
function syntaxTokens(pattern: string): Token[] {
  const tokens = tokenize(pattern);
  if (typeof tokens === 'string') throw new Error(`Invalid invoice number pattern: ${tokens}`);
  return tokens;
}

/** The pattern in its one written form ({SEQ} as {SEQ:1}), or null when it has a problem. */
export function normalizeInvoiceNumberPattern(pattern: string): string | null {
  if (invoiceNumberPatternProblems(pattern, 'never').length > 0) return null;
  return validTokens(pattern).map(tokenSource).join('');
}

/**
 * The problems of a numbering, each as `numbering_<problem>:<field>` (a start
 * number that is no whole number from 1 to 999,999,999 is
 * `numbering_start_invalid:startAt`), and `numbering_patterns_overlap` when
 * the two patterns are different series that can print the same number.
 */
export function invoiceNumberingProblems(numbering: InvoiceNumbering): string[] {
  const problems = [
    ...invoiceNumberPatternProblems(numbering.invoicePattern, numbering.reset).map(
      (p) => `numbering_${p}:invoicePattern`,
    ),
    ...invoiceNumberPatternProblems(numbering.creditNotePattern, numbering.reset).map(
      (p) => `numbering_${p}:creditNotePattern`,
    ),
  ];
  const start = numbering.startAt;
  if (!Number.isInteger(start) || start < 1 || start > INVOICE_NUMBER_START_MAX) {
    problems.push('numbering_start_invalid:startAt');
  }
  if (problems.length > 0) return problems;
  const overlap = seriesOverlap(
    invoiceNumberSeries(numbering, 'invoice'),
    invoiceNumberSeries(numbering, 'credit_note'),
  );
  return overlap == null ? [] : ['numbering_patterns_overlap'];
}

/** The series a numbering issues a kind from. Throws for an invalid pattern. */
export function invoiceNumberSeries(
  numbering: InvoiceNumbering,
  kind: InvoiceNumberKind,
): InvoiceNumberSeriesKey {
  const source = kind === 'invoice' ? numbering.invoicePattern : numbering.creditNotePattern;
  return {
    pattern: validTokens(source).map(tokenSource).join(''),
    reset: numbering.reset,
    startAt: numbering.startAt,
  };
}

export interface InvoiceNumberDateParts {
  year: string;
  month: string;
  day: string;
}

/** The year, month and day of a time in a timezone (UTC when the zone is invalid). */
export function invoiceNumberDateParts(at: Date, timeZone: string): InvoiceNumberDateParts {
  const zone = isValidTimezone(timeZone) ? timeZone : 'UTC';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const part = (type: string, fallback: string): string =>
    parts.find((p) => p.type === type)?.value ?? fallback;
  return {
    year: part('year', String(at.getUTCFullYear())).padStart(4, '0'),
    month: part('month', String(at.getUTCMonth() + 1).padStart(2, '0')),
    day: part('day', String(at.getUTCDate()).padStart(2, '0')),
  };
}

/** The counter period of a reset: '' (one counter), the year, or the year and month. */
export function invoiceNumberPeriod(
  reset: InvoiceNumberReset,
  parts: InvoiceNumberDateParts,
): string {
  if (reset === 'yearly') return parts.year;
  if (reset === 'monthly') return `${parts.year}-${parts.month}`;
  return '';
}

/** The number a pattern prints for a counter value on a date. Throws for an invalid pattern. */
export function renderInvoiceNumber(
  pattern: string,
  parts: InvoiceNumberDateParts,
  value: number,
): string {
  return renderTokens(validTokens(pattern), parts, value);
}

function renderTokens(
  tokens: readonly Token[],
  parts: InvoiceNumberDateParts,
  value: number,
): string {
  return tokens
    .map((token) => {
      switch (token.kind) {
        case 'literal':
          return token.text;
        case 'year4':
          return parts.year;
        case 'year2':
          return parts.year.slice(-2);
        case 'month':
          return parts.month;
        case 'day':
          return parts.day;
        case 'seq':
          return String(value).padStart(token.width, '0');
      }
    })
    .join('');
}

// The numbers a pattern can print, as a small automaton over case-folded text.

const DIGITS = '0123456789';
const NONZERO = '123456789';

interface Edge {
  /** The characters this step reads, letters in lower case. */
  chars: string;
  to: number;
  /** A literal letter as the pattern writes it, for examples. */
  show?: string;
}

interface Automaton {
  edges: Edge[][];
  empty: number[][];
  start: number;
  accept: number;
}

function buildAutomaton(tokens: readonly Token[]): Automaton {
  const edges: Edge[][] = [];
  const empty: number[][] = [];
  const state = (): number => {
    edges.push([]);
    empty.push([]);
    return edges.length - 1;
  };
  const edge = (from: number, chars: string, to: number, show?: string): void => {
    edges[from]?.push(show == null ? { chars, to } : { chars, to, show });
  };
  const chain = (from: number, sets: readonly string[]): number =>
    sets.reduce((at, chars) => {
      const next = state();
      edge(at, chars, next);
      return next;
    }, from);
  const union = (from: number, branches: readonly (readonly string[])[]): number => {
    const end = state();
    for (const sets of branches) empty[chain(from, sets)]?.push(end);
    return end;
  };
  const sequence = (from: number, width: number): number => {
    const end = state();
    // Exactly `width` digits, not all zero.
    let zeros = from;
    let some: number | null = null;
    for (let i = 0; i < width; i++) {
      const nextZeros = state();
      const nextSome = state();
      edge(zeros, '0', nextZeros);
      edge(zeros, NONZERO, nextSome);
      if (some != null) edge(some, DIGITS, nextSome);
      zeros = nextZeros;
      some = nextSome;
    }
    if (some != null) empty[some]?.push(end);
    // Wider than the padding: no leading zero.
    let wide = chain(from, [NONZERO]);
    for (let i = 0; i < width; i++) wide = chain(wide, [DIGITS]);
    edge(wide, DIGITS, wide);
    empty[wide]?.push(end);
    return end;
  };

  const start = state();
  let at = start;
  for (const token of tokens) {
    switch (token.kind) {
      case 'literal':
        for (const ch of token.text) {
          const next = state();
          edge(at, ch.toLowerCase(), next, ch);
          at = next;
        }
        break;
      case 'year4':
        at = chain(at, [DIGITS, DIGITS, DIGITS, DIGITS]);
        break;
      case 'year2':
        at = chain(at, [DIGITS, DIGITS]);
        break;
      case 'month':
        at = union(at, [
          ['0', NONZERO],
          ['1', '012'],
        ]);
        break;
      case 'day':
        at = union(at, [
          ['0', NONZERO],
          ['12', DIGITS],
          ['3', '01'],
        ]);
        break;
      case 'seq':
        at = sequence(at, token.width);
        break;
    }
  }
  return { edges, empty, start, accept: at };
}

function closure(automaton: Automaton, states: Iterable<number>): Set<number> {
  const out = new Set(states);
  const stack = [...out];
  for (let s = stack.pop(); s != null; s = stack.pop()) {
    for (const next of automaton.empty[s] ?? []) {
      if (!out.has(next)) {
        out.add(next);
        stack.push(next);
      }
    }
  }
  return out;
}

function accepts(automaton: Automaton, text: string): boolean {
  let current = closure(automaton, [automaton.start]);
  for (const ch of text.toLowerCase()) {
    const next: number[] = [];
    for (const s of current) {
      for (const e of automaton.edges[s] ?? []) if (e.chars.includes(ch)) next.push(e.to);
    }
    if (next.length === 0) return false;
    current = closure(automaton, next);
  }
  return current.has(automaton.accept);
}

/** The shortest text both automatons accept, literals as the first one writes them, or null. */
function shortestCommon(a: Automaton, b: Automaton): string | null {
  const seen = new Set<string>();
  let level: { p: number; q: number; text: string }[] = [];
  const visit = (pStates: Iterable<number>, qStates: Iterable<number>, text: string): void => {
    const qs = [...closure(b, qStates)];
    for (const p of closure(a, pStates)) {
      for (const q of qs) {
        const key = `${String(p)},${String(q)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        level.push({ p, q, text });
      }
    }
  };
  visit([a.start], [b.start], '');
  // Breadth first over pairs of states: the first accepted pair has the shortest text.
  while (level.length > 0) {
    const found = level.find(({ p, q }) => p === a.accept && q === b.accept);
    if (found != null) return found.text;
    const current = level;
    level = [];
    for (const { p, q, text } of current) {
      for (const ea of a.edges[p] ?? []) {
        for (const eb of b.edges[q] ?? []) {
          const ch = Array.from(ea.chars).find((c) => eb.chars.includes(c));
          if (ch != null) visit([ea.to], [eb.to], text + (ea.show ?? ch));
        }
      }
    }
  }
  return null;
}

const EXAMPLE_VALUES = [1, 10, 100, 1_000, 10_000, 100_000, 1_000_000, 10_000_000, 100_000_000];

/**
 * A number both patterns can print (letters folded), or null when none
 * exists. The example prefers a number one of them prints on `at` (default
 * now, UTC) at a small counter value, else the shortest common text. A
 * pattern without a sequence is one fixed text per date. Throws for a pattern
 * with a syntax problem.
 */
export function patternOverlap(a: string, b: string, at: Date = new Date()): string | null {
  const tokensA = syntaxTokens(a);
  const tokensB = syntaxTokens(b);
  const automatonA = buildAutomaton(tokensA);
  const automatonB = buildAutomaton(tokensB);
  const parts = invoiceNumberDateParts(at, 'UTC');
  for (const value of EXAMPLE_VALUES) {
    const text = renderTokens(tokensA, parts, value);
    if (accepts(automatonB, text)) return text;
  }
  for (const value of EXAMPLE_VALUES) {
    const text = renderTokens(tokensB, parts, value);
    if (accepts(automatonA, text)) return text;
  }
  return shortestCommon(automatonA, automatonB);
}

/**
 * A number two series can both print, or null. Templates with the same series
 * share its counter, so the same series is no overlap; the same pattern with
 * another reset or start number is one.
 */
export function seriesOverlap(
  a: InvoiceNumberSeriesKey,
  b: InvoiceNumberSeriesKey,
  at?: Date,
): string | null {
  if (a.pattern === b.pattern && a.reset === b.reset && a.startAt === b.startAt) return null;
  return patternOverlap(a.pattern, b.pattern, at);
}
