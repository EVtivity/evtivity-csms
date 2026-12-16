// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client } from '@evtivity/database';
import {
  HELD_MESSAGES_MESSAGE_ID,
  LOCAL_CONTROLLER_VENDOR_ID,
  ZONE_STATUS_MESSAGE_ID,
} from '@evtivity/lib/local-controller';
import type { HandlerContext } from '../../server/middleware/pipeline.js';
import { recordHeldMessages, recordZoneStatus } from '../../server/local-controller.js';

export async function handleDataTransfer(ctx: HandlerContext): Promise<Record<string, unknown>> {
  const request = ctx.payload as {
    vendorId: string;
    messageId?: string;
    data?: unknown;
  };

  ctx.logger.info(
    { stationId: ctx.stationId, vendorId: request.vendorId, messageId: request.messageId },
    'DataTransfer received',
  );

  await ctx.eventBus.publish({
    eventType: 'ocpp.DataTransfer',
    aggregateType: 'ChargingStation',
    aggregateId: ctx.stationId,
    payload: {
      stationId: ctx.stationId,
      stationDbId: ctx.stationDbId,
      vendorId: request.vendorId,
      messageId: request.messageId,
      data: request.data,
    },
  });

  if (request.vendorId === LOCAL_CONTROLLER_VENDOR_ID) {
    if (request.messageId === ZONE_STATUS_MESSAGE_ID) {
      return { status: await recordZoneStatus(client, ctx.stationDbId, request.data, ctx.logger) };
    }
    if (request.messageId !== HELD_MESSAGES_MESSAGE_ID) return { status: 'UnknownMessageId' };
    return { status: await recordHeldMessages(client, ctx.stationDbId, request.data, ctx.logger) };
  }

  return { status: 'UnknownVendorId' };
}
