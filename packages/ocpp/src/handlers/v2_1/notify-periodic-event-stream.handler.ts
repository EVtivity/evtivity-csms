// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { OcppError } from '@evtivity/lib';
import { OcppErrorCode } from '@evtivity/ocpp-protocol/protocol/error-codes';
import type { HandlerContext } from '../../server/middleware/pipeline.js';

export async function handleNotifyPeriodicEventStream(
  ctx: HandlerContext,
): Promise<Record<string, unknown>> {
  // The generated registry has no entry for a message without a response, so
  // its required fields are checked here.
  const request = ctx.payload as { id?: unknown; basetime?: unknown; data?: unknown } | null;
  if (
    !Number.isInteger(request?.id) ||
    !Array.isArray(request?.data) ||
    typeof request.basetime !== 'string' ||
    Number.isNaN(Date.parse(request.basetime))
  ) {
    throw new OcppError(OcppErrorCode.FormatViolation, 'Invalid NotifyPeriodicEventStream');
  }

  ctx.logger.info(
    { stationId: ctx.stationId, id: request.id },
    'NotifyPeriodicEventStream received',
  );

  await ctx.eventBus.publish({
    eventType: 'ocpp.NotifyPeriodicEventStream',
    aggregateType: 'ChargingStation',
    aggregateId: ctx.stationId,
    payload: {
      stationId: ctx.stationId,
      stationDbId: ctx.stationDbId,
      id: request.id,
      // The offsets of the values count from it.
      basetime: request.basetime,
      data: request.data,
    },
  });

  return {};
}
