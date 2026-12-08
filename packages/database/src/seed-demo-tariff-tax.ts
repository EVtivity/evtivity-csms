// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Demo tariffs without a tax rate made the invoice template editor warn on every
// language (an active tariff at 0 % asks for a zero-rate note). On a demo install
// the free and employee tariffs of the baseline pricing groups take the demo's
// standard rate, and the Tiefgarage Schlossberg tariffs the German VAT rate.
// A tariff changes only while it still holds the rate the seed wrote and no one
// edited it, so an operator's rate stays and a rerun writes nothing.

import type postgres from 'postgres';
import { writeAudit } from './lib/audit.js';
import { tariffAuditLog } from './schema/audit.js';
import { EM4_DEMO_TARIFFS, EM4_TAX_RATE } from './seed-demo-em4-tariffs.js';

/** The demo's standard tax rate, the one of the default Time-of-Day Standard group. */
export const DEMO_STANDARD_TAX_RATE = '0.0825';

/** The baseline tariffs that ship with a 0 % tax rate (migration 0001). */
export const DEMO_ZERO_RATE_BASELINE_TARIFFS: readonly string[] = [
  'trf_seed00000019',
  'trf_seed00000020',
  'trf_seed00000021',
  'trf_seed00000022',
  'trf_seed00000029',
];

export const DEMO_TARIFF_TAX_NOTE = 'Demo data: tariff tax rate';

interface TaxTarget {
  tariffId: string;
  taxRate: string;
}

export function demoTariffTaxTargets(): TaxTarget[] {
  return [
    ...DEMO_ZERO_RATE_BASELINE_TARIFFS.map((tariffId) => ({
      tariffId,
      taxRate: DEMO_STANDARD_TAX_RATE,
    })),
    ...EM4_DEMO_TARIFFS.map((t) => ({ tariffId: t.tariffId, taxRate: EM4_TAX_RATE })),
  ];
}

/** Sets the demo tax rates on untouched tariffs; returns how many tariffs it changed. */
export async function seedDemoTariffTaxRates(
  sql: postgres.Sql,
  actorUserId: string | null,
): Promise<number> {
  let changed = 0;
  for (const target of demoTariffTaxTargets()) {
    // Untouched: no audit row but the seed's own creation row.
    const rows = await sql<{ before: string | null }[]>`
      UPDATE tariffs t SET tax_rate = ${target.taxRate}, updated_at = now()
      FROM (SELECT id, tax_rate FROM tariffs WHERE id = ${target.tariffId} FOR UPDATE) old
      WHERE t.id = old.id
        AND (old.tax_rate IS NULL OR old.tax_rate = 0)
        AND NOT EXISTS (
          SELECT 1 FROM tariff_audit_log a
          WHERE a.tariff_id = t.id
            AND NOT (a.action = 'created' AND a.notes LIKE 'Demo data:%'))
      RETURNING old.tax_rate::text AS before`;
    const row = rows[0];
    if (row == null) continue;
    changed++;
    await writeAudit(
      { table: tariffAuditLog, idColumn: 'tariff_id' },
      {
        entityId: target.tariffId,
        entityIdSnapshot: target.tariffId,
        action: 'updated',
        actor: actorUserId != null ? 'operator' : 'system',
        actorUserId,
        before: { taxRate: row.before },
        after: { taxRate: target.taxRate },
        notes: DEMO_TARIFF_TAX_NOTE,
      },
    );
  }
  return changed;
}
