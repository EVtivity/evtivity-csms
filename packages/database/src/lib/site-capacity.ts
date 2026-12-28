// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * SQL text: what the power equipment of the site whose id `siteIdSql` names (a column reference
 * such as `sites.id`) can carry in kW, null without a panel.
 *
 * It sums what load management starts from: each rated service transformer that feeds a top-level
 * panel, and each top-level panel without one, every one less its safety margin
 * (`summarizeSiteCapacity`). A battery or solar array adds only while its reading is fresh, so it
 * is left out here.
 */
export function siteCapacityKwSql(siteIdSql: string): string {
  return `(
    SELECT sum(root.kw)::float8
    FROM (
      SELECT DISTINCT ON (coalesce(t.id, p.id))
        greatest(0, coalesce(t.max_continuous_kw - t.safety_margin_kw,
          p.max_continuous_kw - p.safety_margin_kw)) AS kw
      FROM panels p
      LEFT JOIN transformers t
        ON t.id = p.transformer_id AND t.kind = 'service' AND t.max_continuous_kw IS NOT NULL
      WHERE p.site_id = ${siteIdSql} AND p.parent_panel_id IS NULL
      ORDER BY coalesce(t.id, p.id)
    ) root
  )`;
}
