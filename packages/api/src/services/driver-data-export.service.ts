// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { db, driverAuditLog, writeAudit } from '@evtivity/database';
import type { ServiceLogger } from '@evtivity/lib';
import type { AuditActorInfo } from '../lib/audit-actor.js';
import { buildDriverDataExport, type DriverDataExport } from '../lib/driver-data-export.js';
import { sendSecurityNotice } from '../lib/security-notice.js';

/**
 * The driver's own data export, audited as driver.data_exported and announced
 * to the driver with the security notice. Null when the driver does not exist.
 */
export async function exportDriverData(
  driverId: string,
  actor: AuditActorInfo,
  log: ServiceLogger,
): Promise<DriverDataExport | null> {
  const data = await buildDriverDataExport(driverId);
  if (data == null) return null;
  await writeAudit(
    { table: driverAuditLog, idColumn: 'driver_id' },
    {
      entityId: driverId,
      entityIdSnapshot: driverId,
      action: 'data_exported',
      ...actor,
      before: null,
      after: {
        sessions: data.sessions.length,
        invoices: data.invoices.length,
        supportCases: data.supportCases.length,
        truncated: data.truncated,
      },
    },
    db,
    log,
  );
  // A stolen session gives no warning otherwise; the download still goes out if the email fails.
  sendSecurityNotice(
    { driverId },
    'security.DataExported',
    { occurredAt: new Date().toISOString() },
    log,
  );
  return data;
}
