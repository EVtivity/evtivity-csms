// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { and, asc, eq } from 'drizzle-orm';
import { chargingSessions, db, sessionTariffSegments } from '@evtivity/database';

const unitPrice = (what: string) =>
  z.string().nullable().describe(`${what} in major units, null when there is none`);

/** The prices a session was charged with, as frozen on it. */
export const sessionPricesField = z
  .array(
    z
      .object({
        startedAt: z.coerce.date().nullable().describe('When these prices began to apply'),
        pricePerKwh: unitPrice('Price per kWh'),
        pricePerMinute: unitPrice('Price per charging minute'),
        pricePerSession: unitPrice('Start fee'),
        idleFeePricePerMinute: unitPrice('Idle fee per minute'),
        taxRate: z.number().min(0).describe('Tax rate as a fraction (0.19 is 19%)'),
        taxBasis: z
          .enum(['net', 'gross'])
          .describe('gross: the prices include tax; net: tax is added'),
      })
      .loose(),
  )
  .describe('The unit prices behind the cost, one entry for each tariff that applied, in order');

export type SessionPrice = z.infer<typeof sessionPricesField>[number];

/** The frozen prices of a session: its tariff segments, else the snapshot on the session. */
export async function sessionPrices(sessionId: string): Promise<SessionPrice[]> {
  const [session] = await db
    .select({
      tariffId: chargingSessions.tariffId,
      startedAt: chargingSessions.startedAt,
      pricePerKwh: chargingSessions.tariffPricePerKwh,
      pricePerMinute: chargingSessions.tariffPricePerMinute,
      pricePerSession: chargingSessions.tariffPricePerSession,
      idleFeePricePerMinute: chargingSessions.tariffIdleFeePricePerMinute,
      taxRate: chargingSessions.tariffTaxRate,
      taxBasis: chargingSessions.taxBasis,
    })
    .from(chargingSessions)
    .where(eq(chargingSessions.id, sessionId));
  if (session == null) return [];
  const taxBasis = session.taxBasis === 'gross' ? 'gross' : 'net';
  const segments = await db
    .select({
      startedAt: sessionTariffSegments.startedAt,
      pricePerKwh: sessionTariffSegments.pricePerKwh,
      pricePerMinute: sessionTariffSegments.pricePerMinute,
      pricePerSession: sessionTariffSegments.pricePerSession,
      idleFeePricePerMinute: sessionTariffSegments.idleFeePricePerMinute,
      taxRate: sessionTariffSegments.taxRate,
    })
    .from(sessionTariffSegments)
    .where(
      and(
        eq(sessionTariffSegments.sessionId, sessionId),
        eq(sessionTariffSegments.priceSnapshot, true),
      ),
    )
    .orderBy(asc(sessionTariffSegments.startedAt), asc(sessionTariffSegments.id));
  if (segments.length > 0) {
    return segments.map((s) => ({ ...s, taxRate: Number(s.taxRate ?? 0), taxBasis }));
  }
  if (session.tariffId == null) return [];
  return [
    {
      startedAt: session.startedAt,
      pricePerKwh: session.pricePerKwh,
      pricePerMinute: session.pricePerMinute,
      pricePerSession: session.pricePerSession,
      idleFeePricePerMinute: session.idleFeePricePerMinute,
      taxRate: Number(session.taxRate ?? 0),
      taxBasis,
    },
  ];
}
