// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { db } from '@evtivity/database';
import { createLogger } from '@evtivity/lib';
import { roleNamesOf } from '@evtivity/lib/ocpi-roles';
import { announceSyncLogChange } from '../lib/pubsub.js';

const logger = createLogger('ocpi-missing-roles');

/** The reason of the entry; the partner page words it. */
export const NO_APPROVED_ROLE = 'PARTNER_WITHOUT_APPROVED_ROLE';
const DAY_MS = 24 * 60 * 60_000;
/** When this process noted a partner last, so most pushes read nothing. */
const noted = new Map<string, number>();

/** Test hook. */
export function resetMissingRoleNotes(): void {
  noted.clear();
}

/**
 * Says in the sync log that a connected partner got nothing because the operator
 * approved no role for it: without a word the operator looks for the fault at
 * the partner. Once, and again only after the approved roles changed. Fail-open: the push was skipped anyway.
 */
export async function noteMissingRoles(
  partners: ReadonlyArray<{ id: string; status: string; approvedRoles: unknown }>,
): Promise<void> {
  const now = Date.now();
  for (const { id, status, approvedRoles } of partners) {
    if (status !== 'connected') continue;
    if (roleNamesOf(approvedRoles).length > 0) {
      noted.delete(id);
      continue;
    }
    if (now - (noted.get(id) ?? 0) < DAY_MS) continue;
    noted.set(id, now);
    try {
      const rows = await db.execute(sql`
        INSERT INTO ocpi_sync_log
          (partner_id, module, direction, action, status, objects_count, error_message)
        SELECT ${id}, 'credentials', 'push', 'push_skipped', 'failed', '0', ${NO_APPROVED_ROLE}
        WHERE EXISTS (
          SELECT 1 FROM ocpi_partner_endpoints
          WHERE partner_id = ${id} AND interface_role = 'RECEIVER' AND module <> 'credentials')
        AND NOT EXISTS (
          SELECT 1 FROM ocpi_sync_log l
          JOIN ocpi_partners p ON p.id = l.partner_id
          WHERE l.partner_id = ${id} AND l.action = 'push_skipped'
            AND l.created_at >= COALESCE(p.roles_approved_at, '-infinity'::timestamptz))
        RETURNING id
      `);
      if (rows.length > 0) announceSyncLogChange();
    } catch (err) {
      logger.warn({ err, partnerId: id }, 'Noting a skipped push failed');
    }
  }
}
