// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq } from 'drizzle-orm';
import { AppError } from '@evtivity/lib';
import { db, drivers, driverAuditLog, writeAudit } from '@evtivity/database';
import type { AuditActorInfo } from '../lib/audit-actor.js';

// The only writer of drivers.einvoice_opt_in: whether the driver's own
// invoices come with an e-invoice. The driver sets it in the portal settings.

interface Logger {
  warn: (obj: unknown, msg?: string) => void;
}

export interface DriverEInvoiceContext {
  actor: AuditActorInfo;
  log: Logger;
}

/**
 * Sets the driver's e-invoice opt-in under the driver row lock. Only a change
 * is written and audited (driver `updated`, before and after), so a repeated
 * request writes nothing.
 */
export async function setDriverEInvoiceOptIn(
  driverId: string,
  optIn: boolean,
  ctx: DriverEInvoiceContext,
): Promise<{ einvoiceOptIn: boolean }> {
  const before = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ einvoiceOptIn: drivers.einvoiceOptIn, erasedAt: drivers.erasedAt })
      .from(drivers)
      .where(eq(drivers.id, driverId))
      .for('update');
    if (row == null) throw new AppError('Driver not found', 404, 'DRIVER_NOT_FOUND');
    if (row.erasedAt != null) throw new AppError('The driver was erased', 409, 'DRIVER_ERASED');
    if (row.einvoiceOptIn !== optIn) {
      await tx
        .update(drivers)
        .set({ einvoiceOptIn: optIn, updatedAt: new Date() })
        .where(eq(drivers.id, driverId));
    }
    return row.einvoiceOptIn;
  });

  // After the commit: a failed audit insert inside the transaction would abort it.
  if (before !== optIn) {
    await writeAudit(
      { table: driverAuditLog, idColumn: 'driver_id' },
      {
        entityId: driverId,
        entityIdSnapshot: driverId,
        action: 'updated',
        ...ctx.actor,
        before: { einvoiceOptIn: before },
        after: { einvoiceOptIn: optIn },
      },
      db,
      ctx.log,
    );
  }
  return { einvoiceOptIn: optIn };
}
