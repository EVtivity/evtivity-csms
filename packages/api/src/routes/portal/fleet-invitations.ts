// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { UI_LANGUAGES } from '@evtivity/lib/languages';
import { zodSchema } from '../../lib/zod-schema.js';
import { ID_PARAMS } from '../../lib/id-validation.js';
import {
  arrayResponse,
  errorWith,
  itemResponse,
  successResponse,
} from '../../lib/response-schemas.js';
import { ERROR_CODES } from '../../lib/error-codes.generated.js';
import { newPasswordSchema, weakPasswordFields } from '../../lib/password-validation.js';
import { config as apiConfig } from '../../lib/config.js';
import type { DriverJwtPayload } from '../../plugins/auth.js';
import {
  acceptFleetInvitation,
  declineFleetInvitation,
  getInvitationByToken,
  listDriverInvitations,
  registerWithFleetInvitation,
} from '../../services/fleet-invitation.service.js';

const invitationParams = z.object({
  id: ID_PARAMS.fleetInvitationId.describe('Fleet invitation ID'),
});

const tokenBody = z.object({
  token: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .describe('The token of the emailed registration link'),
});

const registerBody = z.object({
  token: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .describe('The token of the emailed registration link'),
  firstName: z.string().min(1).max(100),
  lastName: z.string().min(1).max(100),
  password: newPasswordSchema,
  language: z
    .enum(UI_LANGUAGES)
    .optional()
    .describe(
      'The language the visitor uses in the portal. Unset: the system.driverLanguage setting',
    ),
});

const billingItem = z
  .object({
    mode: z
      .enum(['account', 'card'])
      .describe('account: charging is billed to a fleet account; card: the driver pays by card'),
    fleetName: z
      .string()
      .nullable()
      .describe('The fleet the driver is billed to after joining, null for card'),
    invoicedTo: z
      .enum(['fleet', 'member'])
      .nullable()
      .describe('Who gets the invoice of an account session: the fleet, or the driver (member)'),
  })
  .loose()
  .describe("Who pays the driver's charging after joining the fleet");

const invitationItem = z
  .object({
    id: z.string().describe('Invitation ID'),
    fleetName: z.string().describe('The fleet the driver is invited to'),
    companyName: z
      .string()
      .describe('The company of the fleet (its billing name, else the fleet name)'),
    operatorName: z.string().describe('The charging network operator (Settings > Company name)'),
    inviterName: z.string().nullable().describe('Who sent the invitation'),
    expiresAt: z.string().describe('When the invitation expires (ISO 8601)'),
    billing: billingItem,
  })
  .loose();

const tokenInvitationItem = invitationItem
  .extend({
    email: z.string().describe('The invited email address, which the new account uses'),
    accountExists: z
      .boolean()
      .describe('The address already has a driver account: sign in and accept in the portal'),
  })
  .loose();

const respondedItem = z
  .object({
    id: z.string().describe('Invitation ID'),
    status: z.enum(['accepted', 'declined']).describe('The new status'),
  })
  .loose();

const notFound = errorWith('Invitation not found', [ERROR_CODES.FLEET_INVITATION_NOT_FOUND]);
const notPending = errorWith('Invitation no longer open', [
  ERROR_CODES.FLEET_INVITATION_NOT_PENDING,
]);

const authRateLimit = {
  rateLimit: { max: apiConfig.AUTH_RATE_LIMIT_MAX, timeWindow: apiConfig.AUTH_RATE_LIMIT_WINDOW },
};

