// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { lt, sql } from 'drizzle-orm';
import { createLogger } from '@evtivity/lib';
import { db } from '../config.js';
import { invoiceIssueAlerts } from '../schema/invoices.js';
import type { InvoiceIssueAlertKind } from '../schema/invoices.js';

const logger = createLogger('invoice-issue-alerts');

/** How long a recorded issue problem is kept. */
export const INVOICE_ISSUE_ALERT_RETENTION_DAYS = 30;

export interface InvoiceIssueAlertInput {
  kind: InvoiceIssueAlertKind;
  invoiceNumber?: string | null;
  templateRevisionId?: string | null;
  details?: Record<string, unknown>;
}

/**
 * Records an invoice issue problem on its own pooled connection, never the
 * issue transaction, so a refused issue's rollback keeps the row. Fail-open:
 * the issue has already logged the problem, the row only feeds the alert.
 */
export async function recordInvoiceIssueAlert(input: InvoiceIssueAlertInput): Promise<void> {
  try {
    await db.insert(invoiceIssueAlerts).values({
      kind: input.kind,
      invoiceNumber: input.invoiceNumber ?? null,
      templateRevisionId: input.templateRevisionId ?? null,
      details: input.details ?? {},
    });
  } catch (err: unknown) {
    logger.warn(
      { err, kind: input.kind, invoiceNumber: input.invoiceNumber ?? null },
      'Invoice issue alert not recorded, the error log stays the only signal',
    );
  }
}

/** Starts recordInvoiceIssueAlert without waiting; it never rejects. */
export function raiseInvoiceIssueAlert(input: InvoiceIssueAlertInput): void {
  void recordInvoiceIssueAlert(input);
}

/** Problems recorded since `since`, per kind (every kind present, 0 when none). */
export async function countInvoiceIssueAlertsSince(
  since: Date,
): Promise<Record<InvoiceIssueAlertKind, number>> {
  const rows = await db
    .select({ kind: invoiceIssueAlerts.kind, count: sql<number>`count(*)::int` })
    .from(invoiceIssueAlerts)
    .where(sql`${invoiceIssueAlerts.createdAt} >= ${since}`)
    .groupBy(invoiceIssueAlerts.kind);
  const counts: Record<InvoiceIssueAlertKind, number> = {
    rules_missing: 0,
    exemption_note_missing: 0,
    number_overlap: 0,
    number_taken: 0,
    numbering_invalid: 0,
    reverse_charge_not_applied: 0,
  };
  for (const row of rows) counts[row.kind] = row.count;
  return counts;
}

/** Deletes problems older than the retention; returns how many. */
export async function pruneInvoiceIssueAlerts(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - INVOICE_ISSUE_ALERT_RETENTION_DAYS * 86_400_000);
  const deleted = await db
    .delete(invoiceIssueAlerts)
    .where(lt(invoiceIssueAlerts.createdAt, cutoff))
    .returning({ id: invoiceIssueAlerts.id });
  return deleted.length;
}
