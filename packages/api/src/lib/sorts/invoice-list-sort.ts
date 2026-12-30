// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { desc } from 'drizzle-orm';
import {
  invoices,
  invoiceDriverOrFleetNameSql,
  invoiceOutstandingCentsSql,
  invoicePaymentMethodSql,
  invoicePaymentStateSql,
  invoiceRecipientNameSql,
} from '@evtivity/database';
import { defineListSort } from '../list-sort.js';

/** The sortable columns of `GET /v1/invoices` (`api/routes.md`, "List sorting"). */
export const invoiceListSort = defineListSort(
  {
    invoiceNumber: invoices.invoiceNumber,
    kind: invoices.kind,
    status: invoices.status,
    issuedAt: invoices.issuedAt,
    recipientName: invoiceRecipientNameSql,
    driverOrFleetName: invoiceDriverOrFleetNameSql,
    periodStart: invoices.periodStart,
    subtotal: invoices.subtotalCents,
    tax: invoices.taxCents,
    total: invoices.totalCents,
    outstanding: invoiceOutstandingCentsSql(),
    paymentState: invoicePaymentStateSql(),
    paymentMethod: invoicePaymentMethodSql(),
    dueAt: invoices.dueAt,
  },
  {
    tieBreaker: invoices.id,
    // The date the list shows, drafts first.
    defaultOrder: [desc(invoices.issuedAt), desc(invoices.createdAt), desc(invoices.id)],
    worded: ['kind', 'status', 'paymentState', 'paymentMethod'],
  },
);
