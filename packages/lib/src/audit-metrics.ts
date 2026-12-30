// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The audit notes this process could not store (`writeAudit`): counted here, a leaf module, so the
 * audit writer needs no metrics library and the metrics endpoints no database package.
 */

/** The counter on the metrics endpoints of the API and the worker, by audit table. */
export const AUDIT_NOTES_LOST_METRIC = 'audit_notes_lost_total';

const lost = new Map<string, number>();

/**
 * Lists the tables with 0 from the start: Prometheus sees no increase in a series whose first value
 * is 1, so the first lost note of a table would never show. `audit.ts` names them all.
 */
export function listAuditTables(tables: readonly string[]): void {
  for (const table of tables) countLostAuditNotes(table, 0);
}

export function countLostAuditNotes(table: string, count: number): void {
  lost.set(table, (lost.get(table) ?? 0) + count);
}

/** The lost notes since the process started, by audit table, also the tables that lost none. */
export function lostAuditNotes(): ReadonlyMap<string, number> {
  return lost;
}
