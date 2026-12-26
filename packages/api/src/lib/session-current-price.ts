// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { chargingSessions, sessionTariffSegments } from '@evtivity/database';
import { TAX_BASES } from '@evtivity/lib';

const unitPrice = (what: string) => z.string().nullable().describe(what);

/** The prices a running session is charged with now. */
export const currentPriceField = z
  .object({
    pricePerKwh: unitPrice('Energy price per kWh'),
    pricePerMinute: unitPrice('Time price per minute'),
    pricePerSession: unitPrice('Flat fee per session'),
    idleFeePricePerMinute: unitPrice('Idle fee per minute'),
    taxRate: unitPrice('Sales tax rate as a decimal'),
    taxBasis: z
      .enum(TAX_BASES)
      .describe('How the prices are entered: net (tax is added) or gross (tax is included)'),
  })
  .loose()
  .nullable()
  .describe(
    'The prices a running session is charged with now, as frozen on it, in the currency of the session. Null after the session, at free vend and before the session has a tariff',
  );

export type SessionCurrentPrice = z.infer<typeof currentPriceField>;

/**
 * `currentPriceField` as a column: the open tariff segment of a session whose price changed
 * on the way, else the tariff the session started with. Part of the caller's query.
 */
export function sessionCurrentPriceSql(): SQL<SessionCurrentPrice> {
  const s = chargingSessions;
  const seg = sessionTariffSegments;
  const taxBasis = sql`CASE WHEN ${s.taxBasis} = 'gross' THEN 'gross' ELSE 'net' END`;
  return sql<SessionCurrentPrice>`CASE
    WHEN ${s.status} = 'active' AND ${s.tariffId} IS NOT NULL AND NOT ${s.freeVend} THEN COALESCE(
      (SELECT jsonb_build_object(
         'pricePerKwh', ${seg.pricePerKwh}::text,
         'pricePerMinute', ${seg.pricePerMinute}::text,
         'pricePerSession', ${seg.pricePerSession}::text,
         'idleFeePricePerMinute', ${seg.idleFeePricePerMinute}::text,
         'taxRate', ${seg.taxRate}::text,
         'taxBasis', ${taxBasis})
       FROM ${seg}
       WHERE ${seg.sessionId} = ${s.id} AND ${seg.endedAt} IS NULL AND ${seg.priceSnapshot}),
      jsonb_build_object(
        'pricePerKwh', ${s.tariffPricePerKwh}::text,
        'pricePerMinute', ${s.tariffPricePerMinute}::text,
        'pricePerSession', ${s.tariffPricePerSession}::text,
        'idleFeePricePerMinute', ${s.tariffIdleFeePricePerMinute}::text,
        'taxRate', ${s.tariffTaxRate}::text,
        'taxBasis', ${taxBasis}))
  END`;
}