/** Fleet invitations in the driver portal, and registration through an emailed invitation. */
export function portalFleetInvitationRoutes(app: FastifyInstance): void {
  app.get(
    '/portal/fleet-invitations',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Driver'],
        summary: 'List the fleet invitations of the driver',
        description:
          "The open invitations addressed to the driver's verified email, newest first, with the company, the fleet, who sent it and who pays after joining. Empty while the email is not verified or Fleets is off.",
        operationId: 'portalListFleetInvitations',
        security: [{ bearerAuth: [] }],
        response: { 200: arrayResponse(invitationItem) },
      },
    },
    async (request) => {
      const { driverId } = request.user as DriverJwtPayload;
      return listDriverInvitations(driverId);
    },
  );

  app.post(
    '/portal/fleet-invitations/:id/accept',
    {
      onRequest: [app.authenticateDriver],
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['Portal Driver'],
        summary: 'Accept a fleet invitation',
        description:
          "The driver joins the fleet. Only an open invitation addressed to the driver's verified email; any other answers 404 FLEET_INVITATION_NOT_FOUND. 409 FLEET_INVITATION_NOT_PENDING when it was accepted, declined, revoked or expired, or its sender may no longer add members.",
        operationId: 'portalAcceptFleetInvitation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invitationParams),
        response: { 200: itemResponse(respondedItem), 404: notFound, 409: notPending },
      },
    },
    async (request) => {
      const { driverId } = request.user as DriverJwtPayload;
      const { id } = request.params as z.infer<typeof invitationParams>;
      const accepted = await acceptFleetInvitation(id, driverId, request.log);
      return { id: accepted.id, status: accepted.status };
    },
  );

  app.post(
    '/portal/fleet-invitations/:id/decline',
    {
      onRequest: [app.authenticateDriver],
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['Portal Driver'],
        summary: 'Decline a fleet invitation',
        description: 'The invitation closes and the sender is told. Same refusals as accept.',
        operationId: 'portalDeclineFleetInvitation',
        security: [{ bearerAuth: [] }],
        params: zodSchema(invitationParams),
        response: { 200: itemResponse(respondedItem), 404: notFound, 409: notPending },
      },
    },
    async (request) => {
      const { driverId } = request.user as DriverJwtPayload;
      const { id } = request.params as z.infer<typeof invitationParams>;
      return declineFleetInvitation(id, driverId, request.log);
    },
  );

  app.post(
    '/portal/auth/fleet-invitation',
    {
      config: authRateLimit,
      schema: {
        tags: ['Portal Auth'],
        summary: 'Read a fleet invitation by its emailed token',
        description:
          'For the registration page of an invitation link: the company, the fleet, who sent it, who pays after joining, the invited email and whether it already has an account. The token travels in the body, never the URL. 400 INVALID_TOKEN for an unknown, used, revoked or expired token and while Fleets is off.',
        operationId: 'portalGetFleetInvitationByToken',
        security: [],
        body: zodSchema(tokenBody),
        response: {
          200: itemResponse(tokenInvitationItem),
          400: errorWith('Invalid or expired invitation link', [
            ERROR_CODES.INVALID_TOKEN,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
        },
      },
    },
    async (request) => {
      const { token } = request.body as z.infer<typeof tokenBody>;
      return getInvitationByToken(token);
    },
  );

  app.post(
    '/portal/auth/register-invitation',
    {
      config: authRateLimit,
      schema: {
        tags: ['Portal Auth'],
        summary: 'Register through a fleet invitation',
        description:
          'Creates the driver account for the invited email (verified by the link) and joins the fleet in one step, also while portal self-registration is off. A driver of that email without portal access gets this password. Signs nobody in: the driver signs in after. 400 INVALID_TOKEN for an unknown, used, revoked or expired token; 409 FLEET_INVITATION_ACCOUNT_EXISTS when the address already has a portal account (sign in and accept the invitation); 400 WEAK_PASSWORD.',
        operationId: 'portalRegisterWithFleetInvitation',
        security: [],
        body: zodSchema(registerBody),
        response: {
          200: successResponse,
          400: errorWith(
            'Invalid token or weak password',
            [ERROR_CODES.INVALID_TOKEN, ERROR_CODES.WEAK_PASSWORD, ERROR_CODES.VALIDATION_ERROR],
            weakPasswordFields,
          ),
          409: errorWith('The address already has an account', [
            ERROR_CODES.FLEET_INVITATION_ACCOUNT_EXISTS,
          ]),
        },
      },
    },
    async (request) => {
      const body = request.body as z.infer<typeof registerBody>;
      await registerWithFleetInvitation(body, request.log);
      return { success: true };
    },
  );
}
