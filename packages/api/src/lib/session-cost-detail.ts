// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import { asc, eq, inArray } from 'drizzle-orm';
import { db, pricingGroups, sessionTariffSegments, tariffs } from '@evtivity/database';
import { sessionCostLines, storedCostBreakdown } from '@evtivity/lib';
import { sessionDisplayCostCents } from '@evtivity/lib/session-cost';
import type { NoPaymentReason } from './session-no-payment-reason.js';
import { costLinesField } from './session-cost-lines.js';

/** How the cost of a session is made up, for the operator's session page. */
export const sessionCostField = z
  .object({
    totalCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe('Cost with tax, in cents; the running cost while the session is active'),
    netCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe('Cost without tax, in cents. Null when only the total is known'),
    taxLines: z
      .array(
        z
          .object({
            taxRate: z.number().min(0).describe('Tax rate as a fraction (0.19 is 19%)'),
            taxCents: z.number().int().min(0).describe('Tax charged at this rate, in cents'),
          })
          .loose(),
      )
      .describe('The tax in the cost, one line for each rate'),
    costLines: costLinesField,
    limitCapped: z
      .boolean()
      .describe('The cost ends at the limit of the session, so its parts add up to more'),
    tariffs: z
      .array(
        z
          .object({
            id: z.string().describe('Tariff ID'),
            name: z.string().describe('Tariff name'),
            pricingGroupId: z.string().describe('Pricing group ID of the tariff'),
            pricingGroupName: z.string().describe('Pricing group name'),
          })
          .loose(),
      )
      .describe('The tariffs that priced the session, in the order they applied'),
  })
  .loose()
  .describe('What the cost is made of, read from the values stored with the session');

export type SessionCostDetail = z.infer<typeof sessionCostField>;

async function sessionTariffs(
  sessionId: string,
  tariffId: string | null,
): Promise<SessionCostDetail['tariffs']> {
  const segments = await db
    .select({ tariffId: sessionTariffSegments.tariffId })
    .from(sessionTariffSegments)
    .where(eq(sessionTariffSegments.sessionId, sessionId))
    .orderBy(asc(sessionTariffSegments.startedAt), asc(sessionTariffSegments.id));
  const ids = [...new Set(segments.map((segment) => segment.tariffId))];
  if (ids.length === 0 && tariffId != null) ids.push(tariffId);
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: tariffs.id,
      name: tariffs.name,
      pricingGroupId: pricingGroups.id,
      pricingGroupName: pricingGroups.name,
    })
    .from(tariffs)
    .innerJoin(pricingGroups, eq(tariffs.pricingGroupId, pricingGroups.id))
    .where(inArray(tariffs.id, ids));
  return rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}

/** The stored cost of a session, its parts and tax, and the tariffs behind it. */
export async function sessionCostDetail(session: {
  id: string;
  status: string;
  currentCostCents: number | null;
  finalCostCents: number | null;
  costBreakdown: unknown;
  tariffId: string | null;
}): Promise<SessionCostDetail> {
  const costCents = sessionDisplayCostCents(session);
  const stored = { costCents, costBreakdown: session.costBreakdown };
  const breakdown = storedCostBreakdown(stored);
  return {
    totalCents: costCents,
    netCents: breakdown?.netCents ?? null,
    taxLines: (breakdown?.taxLines ?? [])
      .filter((line) => line.taxCents > 0)
      .map(({ taxRate, taxCents }) => ({ taxRate, taxCents })),
    costLines: sessionCostLines(stored)?.map((line) => ({ ...line })) ?? null,
    limitCapped:
      breakdown?.pricedGrossCents != null && breakdown.pricedGrossCents > breakdown.grossCents,
    tariffs: await sessionTariffs(session.id, session.tariffId),
  };
}

/** The reasons of a session without a payment whose driver still owes its cost. */
const OWED_REASONS: ReadonlySet<NoPaymentReason> = new Set([
  'no_payment_method',
  'payment_failed',
  'not_held',
]);

/**
 * What the driver still owes: the open part of the payment (`paymentOwedSql`), or the final
 * cost when no payment was ever taken, less what the session's invoice received.
 */
export function sessionOwedCents(session: {
  driverId: string | null;
  finalCostCents: number | null;
  /** `paymentOwedSql`, 0 without a payment record. */
  paymentOwedCents: number;
  /** `invoiceLeavesOpenSql`. */
  invoiceLeavesOpenCents: number | null;
  noPaymentReason: NoPaymentReason | null;
}): number {
  const neverTaken = session.noPaymentReason != null && OWED_REASONS.has(session.noPaymentReason);
  if (!neverTaken) return session.paymentOwedCents;
  if (session.driverId == null) return 0;
  return Math.min(session.finalCostCents ?? 0, session.invoiceLeavesOpenCents ?? 0);
}
