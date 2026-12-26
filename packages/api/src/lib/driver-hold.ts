// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyBaseLogger } from 'fastify';
import { holdTerms } from '@evtivity/payments';
import { activePaymentProvider, paymentContext } from './payments.js';

/** The amount a paid driver start holds on the payment method at the site; null while payments are off. */
export async function driverHoldCents(
  siteId: string | null,
  log: FastifyBaseLogger,
): Promise<number | null> {
  if ((await activePaymentProvider(log)) == null) return null;
  const terms = await holdTerms(
    paymentContext(log, { actor: 'system', actorLabel: 'portal-pricing' }),
    siteId,
  );
  return terms.preAuthAmountCents;
}
