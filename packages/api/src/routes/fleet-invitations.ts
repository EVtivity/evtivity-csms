// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { EMAIL_ADDRESS_MAX } from '@evtivity/lib/email-address';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { db, fleets } from '@evtivity/database';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import { errorWith, itemResponse, paginatedResponse } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { authorize } from '../middleware/rbac.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { afterReply } from '../lib/after-reply.js';
import { isFleetUser } from '../lib/fleet-scope.js';
import { refuseSiteRestrictedFleetMembership } from '../lib/fleet-billing-access.js';
import { requireFleetMemberAccess } from '../lib/fleet-member-access.js';
import {
  createFleetInvitation,
  listFleetInvitations,
  revokeFleetInvitation,
} from '../services/fleet-invitation.service.js';

const FLEET_NOT_FOUND = { error: 'Fleet not found', code: 'FLEET_NOT_FOUND' } as const;

const fleetParams = z.object({ id: ID_PARAMS.fleetId.describe('Fleet ID') });
const invitationParams = z.object({
  id: ID_PARAMS.fleetId.describe('Fleet ID'),
  invitationId: ID_PARAMS.fleetInvitationId.describe('Fleet invitation ID'),
});

const listQuery = paginationQuery.extend({
  status: z
    .enum(['pending'])
    .optional()
    .describe('pending: only invitations still open (not accepted, declined, revoked or expired)'),
});

const createBody = z.object({
  email: z.email().max(EMAIL_ADDRESS_MAX).describe('Email address of the driver to invite'),
});

const invitationItem = z
  .object({
    id: z.string().describe('Invitation ID'),
    email: z.string().describe('The invited email address, as the inviter typed it'),
    status: z
      .enum(['pending', 'accepted', 'declined', 'revoked', 'expired'])
      .describe('pending until accepted, declined, revoked or expired'),
    inviterName: z.string().nullable().describe('Name of the user who sent it'),
    createdAt: z.string().describe('Sent at (ISO 8601)'),
    expiresAt: z.string().describe('Expires at (ISO 8601)'),
    respondedAt: z
      .string()
      .nullable()
      .describe('When it was accepted, declined, revoked or expired (ISO 8601)'),
    replaced: z
      .boolean()
      .optional()
      .describe('Revoked because a newer invitation to the same address took its place'),
  })
  .loose();

const createdItem = z
  .object({
    success: z.literal(true).describe('The invitation was sent'),
    expiresAt: z.string().describe('When the invitation expires (ISO 8601)'),
  })
  .loose();

const revokedItem = z
  .object({
    id: z.string().describe('Invitation ID'),
    status: z.literal('revoked').describe('The new status'),
  })
  .loose();

/** The operator side of a membership route: the fleet exists and the user may reach its members. */
async function operatorFleetCheck(
  request: FastifyRequest,
  reply: FastifyReply,
  fleetId: string,
): Promise<boolean> {
  const { userId } = request.user as { userId: string };
  if (await isFleetUser(userId)) return true;
  if (await refuseSiteRestrictedFleetMembership(request, reply, fleetId)) return false;
  const [fleet] = await db.select({ id: fleets.id }).from(fleets).where(eq(fleets.id, fleetId));
  if (fleet == null) {
    await reply.status(404).send(FLEET_NOT_FOUND);
    return false;
  }
  return true;
}

