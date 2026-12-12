// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply, FastifyRequest } from 'fastify';
import { requestHasPermission } from '../middleware/rbac.js';

export const DRIVER_BINDING_REFUSAL = {
  error: 'Linking an RFID card to a driver needs the drivers:write permission',
  code: 'INSUFFICIENT_PERMISSIONS',
} as const;

/**
 * Linking a card to a driver, or moving it off one, needs `drivers:write`, as before
 * the tokens permissions: the card then charges on that driver's account. One reply
 * before any driver lookup, so it never tells whether a driver exists. True when sent.
 */
export async function refuseDriverBinding(
  request: FastifyRequest,
  reply: FastifyReply,
  binds: boolean,
): Promise<boolean> {
  if (!binds || (await requestHasPermission(request, 'drivers:write'))) return false;
  await reply.status(403).send(DRIVER_BINDING_REFUSAL);
  return true;
}
