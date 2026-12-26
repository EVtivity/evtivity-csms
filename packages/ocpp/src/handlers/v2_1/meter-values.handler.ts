// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { newestTimestamp, transactionArrival } from '../../server/station-queue.js';
import type { HandlerContext } from '../../server/middleware/pipeline.js';
import type { MeterValuesRequest } from '@evtivity/ocpp-protocol/generated/v2_1/types/messages/MeterValuesRequest';
import type { MeterValuesResponse } from '@evtivity/ocpp-protocol/generated/v2_1/types/messages/MeterValuesResponse';

export async function handleMeterValues(ctx: HandlerContext): Promise<Record<string, unknown>> {
  const request = ctx.payload as unknown as MeterValuesRequest;

  ctx.logger.debug(
    {
      stationId: ctx.stationId,
      evseId: request.evseId,
      meterValueCount: request.meterValue.length,
    },
    'MeterValues received',
  );

  const arrived = transactionArrival(ctx, { stationAt: newestTimestamp(request.meterValue) });

  await ctx.eventBus.publish({
    eventType: 'ocpp.MeterValues',
    aggregateType: 'EVSE',
    aggregateId: ctx.stationId,
    payload: {
      stationId: ctx.stationId,
      stationDbId: ctx.stationDbId,
      evseId: request.evseId,
      meterValues: request.meterValue,
      ...arrived,
      source: 'MeterValues',
    },
  });

  const response: MeterValuesResponse = {};

  return response as unknown as Record<string, unknown>;
}