/** Fleet member invitations: fleet users of the fleet and operators who manage its members. */
export function fleetInvitationRoutes(app: FastifyInstance): void {
  app.get(
    '/fleets/:id/invitations',
    {
      onRequest: [authorize('fleets:read')],
      config: { fleetScope: true },
      schema: {
        tags: ['Fleets'],
        summary: 'List the invitations of a fleet',
        description:
          'Newest first. A fleet user needs fleetMembers:read and one of its own fleets (another fleet answers 404 FLEET_NOT_FOUND); an operator needs fleets:read. A pending invitation past its expiry reads expired.',
        operationId: 'listFleetInvitations',
        security: [{ bearerAuth: [] }],
        params: zodSchema(fleetParams),
        querystring: zodSchema(listQuery),
        response: {
          200: paginatedResponse(invitationItem),
          403: errorWith('Insufficient permissions', [ERROR_CODES.INSUFFICIENT_PERMISSIONS]),
          404: errorWith('Fleet not found', [ERROR_CODES.FLEET_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof fleetParams>;
      const { page, limit, status } = request.query as z.infer<typeof listQuery>;
      if (!(await requireFleetMemberAccess(request, reply, id, 'read'))) return;
      if (!(await operatorFleetCheck(request, reply, id))) return;
      return listFleetInvitations(id, page, limit, status);
    },
  );

  app.post(
    '/fleets/:id/invitations',
    {
      onRequest: [authorize('fleets:read')],
      config: {
        fleetScope: true,
        rateLimit: { max: 30, timeWindow: '1 minute' },
      },
      schema: {
        tags: ['Fleets'],
        summary: 'Invite a driver to a fleet by email',
        description:
          'Answers 202 the same way whether or not the email has an account. A driver with portal access gets an email and an invitation in the driver portal; a new address, or a driver without portal access, gets a link to register, which joins the fleet also while portal self-registration is off. A pending invitation to the same address is replaced. The invitation expires after 7 days. A fleet user needs fleetMembers:write and one of its own fleets; an operator needs fleets:write (a user restricted to some sites only for a fleet with no pricing group and no account billing). Limits (deployment configuration, defaults): 5 invitations per fleet and address per 24 hours (revoked and declined ones count, FLEET_INVITATION_ADDRESS_DAILY_LIMIT), 20 per user per hour (FLEET_INVITATION_USER_HOURLY_LIMIT) and 100 per fleet per 24 hours (FLEET_INVITATION_FLEET_DAILY_LIMIT). Past one the reply is 429 FLEET_INVITATION_RATE_LIMITED with details naming the limit, its size and the seconds until it frees, and a Retry-After header.',
        operationId: 'createFleetInvitation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(fleetParams),
        body: zodSchema(createBody),
        response: {
          202: itemResponse(createdItem),
          403: errorWith('Insufficient permissions', [ERROR_CODES.INSUFFICIENT_PERMISSIONS]),
          404: errorWith('Fleet not found', [ERROR_CODES.FLEET_NOT_FOUND]),
          429: errorWith('Too many invitations', [ERROR_CODES.FLEET_INVITATION_RATE_LIMITED], {
            details: z
              .object({
                limit: z
                  .enum(['address', 'user', 'fleet'])
                  .describe(
                    'The limit reached: invitations to this address from this fleet in 24 hours, from this user in an hour, or for this fleet in 24 hours',
                  ),
                max: z.number().int().describe('Size of the limit reached'),
                retryAfterSeconds: z
                  .number()
                  .int()
                  .describe('Seconds until the limit lets the next invitation through'),
              })
              .optional()
              .describe('Which limit refused the invitation and when it frees'),
          }),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof fleetParams>;
      const { email } = request.body as z.infer<typeof createBody>;
      if (!(await requireFleetMemberAccess(request, reply, id, 'write'))) return;
      if (!(await operatorFleetCheck(request, reply, id))) return;
      const { userId } = request.user as { userId: string };
      const { invitation, deliver } = await createFleetInvitation(id, email, {
        userId,
        actor: getAuditActor(request),
        log: request.log,
      });
      await reply
        .status(202)
        .send({ success: true, expiresAt: invitation.expiresAt.toISOString() });
      afterReply(request, deliver);
    },
  );

  app.delete(
    '/fleets/:id/invitations/:invitationId',
    {
      onRequest: [authorize('fleets:read')],
      config: { fleetScope: true },
      schema: {
        tags: ['Fleets'],
        summary: 'Revoke a fleet invitation',
        description:
          'A revoked invitation can no longer be accepted or used to register. A fleet user needs fleetMembers:write and one of its own fleets; an operator needs fleets:write. 409 FLEET_INVITATION_NOT_PENDING for one already accepted, declined, revoked or expired.',
        operationId: 'revokeFleetInvitation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invitationParams),
        response: {
          200: itemResponse(revokedItem),
          403: errorWith('Insufficient permissions', [ERROR_CODES.INSUFFICIENT_PERMISSIONS]),
          404: errorWith('Fleet or invitation not found', [
            ERROR_CODES.FLEET_NOT_FOUND,
            ERROR_CODES.FLEET_INVITATION_NOT_FOUND,
          ]),
          409: errorWith('Invitation no longer open', [ERROR_CODES.FLEET_INVITATION_NOT_PENDING]),
        },
      },
    },
    async (request, reply) => {
      const { id, invitationId } = request.params as z.infer<typeof invitationParams>;
      if (!(await requireFleetMemberAccess(request, reply, id, 'write'))) return;
      if (!(await operatorFleetCheck(request, reply, id))) return;
      const { userId } = request.user as { userId: string };
      return revokeFleetInvitation(id, invitationId, {
        userId,
        actor: getAuditActor(request),
        log: request.log,
      });
    },
  );
}
