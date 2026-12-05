// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { AppError, createLogger, generateId, isValidTimezone } from '@evtivity/lib';
import {
  DEFAULT_INVOICE_NUMBERING,
  invoiceNumberDateParts,
  invoiceNumberingProblems,
  invoiceNumberingSchema,
  invoiceNumberPeriod,
  invoiceNumberSeries,
  renderInvoiceNumber,
  seriesOverlap,
} from '@evtivity/lib/invoice-number-pattern';
import type {
  InvoiceNumbering,
  InvoiceNumberReset,
  InvoiceNumberSeriesKey,
} from '@evtivity/lib/invoice-number-pattern';
import type { db } from '../config.js';
import type { InvoiceKind } from '../schema/invoices.js';
import { raiseInvoiceIssueAlert } from './invoice-issue-alerts.js';
import { pgConstraintName, pgErrorCode, PG_UNIQUE_VIOLATION } from './pg-errors.js';
import { getSystemTimezone } from './system-settings.js';

const logger = createLogger('invoice-number');

/** What runs the number allocation: the invoice transaction. */
export type InvoiceNumberExecutor = Pick<typeof db, 'execute'>;

/** Held while a series is created or a template's numbering is checked, so neither misses the other. */
const SERIES_LOCK = 'evtivity:invoice-number-series';

export interface AllocatedInvoiceNumber {
  number: string;
  seriesId: string;
  period: string;
  value: number;
}

export interface InvoiceNumberOverlap {
  pattern: string;
  otherPattern: string;
  example: string;
}

export function invoiceNumberOverlapError(overlap: InvoiceNumberOverlap): AppError {
  return new AppError(
    `${overlap.example} could be issued by both ${overlap.pattern} and ${overlap.otherPattern}`,
    409,
    'INVOICE_NUMBER_PATTERN_OVERLAP',
  );
}

/**
 * The numbering a stored template document uses: today's when it has none,
 * null when it holds one today's rules refuse (that template cannot issue,
 * so it is never read as the default series).
 */
export function storedNumbering(raw: unknown): InvoiceNumbering | null {
  if (raw == null) return { ...DEFAULT_INVOICE_NUMBERING };
  const parsed = invoiceNumberingSchema.safeParse(raw);
  if (!parsed.success) return null;
  return invoiceNumberingProblems(parsed.data).length === 0 ? parsed.data : null;
}

/** INVOICE_NUMBERING_INVALID (409): the template's stored numbering breaks today's rules. */
export function invoiceNumberingInvalidError(problems: readonly string[]): AppError {
  return new AppError(
    `The invoice template's numbering is no longer valid (${problems.join(', ')}). Save the template with a valid numbering. No invoice was issued.`,
    409,
    'INVOICE_NUMBERING_INVALID',
  );
}

