// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';

/** The tax ID the EVtivity demo company prints on its invoices (a placeholder US EIN). */
export const DEMO_SELLER_TAX = {
  taxNumber: '12-3456789',
  taxNumberLabel: 'EIN',
} as const;

/**
 * Gives the demo company its tax ID, so demo invoices carry one. Only while the install has
 * neither a VAT ID nor a tax number: an operator's value is never replaced. Returns the rows set.
 */
export async function seedDemoSellerTax(sql: postgres.Sql): Promise<number> {
  const rows = await sql`
    WITH empty AS (
      SELECT 1 FROM settings
      WHERE key IN ('company.vatId', 'company.taxNumber') AND value <> '""'::jsonb
      HAVING count(*) = 0
    ), wanted (key, value) AS (
      VALUES
        ('company.taxNumber', to_jsonb(${DEMO_SELLER_TAX.taxNumber}::text)),
        ('company.taxNumberLabel', to_jsonb(${DEMO_SELLER_TAX.taxNumberLabel}::text))
    )
    INSERT INTO settings (key, value)
    SELECT wanted.key, wanted.value FROM wanted, empty
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
      WHERE settings.value = '""'::jsonb
    RETURNING key
  `;
  return rows.length;
}
