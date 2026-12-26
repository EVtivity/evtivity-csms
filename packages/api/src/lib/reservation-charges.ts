// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';
import { chargingStations, db, paymentRecords, reservations, sites } from '@evtivity/database';

/**
 * What a driver was charged for reservations: the cancellation fees and the fees of
 * reservations nobody came to, from their payment records. The amounts are the captured
 * ones, never the terms of a fee.
 */
export const reservationChargeItem = z
  .object({
    id: z.number().int().describe('Payment record ID'),
    reservationId: z.string().nullable().describe('The reservation, null when it no longer exists'),
    type: z
      .enum(['cancellation', 'no_show'])
      .describe(
        'cancellation: cancelled shortly before the start. no_show: expired without a charging session',
      ),
    status: z
      .enum(['charged', 'pending', 'failed'])
      .describe('charged: amountCents was taken. pending: being charged. failed: not taken'),
    amountCents: z.number().int().min(0).describe('Amount charged in cents, tax included'),
    refundedCents: z.number().int().min(0).describe('Of it refunded'),
    currency: z.string().length(3).describe('ISO 4217 currency of the amounts'),
    chargedAt: z.coerce.date().describe('When the charge was made'),
    stationName: z.string().nullable().describe('OCPP station identity'),
    siteName: z.string().nullable().describe('Site name'),
  })
  .loose();

export type ReservationCharge = z.infer<typeof reservationChargeItem>;

const TYPES = ['reservation_cancellation', 'reservation_no_show'] as const;

/** The driver's own charges, newest first, narrowed by `where`. */
async function loadCharges(driverId: string, where: SQL | undefined): Promise<ReservationCharge[]> {
  const rows = await db
    .select({
      id: paymentRecords.id,
      reservationId: paymentRecords.reservationId,
      chargeType: paymentRecords.chargeType,
      status: paymentRecords.status,
      capturedCents: paymentRecords.capturedAmountCents,
      refundedCents: paymentRecords.refundedAmountCents,
      currency: sql<string>`upper(${paymentRecords.currency})`,
      chargedAt: paymentRecords.createdAt,
      stationName: chargingStations.stationId,
      siteName: sites.name,
    })
    .from(paymentRecords)
    .leftJoin(reservations, eq(reservations.id, paymentRecords.reservationId))
    .leftJoin(chargingStations, eq(chargingStations.id, reservations.stationId))
    .leftJoin(sites, eq(sites.id, chargingStations.siteId))
    .where(
      and(
        eq(paymentRecords.driverId, driverId),
        inArray(paymentRecords.chargeType, [...TYPES]),
        ne(paymentRecords.status, 'cancelled'),
        where,
      ),
    )
    .orderBy(desc(paymentRecords.createdAt), desc(paymentRecords.id));
  return rows.map((row) => ({
    id: row.id,
    reservationId: row.reservationId,
    type: row.chargeType === 'reservation_no_show' ? 'no_show' : 'cancellation',
    status: row.status === 'failed' ? 'failed' : row.capturedCents == null ? 'pending' : 'charged',
    amountCents: row.status === 'failed' ? 0 : (row.capturedCents ?? 0),
    refundedCents: row.refundedCents,
    currency: row.currency,
    chargedAt: row.chargedAt,
    stationName: row.stationName,
    siteName: row.siteName,
  }));
}

/** The charges of some of the driver's reservations. */
export async function reservationChargesOf(
  driverId: string,
  reservationIds: string[],
): Promise<ReservationCharge[]> {
  if (reservationIds.length === 0) return [];
  return loadCharges(driverId, inArray(paymentRecords.reservationId, reservationIds));
}

/** Every reservation charge of the driver. */
export function allReservationCharges(driverId: string): Promise<ReservationCharge[]> {
  return loadCharges(driverId, undefined);
}

/** The charges made in a month (YYYY-MM) of the driver's calendar. */
export function reservationChargesInMonth(
  driverId: string,
  month: string,
  timezone: string,
): Promise<ReservationCharge[]> {
  const firstDay = `${month}-01`;
  return loadCharges(
    driverId,
    sql`${paymentRecords.createdAt} >= (${firstDay}::date::timestamp AT TIME ZONE ${timezone})
      AND ${paymentRecords.createdAt} < ((${firstDay}::date + interval '1 month')::timestamp AT TIME ZONE ${timezone})`,
  );
}

/** What the driver paid for them in the company currency, refunds taken off. */
export function reservationChargesTotal(charges: ReservationCharge[], currency: string): number {
  return charges
    .filter((c) => c.status === 'charged' && c.currency === currency)
    .reduce((sum, c) => sum + c.amountCents - c.refundedCents, 0);
}
