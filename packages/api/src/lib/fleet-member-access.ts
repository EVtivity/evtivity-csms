// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply, FastifyRequest } from 'fastify';
import { requestHasPermission } from '../middleware/rbac.js';
import { isFleetUser, requireFleetAccess } from './fleet-scope.js';

const INSUFFICIENT = {
  error: 'Insufficient permissions',
  code: 'INSUFFICIENT_PERMISSIONS',
} as const;

/**
 * Guard of the fleet member routes (invitations, member removal) open to
 * fleet users: a fleet user needs `fleetMembers:<kind>` and one of its own
 * fleets (another fleet answers 404 FLEET_NOT_FOUND), an operator
 * `fleets:<kind>`. Returns false after the reply was sent.
 */
export async function requireFleetMemberAccess(
  request: FastifyRequest,
  reply: FastifyReply,
  fleetId: string,
  kind: 'read' | 'write',
): Promise<boolean> {
  const { userId } = request.user as { userId: string };
  const fleetUser = await isFleetUser(userId);
  const permission = fleetUser ? `fleetMembers:${kind}` : `fleets:${kind}`;
  if (!(await requestHasPermission(request, permission))) {
    await reply.status(403).send(INSUFFICIENT);
    return false;
  }
  return fleetUser ? requireFleetAccess(request, reply, fleetId) : true;
}
