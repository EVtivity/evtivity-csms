// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { OcppError } from '@evtivity/lib';
import { LOCAL_CONTROLLER_VENDOR_ID } from '@evtivity/lib/local-controller';
import { OcppErrorCode } from '@evtivity/ocpp-protocol/protocol/error-codes';
import type { HandlerContext, NextFunction } from './pipeline.js';

/**
 * The only messages a Local Controller sends on its own connection (allow
 * list, security review AUTH-L3 and OO-L1). Its members' messages come on the
 * members' connections; any other action on the controller's row would create
 * EVSEs, sessions or outbound calls that every list, metric and load
 * management path hides (CSMS review L2, plan 8.1). A new handler is refused
 * here until it is added on purpose.
 */
export const CONTROLLER_ALLOWED_ACTIONS: ReadonlySet<string> = new Set([
  'BootNotification',
  'Heartbeat',
  'NotifyReport',
  'NotifyEvent',
  'DataTransfer',
  'SignCertificate',
  'SecurityEventNotification',
  'FirmwareStatusNotification',
  'PublishFirmwareStatusNotification',
  'LogStatusNotification',
]);

function refuse(ctx: HandlerContext): never {
  ctx.logger.warn(
    { stationId: ctx.stationId, action: ctx.action, security: true },
    'Station message refused on a local controller connection',
  );
  throw new OcppError(
    OcppErrorCode.SecurityError,
    'A local controller connection does not take station messages',
  );
}

/** Refuses every message outside the controller allow list on a controller's own connection. */
export async function controllerOwnConnectionGuard(
  ctx: HandlerContext,
  next: NextFunction,
): Promise<void> {
  if (ctx.session.localController === true) {
    if (!CONTROLLER_ALLOWED_ACTIONS.has(ctx.action)) refuse(ctx);
    // The controller speaks only its own vendor DataTransfer (com.evtivity.lc).
    if (ctx.action === 'DataTransfer' && ctx.payload['vendorId'] !== LOCAL_CONTROLLER_VENDOR_ID) {
      refuse(ctx);
    }
  }
  await next();
}
