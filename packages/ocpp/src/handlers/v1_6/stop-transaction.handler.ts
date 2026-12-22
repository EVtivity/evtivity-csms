// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { HandlerContext } from '../../server/middleware/pipeline.js';
import type { StopTransaction } from '@evtivity/ocpp-protocol/generated/v1_6/types/messages/StopTransaction';
import { projectionQueueFor } from '../../server/projection-queue.js';

/** Bound on waiting for the station's queued projections before the stop. */
const STATION_SETTLE_TIMEOUT_MS = 5000;

export async function handleStopTransaction(ctx: HandlerContext): Promise<Record<string, unknown>> {
  const request = ctx.payload as unknown as StopTransaction;

  ctx.logger.info(
    {
      stationId: ctx.stationId,
      transactionId: request.transactionId,
      meterStop: request.meterStop,
      reason: request.reason,
    },
    'StopTransaction received (1.6)',
  );

  // The transactionData readings belong to the transaction: published before
  // the wait below, so the station lane projects them while the session is
  // still active and they count in the energy and the price the Ended
  // settles. Published after the Ended, they reached an ended session.
  if (request.transactionData != null && Array.isArray(request.transactionData)) {
    await ctx.eventBus.publish({
      eventType: 'ocpp.MeterValues',
      aggregateType: 'EVSE',
      aggregateId: ctx.stationId,
      payload: {
        stationId: ctx.stationId,
        evseId: 0,
        meterValues: request.transactionData,
        transactionId: String(request.transactionId),
        source: 'TransactionEvent',
      },
    });
  }

  // The station's MeterValues and StatusNotifications run on the station
  // projection lane, the stop on the transaction lane, in parallel. A station
  // that replays its offline queue sends the readings before the stop within
  // milliseconds: wait until the station lane projected them, so each reading
  // is judged at its own timestamp while the session is still active and the
  // idle period they show is billed (finding JB-4), as the 2.1 handler waits
  // before an Ended.
  await projectionQueueFor(ctx.eventBus).settled([ctx.stationId], STATION_SETTLE_TIMEOUT_MS);

  // Answered only once stored: the station deletes its copy on the answer. A
  // failed store is a CALLERROR InternalError, and the station sends it again
  // (2.1 E13.FR.02, 1.6 3.7.1).
  await ctx.eventBus.publish(
    {
      eventType: 'ocpp.TransactionEvent',
      aggregateType: 'Transaction',
      aggregateId: String(request.transactionId),
      payload: {
        stationId: ctx.stationId,
        eventType: 'Ended',
        triggerReason: request.reason ?? 'Local',
        seqNo: 0,
        transactionId: String(request.transactionId),
        stoppedReason: request.reason,
        timestamp: request.timestamp,
        idToken: request.idTag,
        tokenType: request.idTag != null ? 'ISO14443' : undefined,
        meterStop: request.meterStop,
      },
    },
    { requirePersisted: true },
  );

  const response: Record<string, unknown> = {};
  if (request.idTag != null) {
    response.idTagInfo = { status: 'Accepted' };
  }
  return response;
}
