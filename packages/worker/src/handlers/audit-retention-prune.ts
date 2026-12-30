// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client, db, settings, AUDIT_TABLES } from '@evtivity/database';
import { eq } from 'drizzle-orm';
import type { Logger } from '@evtivity/lib';
import { effectiveRetentionDays } from '@evtivity/lib/data-retention';
import { pruneCertificateInstalls } from '@evtivity/services/certificate-install';
import { pruneOldRows } from '../lib/prune-old-rows.js';

// Daily cron: deletes audit rows older than `audit.retentionDays` from every
// table in AUDIT_TABLES plus the OCPP authorize-attempts log (which records
// every Authorize call and shares the same retention semantics). The
// retention setting is read fresh each run so operator changes take effect
// on the next schedule. A stored value from 1 to 29 days counts as 30 (the
// security history floor), also when it was written around the API. Finished certificate
// installations go after 400 days, whatever the setting says.
export async function auditRetentionPruneHandler(log: Logger): Promise<void> {
  const installs = await pruneCertificateInstalls(client);
  if (installs > 0) log.info({ installs }, 'audit-retention-prune: pruned certificate installs');

  const [row] = await db
    .select({ value: settings.value })
    .from(settings)
    .where(eq(settings.key, 'audit.retentionDays'))
    .limit(1);
  const retentionDays = effectiveRetentionDays('audit.retentionDays', row?.value);
  if (retentionDays <= 0) {
    log.info({ retentionDays }, 'audit-retention-prune: retention disabled, skipping');
    return;
  }

  // Every per-entity audit table is keyed by entity_type in AUDIT_TABLES.
  // We also prune authorize_attempts (anonymous OCPP authorize records;
  // not in AUDIT_TABLES because it isn't entity-scoped) on the same schedule.
  const tableNames = [
    ...Object.keys(AUDIT_TABLES).map((k) => `${k}_audit_log`),
    'authorize_attempts',
  ];

  let totalDeleted = 0;
  for (const tableName of tableNames) {
    const tableDeleted = await pruneOldRows({
      table: tableName,
      cutoffColumn: 'created_at',
      retentionDays,
      log,
    });
    totalDeleted += tableDeleted;
    if (tableDeleted > 0) {
      log.info({ tableName, deleted: tableDeleted }, 'audit-retention-prune: pruned audit rows');
    }
  }

  log.info({ retentionDays, totalDeleted }, 'audit-retention-prune complete');
}
