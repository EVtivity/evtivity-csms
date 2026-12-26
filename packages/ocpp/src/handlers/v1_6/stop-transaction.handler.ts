// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { transactionArrival } from '../../server/station-queue.js';
import type { HandlerContext } from '../../server/middleware/pipeline.js';
import type { StopTransaction } from '@evtivity/ocpp-protocol/generated/v1_6/types/messages/StopTransaction';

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

  const arrived = transactionArrival(ctx, { stationAt: request.timestamp, ordered: true });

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
        // Part of the end: projected with it, before the session is priced.
        ...(Array.isArray(request.transactionData) ? { meterValues: request.transactionData } : {}),
        ...arrived,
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
