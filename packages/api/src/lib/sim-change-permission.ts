// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SimHolder } from '@evtivity/database';
import { endsConfirmedSim } from '@evtivity/services/sim-inventory.service';
import { requestHasPermission } from '../middleware/rbac.js';

/** The right to the SIM of a station or payment terminal, beside the right to its holder. */
export const SIM_CHANGE_PERMISSION = 'sims:write';

/** Whether the caller may take a confirmed SIM out of what holds it. */
export function mayChangeSims(request: FastifyRequest): Promise<boolean> {
  return requestHasPermission(request, SIM_CHANGE_PERMISSION);
}

/**
 * Answers 403 `INSUFFICIENT_PERMISSIONS`, naming the missing right in `details`, and returns true when the station,
 * Local Controller or payment terminal would lose its confirmed SIM with this
 * ICCID (`null`: with none) and the caller may not change SIMs. Call it before
 * any write or station command. The write checks again on the closed or locked
 * attachment (`assertMayEndAttachment`), with `mayChangeSims`.
 */
export async function refuseConfirmedSimChange(
  request: FastifyRequest,
  reply: FastifyReply,
  holder: SimHolder,
  iccid: string | null,
): Promise<boolean> {
  if (await mayChangeSims(request)) return false;
  if (!(await endsConfirmedSim(holder, iccid))) return false;
  await reply.status(403).send({
    error: 'Insufficient permissions',
    code: 'INSUFFICIENT_PERMISSIONS',
    details: { permission: SIM_CHANGE_PERMISSION },
  });
  return true;
}
