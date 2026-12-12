// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { backfillPaidInvoiceLedger } from '@evtivity/services/invoice-payment.service';
import type { Logger } from '@evtivity/lib';

// Daily cron, first run right after the upgrade: gives a paid invoice without a ledger
// row its payment and allocation, so one marked paid by a pod of the previous release
// during the rolling upgrade still counts in Received and the Payments list.
export async function invoiceLedgerBackfillHandler(log: Logger): Promise<void> {
  const covered = await backfillPaidInvoiceLedger();
  if (covered > 0) {
    log.warn({ covered }, 'invoice-ledger-backfill: paid invoices without a ledger row covered');
  }
  log.info({ covered }, 'invoice-ledger-backfill: completed');
}
