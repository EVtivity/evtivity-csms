// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';
import {
  currentReservationFeeTerms,
  getCompanyCurrency,
  getReservationSettings,
} from '@evtivity/database';
import { TAX_BASES } from '@evtivity/lib';
import type { TaxBasis } from '@evtivity/lib';
import type { ReservationFeeTerms } from '@evtivity/database';
import { cancellationFeeApplies, cancellationFeeOf } from '@evtivity/services/reservation-cancel';
import { noShowFeeOf } from './reservation-fee-view.js';

/**
 * Names the fees a driver is shown before booking: their currency, the reservation fee per minute with its tax
 * and the cancellation fee with its time limit. It changes when one of them does.
 */
export function reservationTermsKey(
  terms: ReservationFeeTerms,
  windowMinutes: number,
  currency: string,
): string {
  const perMinute = Number(terms.feePerMinute ?? 0);
  const cancellation = windowMinutes > 0 ? cancellationFeeOf(terms) : null;
  return [
    currency,
    perMinute > 0 ? [perMinute, terms.basis, Number(terms.taxRate ?? 0)].join('/') : '0',
    cancellation != null ? `${String(cancellation.grossCents)}/${String(windowMinutes)}` : '0',
  ].join('-');
}

export const reservationQuoteResponse = z
  .object({
    termsKey: z
      .string()
      .max(100)
      .describe(
        'Names the fees of this quote. Send it back as agreedTermsKey with the reservation, so that no other fees apply than the driver was shown',
      ),
    currency: z.string().length(3).describe('ISO 4217 currency of every amount'),
    reservationFee: z
      .object({
        pricePerMinute: z
          .string()
          .describe(
            'Fee per minute from the start of the reservation until charging starts or it expires, in major currency units, entered in taxBasis',
          ),
        taxBasis: z.enum(TAX_BASES).describe('Whether pricePerMinute excludes or includes tax'),
        taxRate: z.number().min(0).describe('Tax rate as a fraction'),
        maxGrossCents: z
          .number()
          .int()
          .min(0)
          .describe('The fee when nobody comes until the reservation expires, tax included'),
      })
      .nullable()
      .describe('Null when the charger has no reservation fee'),
    cancellationFee: z
      .object({
        grossCents: z.number().int().min(1).describe('The fee, tax included'),
        taxRate: z.number().min(0).describe('Tax rate included in grossCents, as a fraction'),
        windowMinutes: z
          .number()
          .int()
          .min(1)
          .describe('The fee is due for a cancel less than this many minutes before the start'),
        dueNow: z
          .boolean()
          .describe('True when a cancel right after booking already costs the fee'),
      })
      .nullable()
      .describe('Null when no cancellation costs a fee'),
  })
  .loose();

interface ReservationWindow {
  startsAt: Date | null;
  expiresAt: Date;
}

export interface ReservationQuote {
  termsKey: string;
  currency: string;
  reservationFee: {
    pricePerMinute: string;
    taxBasis: TaxBasis;
    taxRate: number;
    maxGrossCents: number;
  } | null;
  cancellationFee: {
    grossCents: number;
    taxRate: number;
    windowMinutes: number;
    dueNow: boolean;
  } | null;
}

/** The quote of the fees a reservation made now would store. */
export async function reservationQuote(
  input: ReservationWindow & { stationUuid: string; evseUuid: string | null; driverUuid: string },
): Promise<ReservationQuote> {
  return quoteOfTerms(await currentReservationFeeTerms(input), input);
}

export async function quoteOfTerms(
  terms: ReservationFeeTerms,
  input: ReservationWindow,
): Promise<ReservationQuote> {
  const now = new Date();
  const [settings, currency] = await Promise.all([getReservationSettings(), getCompanyCurrency()]);
  const noShow = noShowFeeOf(terms, {
    startsAt: input.startsAt,
    createdAt: now,
    expiresAt: input.expiresAt,
  });
  const cancellation = cancellationFeeOf(terms);
  const windowMinutes = settings.cancellationWindowMinutes;
  return {
    termsKey: reservationTermsKey(terms, windowMinutes, currency),
    currency,
    reservationFee:
      terms.feePerMinute != null && noShow != null
        ? {
            pricePerMinute: terms.feePerMinute,
            taxBasis: terms.basis,
            taxRate: noShow.taxRate,
            maxGrossCents: noShow.grossCents,
          }
        : null,
    cancellationFee:
      cancellation != null && windowMinutes > 0
        ? {
            ...cancellation,
            windowMinutes,
            dueNow: cancellationFeeApplies(input.startsAt ?? now, windowMinutes, now),
          }
        : null,
  };
}
