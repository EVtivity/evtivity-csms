// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';

/** An uploaded letterhead stays at least this long, so an editor can still save it. */
export const LETTERHEAD_PRUNE_AGE_HOURS = 24;

/**
 * Deletes letterhead assets older than LETTERHEAD_PRUNE_AGE_HOURS that no
 * template revision and no snapshot references (uploads an editor never
 * saved). The asset trigger allows the delete only for such rows, so a
 * revision saved meanwhile keeps its letterhead. Returns the deleted hashes.
 * Letterheads live only in the database: the quarantine upload is deleted at
 * confirm, so no stored object remains.
 */
export async function pruneUnreferencedLetterheads(sql: postgres.Sql): Promise<string[]> {
  const rows = await sql<{ sha256: string }[]>`
    DELETE FROM invoice_assets a
    WHERE a.kind = 'letterhead'
      AND a.created_at < now() - make_interval(hours => ${LETTERHEAD_PRUNE_AGE_HOURS})
      AND NOT EXISTS (
        SELECT 1 FROM invoice_template_revisions r WHERE r.letterhead_sha256 = a.sha256
      )
      AND NOT EXISTS (SELECT 1 FROM invoice_snapshots s WHERE s.logo_sha256 = a.sha256)
    RETURNING a.sha256
  `;
  return rows.map((r) => r.sha256);
}
