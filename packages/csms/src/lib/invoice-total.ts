// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ApiError, getApiErrorCode } from './api';

/** The question before an invoice is issued: the total it names, and whether that moved. */
export interface InvoiceTotalQuestion {
  totalCents: number;
  currency: string;
  /** The invoice was not issued: its total is another one than the user was shown. */
  changed: boolean;
}

/** The new total of an invoice the API refused with INVOICE_TOTAL_CHANGED, else null. */
export function changedInvoiceTotal(err: unknown): { totalCents: number; currency: string } | null {
  if (!(err instanceof ApiError) || getApiErrorCode(err) !== 'INVOICE_TOTAL_CHANGED') return null;
  const { details } = err.body as { details?: { totalCents?: unknown; currency?: unknown } };
  return typeof details?.totalCents === 'number' && typeof details.currency === 'string'
    ? { totalCents: details.totalCents, currency: details.currency }
    : null;
}
