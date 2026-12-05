// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { pruneInvoiceIssueAlerts } from '@evtivity/database';
import { retryMissingEInvoices } from '@evtivity/services/einvoice-store';
import type { Logger } from '@evtivity/lib';

// Daily cron: generates the e-invoices an issue decided on but could not store
// (a database or font failure, or a data problem under an earlier release), so
// none stays missing, then prunes the invoice issue alerts past their retention.
export async function einvoiceRetryHandler(log: Logger): Promise<void> {
  const { stored, failed, skipped } = await retryMissingEInvoices(500, log);
  let alertsPruned = 0;
  try {
    alertsPruned = await pruneInvoiceIssueAlerts();
  } catch (err: unknown) {
    log.warn({ err }, 'einvoice-retry: invoice issue alerts not pruned, the next run tries again');
  }
  log.info({ stored, failed, skipped, alertsPruned }, 'einvoice-retry: completed');
}