/** Takes the series lock until the caller's transaction ends. */
export async function lockInvoiceNumberSeries(tx: InvoiceNumberExecutor): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${SERIES_LOCK}))`);
}

/**
 * The first overlap of a candidate series with every series that ever issued
 * a number and the current numbering of every template (archived ones too,
 * an archived assigned template still issues), except `excludeTemplateId`.
 * The same series is no overlap: templates share it. Run under the series lock.
 */
export async function findInvoiceNumberOverlap(
  tx: InvoiceNumberExecutor,
  candidates: readonly InvoiceNumberSeriesKey[],
  excludeTemplateId: string | null = null,
): Promise<InvoiceNumberOverlap | null> {
  const seriesRows = (await tx.execute(
    sql`SELECT pattern, reset, start_at FROM invoice_number_series`,
  )) as unknown as { pattern: string; reset: InvoiceNumberReset; start_at: string | number }[];
  const templateRows = (await tx.execute(
    sql`SELECT r.document -> 'numbering' AS numbering
        FROM invoice_templates t
        JOIN invoice_template_revisions r ON r.id = t.current_revision_id
        WHERE ${excludeTemplateId}::text IS NULL OR t.id <> ${excludeTemplateId}`,
  )) as unknown as { numbering: unknown }[];
  const others: InvoiceNumberSeriesKey[] = seriesRows.map((row) => ({
    pattern: row.pattern,
    reset: row.reset,
    startAt: Number(row.start_at),
  }));
  for (const row of templateRows) {
    const numbering = storedNumbering(row.numbering);
    if (numbering == null) {
      logger.warn(
        { numbering: row.numbering },
        'A template numbering is invalid under the current rules and cannot issue; left out of the overlap check',
      );
      continue;
    }
    others.push(invoiceNumberSeries(numbering, 'invoice'));
    others.push(invoiceNumberSeries(numbering, 'credit_note'));
  }
  for (const candidate of candidates) {
    for (const other of others) {
      const example = seriesOverlap(candidate, other);
      if (example != null) {
        return { pattern: candidate.pattern, otherPattern: other.pattern, example };
      }
    }
  }
  return null;
}

async function findSeries(
  tx: InvoiceNumberExecutor,
  series: InvoiceNumberSeriesKey,
): Promise<string | null> {
  const [row] = (await tx.execute(
    sql`SELECT id FROM invoice_number_series
        WHERE pattern = ${series.pattern} AND reset = ${series.reset}
          AND start_at = ${series.startAt}`,
  )) as unknown as { id: string }[];
  return row?.id ?? null;
}

/**
 * The id of a series, created on its first number. A new series is checked
 * against every other series and template numbering under the series lock,
 * so it can never print a number another series prints
 * (INVOICE_NUMBER_PATTERN_OVERLAP, 409).
 */
async function seriesId(
  tx: InvoiceNumberExecutor,
  series: InvoiceNumberSeriesKey,
): Promise<string> {
  const found = await findSeries(tx, series);
  if (found != null) return found;
  await lockInvoiceNumberSeries(tx);
  const created = await findSeries(tx, series);
  if (created != null) return created;
  const overlap = await findInvoiceNumberOverlap(tx, [series]);
  if (overlap != null) {
    logger.error({ ...overlap }, 'Invoice number series overlaps another series, issue refused');
    raiseInvoiceIssueAlert({ kind: 'number_overlap', details: { ...overlap } });
    throw invoiceNumberOverlapError(overlap);
  }
  await tx.execute(
    sql`INSERT INTO invoice_number_series (id, pattern, reset, start_at)
        VALUES (${generateId('invoiceNumberSeries')}, ${series.pattern}, ${series.reset},
          ${series.startAt})
        ON CONFLICT DO NOTHING`,
  );
  const id = await findSeries(tx, series);
  if (id == null) throw new Error(`Invoice number series '${series.pattern}' was not created`);
  return id;
}

async function incrementCounter(
  tx: InvoiceNumberExecutor,
  id: string,
  period: string,
): Promise<number | null> {
  const [row] = (await tx.execute(
    sql`UPDATE invoice_number_counters SET value = value + 1
        WHERE series_id = ${id} AND period = ${period} RETURNING value`,
  )) as unknown as { value: string | number }[];
  return row == null ? null : Number(row.value);
}

async function numberingTimeZone(): Promise<string> {
  const timeZone = await getSystemTimezone();
  if (isValidTimezone(timeZone)) return timeZone;
  logger.warn({ timeZone }, 'Invalid system timezone, numbering the invoice in UTC');
  return 'UTC';
}

/**
 * The number the next document of a kind would get at `at`, without
 * allocating it (the editor preview): the counter of its series and period
 * plus one, or the start number when the series or period has none yet.
 */
export async function nextInvoiceNumber(
  tx: InvoiceNumberExecutor,
  input: { kind: InvoiceKind; numbering: InvoiceNumbering; at: Date },
): Promise<string> {
  const series = invoiceNumberSeries(input.numbering, input.kind);
  const parts = invoiceNumberDateParts(input.at, await numberingTimeZone());
  const period = invoiceNumberPeriod(series.reset, parts);
  const id = await findSeries(tx, series);
  let value = series.startAt;
  if (id != null) {
    const [row] = (await tx.execute(
      sql`SELECT value FROM invoice_number_counters WHERE series_id = ${id} AND period = ${period}`,
    )) as unknown as { value: string | number }[];
    if (row != null) value = Number(row.value) + 1;
  }
  return renderInvoiceNumber(series.pattern, parts, value);
}

/**
 * Allocates the next number of a document kind inside the caller's
 * transaction, from the series of the template's numbering and the period of
 * issuedAt in the system timezone. The counter row of the series and period
 * is incremented in the transaction: it stays locked until the commit, so
 * concurrent documents of a series are numbered one after the other, and a
 * rollback gives the number back. Numbers have no gaps (GoBD), which a
 * sequence cannot guarantee: nextval is never rolled back. A new period's
 * counter starts at the series' start number.
 */
export async function allocateInvoiceNumber(
  tx: InvoiceNumberExecutor,
  input: {
    kind: InvoiceKind;
    numbering: InvoiceNumbering;
    issuedAt: Date;
    templateRevisionId?: string | null;
  },
): Promise<AllocatedInvoiceNumber> {
  // A numbering saved under earlier rules is refused, never issued as another series.
  const problems = invoiceNumberingProblems(input.numbering);
  if (problems.length > 0) {
    logger.error(
      { templateRevisionId: input.templateRevisionId ?? null, problems },
      'Invoice template numbering is invalid under the current rules, issue refused',
    );
    raiseInvoiceIssueAlert({
      kind: 'numbering_invalid',
      templateRevisionId: input.templateRevisionId ?? null,
      details: { problems },
    });
    throw invoiceNumberingInvalidError(problems);
  }
  const series = invoiceNumberSeries(input.numbering, input.kind);
  const parts = invoiceNumberDateParts(input.issuedAt, await numberingTimeZone());
  const period = invoiceNumberPeriod(series.reset, parts);
  const id = await seriesId(tx, series);
  let value = await incrementCounter(tx, id, period);
  if (value == null) {
    await tx.execute(
      sql`INSERT INTO invoice_number_counters (name, value, series_id, period)
          VALUES (${`${id}/${period}`}, ${series.startAt - 1}, ${id}, ${period})
          ON CONFLICT DO NOTHING`,
    );
    value = await incrementCounter(tx, id, period);
  }
  if (value == null) throw new Error(`Invoice number counter '${id}/${period}' is missing`);
  return { number: renderInvoiceNumber(series.pattern, parts, value), seriesId: id, period, value };
}

/**
 * INVOICE_NUMBER_TAKEN (409) when an insert failed because its number exists
 * (two series that overlap, which the checks refuse), else null. The issue
 * fails and rolls back, so the number goes back to its counter.
 */
export function invoiceNumberTakenError(err: unknown, invoiceNumber: string): AppError | null {
  if (pgErrorCode(err) !== PG_UNIQUE_VIOLATION) return null;
  if (pgConstraintName(err) !== 'invoices_invoice_number_unique') return null;
  logger.error({ invoiceNumber }, 'Invoice number already issued, issue refused');
  raiseInvoiceIssueAlert({ kind: 'number_taken', invoiceNumber });
  return new AppError(
    `The invoice number ${invoiceNumber} is already issued`,
    409,
    'INVOICE_NUMBER_TAKEN',
  );
}
