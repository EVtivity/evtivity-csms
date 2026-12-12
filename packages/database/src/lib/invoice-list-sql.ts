// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, isNotNull, isNull, not, sql, type SQL } from 'drizzle-orm';
import { drivers, fleets } from '../schema/drivers.js';
import { invoices } from '../schema/invoices.js';

// Name and recipient columns of the operator invoice list and the finance exports, over
// `invoices` left joined with `fleets` and `drivers` (GitHub discussion 80). One definition
// for the row values, the search, the sort and the report files.

/** Who an invoice is addressed to: a driver, a fleet (charge on account) or a fleet member. */
export const INVOICE_RECIPIENT_TYPES = ['driver', 'fleet', 'member'] as const;
export type InvoiceRecipientType = (typeof INVOICE_RECIPIENT_TYPES)[number];

/** The driver an invoice names ("First Last"), null without a driver. */
export const invoiceDriverNameSql: SQL<string | null> = sql<
  string | null
>`nullif(trim(concat_ws(' ', ${drivers.firstName}, ${drivers.lastName})), '')`;

/**
 * Who the invoice is addressed to: the bill-to name printed on it, else the fleet name on
 * a fleet invoice, else the driver's name.
 */
export const invoiceRecipientNameSql: SQL<string | null> = sql<string | null>`COALESCE(
  NULLIF(trim(${invoices.billTo}->>'name'), ''),
  CASE WHEN ${invoices.fleetId} IS NOT NULL AND NOT ${invoices.memberBilled} THEN ${fleets.name} END,
  ${invoiceDriverNameSql})`;

/** The driver of a driver or member invoice, else the fleet of a fleet invoice. */
export const invoiceDriverOrFleetNameSql: SQL<string | null> = sql<
  string | null
>`COALESCE(${invoiceDriverNameSql}, ${fleets.name})`;

/**
 * The recipient type of an invoice: `driver` without a fleet, `member` for a member
 * invoice, else `fleet`.
 */
export function invoiceRecipientTypeIs(type: InvoiceRecipientType): SQL {
  if (type === 'driver') return isNull(invoices.fleetId);
  if (type === 'member') return eq(invoices.memberBilled, true);
  return and(isNotNull(invoices.fleetId), not(invoices.memberBilled)) as SQL;
}

/** The recipient type of an invoice as a value: `driver`, `fleet` or `member`. */
export const invoiceRecipientTypeSql: SQL<InvoiceRecipientType> = sql<InvoiceRecipientType>`(CASE
  WHEN ${invoices.memberBilled} THEN 'member'
  WHEN ${invoices.fleetId} IS NOT NULL THEN 'fleet'
  ELSE 'driver' END)`;
