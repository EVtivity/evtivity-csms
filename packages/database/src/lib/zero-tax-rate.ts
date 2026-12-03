// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { db } from '../config.js';
import { tariffs } from '../schema/pricing.js';

/**
 * True when an active tariff bills at 0 % tax: a rate of 0, or no rate, which prices
 * its lines at 0 %. Invoices of such sessions print the template's exemption note.
 */
export async function isZeroTaxRateInUse(): Promise<boolean> {
  const [row] = await db
    .select({ found: sql<number>`1` })
    .from(tariffs)
    .where(and(eq(tariffs.isActive, true), or(isNull(tariffs.taxRate), eq(tariffs.taxRate, '0'))))
    .limit(1);
  return row != null;
}
