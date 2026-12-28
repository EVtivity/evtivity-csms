// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { z } from 'zod';

/** The active provider's card setup session, as the provider returns it (browser-safe values only). */
export const methodSetupSessionSchema = z
  .object({
    provider: z.string().describe('Provider id the client loads its card UI for'),
    customerId: z.string().describe('Provider customer the card is saved to'),
  })
  .loose()
  .describe(
    'Card setup session of the active provider. Stripe: clientSecret, publishableKey. Simulated: resultMode, testCards. Adyen: clientKey, environment, paymentMethodsResponse, countryCode, currency.',
  );

/** An operation an asynchronous provider accepted and has not confirmed yet (P10). */
export const pendingOperationSchema = z
  .enum(['capture', 'cancel', 'adjust'])
  .nullable()
  .optional()
  .describe(
    'Operation an asynchronous provider (Adyen) accepted and has not confirmed by webhook yet. A captured payment with a pending capture is awaiting confirmation and cannot be refunded yet.',
  );

/** The refund ledger of a payment record (`payment_records.provider_refunds`). */
export const providerRefundsSchema = z
  .array(
    z
      .object({
        refundId: z.string().describe('Provider reference of the refund'),
        paymentId: z.string().describe('Provider payment the refund is for (hold or top-up)'),
        amountCents: z.number().int().min(0).describe('Refund amount in cents'),
        state: z
          .enum(['pending', 'succeeded', 'failed'])
          .describe(
            'pending until the provider confirms the refund, then succeeded or failed. A succeeded refund can fail later when the bank returns it.',
          ),
        requestedAt: z.string().describe('When the refund was requested (ISO 8601)'),
        settledAt: z
          .string()
          .optional()
          .describe('When the provider confirmed or failed the refund (ISO 8601)'),
        key: z.string().optional().describe('Idempotency key of a refund EVtivity asked for'),
        kind: z
          .literal('earlier')
          .optional()
          .describe(
            'Set on an amount an earlier release refunded without its provider reference; refundId is made up',
          ),
      })
      .loose(),
  )
  .optional()
  .describe('Refunds of this payment at the provider, oldest first');

export const refundableCentsField = z
  .number()
  .int()
  .describe(
    'What can still be refunded, in cents: captured, minus refunded, minus refunds that are pending or have no answer yet',
  );
