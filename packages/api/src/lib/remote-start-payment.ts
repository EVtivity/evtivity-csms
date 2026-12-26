// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyBaseLogger } from 'fastify';
import {
  db,
  driverTokens,
  isSiteFreeVendEnabledByStation,
  stationTokenMatch,
} from '@evtivity/database';
import { PAYMENT_SYSTEM_ACTOR, startPaymentProblem } from '@evtivity/payments';
import { paymentContext } from './payments.js';

/**
 * Why an operator's remote start would be stopped at once: the driver of the
 * RFID card (or the driver id) has to pay and has no payment method, or the
 * payment provider cannot be used. Null when it would not. The same decision as Authorize (`checkPaymentMethod` in the OCPP
 * server). A failed read lets the start go: the payment gate decides.
 */
export async function remoteStartPaymentProblem(
  stationOcppId: string,
  payload: Record<string, unknown>,
  logger: FastifyBaseLogger,
): Promise<Awaited<ReturnType<typeof startPaymentProblem>>> {
  const typed = payload['idToken'] as { idToken?: unknown; type?: unknown } | undefined;
  const value = typed?.idToken ?? payload['idTag'];
  if (typeof value !== 'string' || value === '') return null;
  try {
    let driverId: string | null = value.startsWith('drv_') ? value : null;
    if (driverId == null) {
      const cards = await db
        .select({
          idToken: driverTokens.idToken,
          driverId: driverTokens.driverId,
          fleetId: driverTokens.fleetId,
          prepaidBalanceCents: driverTokens.prepaidBalanceCents,
        })
        .from(driverTokens)
        .where(
          stationTokenMatch(
            driverTokens,
            value,
            typeof typed?.type === 'string' ? typed.type : null,
          ),
        );
      const card = cards.find((c) => c.idToken === value) ?? cards[0];
      if (card?.driverId == null || card.fleetId != null || card.prepaidBalanceCents != null) {
        return null;
      }
      driverId = card.driverId;
    }
    if (await isSiteFreeVendEnabledByStation(stationOcppId)) return null;
    return await startPaymentProblem(
      { stationOcppId, driverId },
      paymentContext(logger, PAYMENT_SYSTEM_ACTOR),
    );
  } catch (err) {
    logger.warn({ err, stationId: stationOcppId }, 'Remote start payment check failed; starting');
    return null;
  }
}
