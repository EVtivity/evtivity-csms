// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { announceCsmsEvent } from '@evtivity/lib/csms-event-announcer';

/*
 * Refresh notices of the invoice lists and the payment ledger for the operator
 * dashboard (csms_events). Ids only, no amount, number or recipient; both reach
 * all-site users only (the list routes refuse site-restricted users). Inside a
 * transaction the notice waits for its commit and is dropped on a rollback.
 */

/** An invoice or credit note row changed (invoices:read): every invoice list and tab. */
export function announceInvoiceChange(): void {
  announceCsmsEvent('invoice.changed', { eventType: 'invoice.changed' });
}

/** A received payment or allocation changed (payments:read): the Payments page and invoice payments. */
export function announceLedgerChange(): void {
  announceCsmsEvent('ledger.changed', { eventType: 'ledger.changed' });
}
