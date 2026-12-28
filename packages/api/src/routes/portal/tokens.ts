// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  RFID_CARD_NUMBER_MAX,
  RFID_CARD_NUMBER_MIN,
  RFID_CARD_NUMBER_PATTERN,
} from '@evtivity/lib/rfid-card-number';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { eq, desc, and } from 'drizzle-orm';
import { db, isDriverRfidSelfServiceEnabled, isFleetEnabled } from '@evtivity/database';
import { driverTokens, fleets } from '@evtivity/database';
import { PORTAL_ID_TOKEN_TYPES } from '@evtivity/lib/id-token-types';
import { isVehicleShapedTokenValue } from '@evtivity/lib/vehicle-id';
import * as tokenService from '../../services/token.service.js';
import { zodSchema } from '../../lib/zod-schema.js';
import { ID_PARAMS } from '../../lib/id-validation.js';
import {
  errorResponse,
  arrayResponse,
  itemResponse,
  successResponse,
  errorWith,
} from '../../lib/response-schemas.js';
import { ERROR_CODES } from '../../lib/error-codes.generated.js';
import type { DriverJwtPayload } from '../../plugins/auth.js';
import { tokenLabelSchema } from '../../lib/token-label.js';

// Driver-facing subset of the OCPP IdToken types (PORTAL_ID_TOKEN_TYPES):
// no CSMS-issued, system or payment terminal type, and no vehicle id type.
const portalTokenTypeSchema = z.enum(PORTAL_ID_TOKEN_TYPES as unknown as [string, ...string[]]);

const tokenItem = z
  .object({
    id: z.string().describe('Driver token ID (nanoid prefixed with dtk_)'),
    driverId: z.string().nullable().describe('Owning driver ID'),
    idToken: z.string().max(255).describe('RFID card UID or token identifier'),
    tokenType: z.string().max(20).describe('OCPP IdToken type'),
    label: z.string().nullable().describe('Free-text label of the card, null if none'),
    isActive: z.boolean().describe('Whether the token is currently active'),
    expiresAt: z.coerce
      .date()
      .nullable()
      .describe('Expiry set by the operator, null when the token does not expire'),
    blockedByOperator: z
      .boolean()
      .describe(
        'True when the operator deactivated the token: only the operator can reactivate it',
      ),
    managedByFleet: z
      .boolean()
      .describe(
        'True for a fleet RFID card: the fleet manages it and the driver cannot change it (403 TOKEN_MANAGED_BY_FLEET)',
      ),
    fleetName: z
      .string()
      .nullable()
      .describe(
        'Name of the fleet that manages the card, null for the driver own card and while Fleets is off',
      ),
    refusedAtStations: z
      .boolean()
      .describe(
        'True for a fleet RFID card while Fleets is off: stations refuse it until fleet management is turned on again',
      ),
    createdAt: z.coerce.date().describe('Timestamp the token was registered'),
  })
  .loose();

const labelSchema = tokenLabelSchema('Free-text label of the card, e.g. "Company RFID card"');

const createTokenBody = z.object({
  idToken: z
    .string()
    .min(RFID_CARD_NUMBER_MIN)
    .max(RFID_CARD_NUMBER_MAX)
    .regex(RFID_CARD_NUMBER_PATTERN, 'Must be alphanumeric (dashes allowed)')
    // A MAC address (12 hex digits) or VIN shape is a vehicle id, never a card
    // UID: such a card would take the car's 1.6 Autocharge starts.
    .refine((v) => !isVehicleShapedTokenValue(v), {
      error: 'This is the ID of a vehicle, not the number of an RFID card',
    })
    .describe(
      'RFID card identifier. A value with a MAC address (12 hex digits) or VIN (17 characters) shape answers 400',
    ),
  tokenType: portalTokenTypeSchema
    .default('ISO14443')
    .describe('OCPP IdToken type (defaults to ISO14443)'),
  label: labelSchema.nullable().optional(),
});

// At least one of the two: the handler answers 400 for neither (a refine
// would not reach the JSON schema Fastify validates with).
const updateTokenBody = z.object({
  isActive: z.boolean().optional().describe('Whether the token is active'),
  label: labelSchema.nullable().optional(),
});

const tokenParams = z.object({
  id: ID_PARAMS.driverTokenId.describe('Driver token ID'),
});

const portalTokenColumns = {
  id: driverTokens.id,
  driverId: driverTokens.driverId,
  idToken: driverTokens.idToken,
  tokenType: driverTokens.tokenType,
  label: driverTokens.label,
  isActive: driverTokens.isActive,
  expiresAt: driverTokens.expiresAt,
  deactivatedBy: driverTokens.deactivatedBy,
  fleetId: driverTokens.fleetId,
  fleetName: fleets.name,
  createdAt: driverTokens.createdAt,
};

interface PortalTokenRow {
  id: string;
  driverId: string | null;
  idToken: string;
  tokenType: string;
  label: string | null;
  isActive: boolean;
  expiresAt: Date | null;
  deactivatedBy: string | null;
  fleetId: string | null;
  fleetName?: string | null;
  createdAt: Date;
}

/**
 * The driver-facing shape: who deactivated a card becomes whether the driver can
 * undo it. While Fleets is off a fleet card names no fleet and shows as refused.
 */
function toPortalToken(row: PortalTokenRow, fleetOn: boolean) {
  return {
    id: row.id,
    driverId: row.driverId,
    idToken: row.idToken,
    tokenType: row.tokenType,
    label: row.label,
    isActive: row.isActive,
    expiresAt: row.expiresAt,
    blockedByOperator: !row.isActive && row.deactivatedBy !== 'driver',
    managedByFleet: row.fleetId != null,
    fleetName: fleetOn ? (row.fleetName ?? null) : null,
    refusedAtStations: row.fleetId != null && !fleetOn,
    createdAt: row.createdAt,
  };
}

/** The driver's own token, or null: another driver's token answers like a missing one. */
async function findOwnToken(id: string, driverId: string): Promise<PortalTokenRow | null> {
  const [row] = await db
    .select(portalTokenColumns)
    .from(driverTokens)
    .leftJoin(fleets, eq(driverTokens.fleetId, fleets.id))
    .where(and(eq(driverTokens.id, id), eq(driverTokens.driverId, driverId)));
  return row ?? null;
}

const SELF_SERVICE_DISABLED = {
  error: 'Your operator manages your RFID cards',
  code: 'RFID_SELF_SERVICE_DISABLED',
} as const;

const MANAGED_BY_FLEET = {
  error: 'The fleet manages this RFID card',
  code: 'TOKEN_MANAGED_BY_FLEET',
} as const;

const SELF_SERVICE_RULE =
  ' While the operator manages the cards (portal.rfidSelfServiceEnabled off) every driver change answers 403 RFID_SELF_SERVICE_DISABLED, before any token lookup, so the answer is the same for any token id.';

/**
 * Answers 403 RFID_SELF_SERVICE_DISABLED while drivers do not manage their own
 * cards. Runs before any token lookup, so a refused request tells nothing about
 * a token id or a card value. The token service refuses the same writes too,
 * for a setting that changes between this check and the write.
 */
async function refusedWhileReadOnly(reply: FastifyReply): Promise<boolean> {
  if (await isDriverRfidSelfServiceEnabled()) return false;
  await reply.status(403).send(SELF_SERVICE_DISABLED);
  return true;
}

export function portalTokenRoutes(app: FastifyInstance): void {
  app.get(
    '/portal/tokens',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Tokens'],
        summary: 'List driver RFID tokens',
        operationId: 'portalListTokens',
        security: [{ bearerAuth: [] }],
        response: { 200: arrayResponse(tokenItem) },
      },
    },
    async (request) => {
      const { driverId } = request.user as DriverJwtPayload;
      const rows = await db
        .select(portalTokenColumns)
        .from(driverTokens)
        .leftJoin(fleets, eq(driverTokens.fleetId, fleets.id))
        .where(eq(driverTokens.driverId, driverId))
        .orderBy(desc(driverTokens.createdAt), desc(driverTokens.id));
      const fleetOn = await isFleetEnabled({ failClosed: true });
      return rows.map((row) => toPortalToken(row, fleetOn));
    },
  );

  app.post(
    '/portal/tokens',
    {
      onRequest: [app.authenticateDriver],
      // Rate-limit per-driver to defeat token-enumeration probing via the 409
      // duplicate response. A real driver registers a card or two; an attacker
      // would need to probe many (idToken, tokenType) pairs to enumerate.
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['Portal Tokens'],
        summary: 'Add RFID card',
        description:
          "Registers a card on the driver account. Adding a card the driver removed earlier reactivates it; a card the operator deactivated answers 403 TOKEN_BLOCKED_BY_OPERATOR. Vehicle id types (VIN, EVCCID, MacAddress) and a value with a MAC address or VIN shape answer 400: a vehicle is added on the Vehicles page or claimed from a session. A value that is another driver's vehicle id answers 409 VEHICLE_ID_IN_USE." +
          SELF_SERVICE_RULE,
        operationId: 'portalCreateToken',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createTokenBody),
        response: {
          201: itemResponse(tokenItem),
          400: errorWith('Validation error, or the number has the shape of a vehicle id', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.TOKEN_IS_VEHICLE_ID,
          ]),
          403: errorWith('The operator deactivated this card, or manages the cards', [
            ERROR_CODES.TOKEN_BLOCKED_BY_OPERATOR,
            ERROR_CODES.RFID_SELF_SERVICE_DISABLED,
            ERROR_CODES.TOKEN_MANAGED_BY_FLEET,
          ]),
          409: errorResponse,
          429: errorResponse,
        },
      },
    },
    async (request, reply) => {
      const { driverId } = request.user as DriverJwtPayload;
      const body = request.body as z.infer<typeof createTokenBody>;
      if (await refusedWhileReadOnly(reply)) return;

      try {
        const token = await tokenService.createToken(
          {
            driverId,
            idToken: body.idToken,
            tokenType: body.tokenType,
            label: body.label,
          },
          { type: 'driver', driverId },
        );
        if (token == null) throw new Error('Token insert returned no row');
        await reply
          .status(201)
          .send(toPortalToken(token, await isFleetEnabled({ failClosed: true })));
      } catch (err) {
        if (err instanceof tokenService.RfidSelfServiceDisabledError) {
          await reply.status(403).send(SELF_SERVICE_DISABLED);
          return;
        }
        if (err instanceof tokenService.TokenManagedByFleetError) {
          await reply.status(403).send(MANAGED_BY_FLEET);
          return;
        }
        // Only a card already on this driver's account can be operator
        // blocked here (re-adding it reactivates it), so the answer tells the
        // driver nothing about other drivers' cards.
        if (err instanceof tokenService.PncContractTokenError) {
          await reply.status(403).send({
            error: 'This RFID card was deactivated by the operator',
            code: 'TOKEN_BLOCKED_BY_OPERATOR',
          });
          return;
        }
        if (err instanceof tokenService.TokenReactivationBlockedError) {
          await reply.status(403).send({
            error: 'This RFID card was deactivated by the operator',
            code: 'TOKEN_BLOCKED_BY_OPERATOR',
          });
          return;
        }
        if (err instanceof tokenService.VehicleShapedCardError) {
          await reply.status(400).send({
            error: 'This is the ID of a vehicle, not the number of an RFID card',
            code: 'TOKEN_IS_VEHICLE_ID',
          });
          return;
        }
        if (err instanceof tokenService.VehicleIdTokenInUseError) {
          await reply
            .status(409)
            .send({ error: 'Cannot register this token', code: 'VEHICLE_ID_IN_USE' });
          return;
        }
        if (err instanceof tokenService.DuplicateTokenError) {
          // Generic message + code so the response cannot be used to enumerate
          // other drivers' cards. Operator side gets the same code but with
          // surrounding admin context the cardholder doesn't have.
          await reply
            .status(409)
            .send({ error: 'Cannot register this token', code: 'TOKEN_DUPLICATE' });
          return;
        }
        throw err;
      }
    },
  );

  app.patch(
    '/portal/tokens/:id',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Tokens'],
        summary: 'Update RFID card status or label',
        description:
          'Deactivates, reactivates or renames one of the driver cards. The driver can reactivate only a card the driver deactivated: a card the operator deactivated answers 403 TOKEN_BLOCKED_BY_OPERATOR. Renaming changes no status and works on any own card except a fleet card: a card a fleet manages answers 403 TOKEN_MANAGED_BY_FLEET. A body without isActive and label answers 400.' +
          SELF_SERVICE_RULE,
        operationId: 'portalUpdateToken',
        security: [{ bearerAuth: [] }],
        params: zodSchema(tokenParams),
        body: zodSchema(updateTokenBody),
        response: {
          200: itemResponse(tokenItem),
          400: errorWith('Validation error', [ERROR_CODES.VALIDATION_ERROR]),
          403: errorWith('The operator deactivated this card, or manages the cards', [
            ERROR_CODES.TOKEN_BLOCKED_BY_OPERATOR,
            ERROR_CODES.RFID_SELF_SERVICE_DISABLED,
            ERROR_CODES.TOKEN_MANAGED_BY_FLEET,
          ]),
          404: errorWith('Token not found', [ERROR_CODES.TOKEN_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { driverId } = request.user as DriverJwtPayload;
      const { id } = request.params as z.infer<typeof tokenParams>;
      const body = request.body as z.infer<typeof updateTokenBody>;
      if (body.isActive === undefined && body.label === undefined) {
        await reply
          .status(400)
          .send({ error: 'Send isActive, label or both', code: 'VALIDATION_ERROR' });
        return;
      }
      if (await refusedWhileReadOnly(reply)) return;

      // Another driver's token answers 404 like a missing one, so token ids
      // cannot be probed.
      const own = await findOwnToken(id, driverId);
      if (own == null) {
        await reply.status(404).send({ error: 'Token not found', code: 'TOKEN_NOT_FOUND' });
        return;
      }
      if (own.fleetId != null) {
        await reply.status(403).send(MANAGED_BY_FLEET);
        return;
      }
      // Only what changes is sent: no change means no audit row and no
      // notification.
      const changes: { isActive?: boolean; label?: string | null } = {};
      if (body.isActive !== undefined && body.isActive !== own.isActive) {
        changes.isActive = body.isActive;
      }
      const label = tokenService.normalizeTokenLabel(body.label);
      if (label !== undefined && label !== own.label) changes.label = label;
      if (Object.keys(changes).length === 0) {
        return toPortalToken(own, await isFleetEnabled({ failClosed: true }));
      }

      try {
        // Null: the card moved to another driver or the driver was erased or
        // deactivated after the read above (decided on the locked row).
        const updated = await tokenService.updateToken(id, changes, { type: 'driver', driverId });
        if (updated == null) {
          await reply.status(404).send({ error: 'Token not found', code: 'TOKEN_NOT_FOUND' });
          return;
        }
      } catch (err) {
        if (err instanceof tokenService.RfidSelfServiceDisabledError) {
          await reply.status(403).send(SELF_SERVICE_DISABLED);
          return;
        }
        if (err instanceof tokenService.TokenManagedByFleetError) {
          await reply.status(403).send(MANAGED_BY_FLEET);
          return;
        }
        if (err instanceof tokenService.PncContractTokenError) {
          await reply.status(403).send({
            error: 'This RFID card was deactivated by the operator',
            code: 'TOKEN_BLOCKED_BY_OPERATOR',
          });
          return;
        }
        if (err instanceof tokenService.TokenReactivationBlockedError) {
          await reply.status(403).send({
            error: 'This RFID card was deactivated by the operator',
            code: 'TOKEN_BLOCKED_BY_OPERATOR',
          });
          return;
        }
        throw err;
      }
      const row = await findOwnToken(id, driverId);
      if (row == null) {
        await reply.status(404).send({ error: 'Token not found', code: 'TOKEN_NOT_FOUND' });
        return;
      }
      return toPortalToken(row, await isFleetEnabled({ failClosed: true }));
    },
  );

  // Drivers cannot hard-delete tokens because the historical session records
  // (via charging_sessions.token_id) and the audit trail need to remain
  // referenceable. The portal "remove" action deactivates instead. Operators
  // hit the operator route for true deletion.
  app.delete(
    '/portal/tokens/:id',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Tokens'],
        summary: 'Deactivate (soft-delete) an RFID card',
        description:
          'Removes one of the driver cards by deactivating it. A card a fleet manages answers 403 TOKEN_MANAGED_BY_FLEET.' +
          SELF_SERVICE_RULE,
        operationId: 'portalDeleteToken',
        security: [{ bearerAuth: [] }],
        params: zodSchema(tokenParams),
        response: {
          200: successResponse,
          403: errorWith('The operator or a fleet manages the card', [
            ERROR_CODES.RFID_SELF_SERVICE_DISABLED,
            ERROR_CODES.TOKEN_MANAGED_BY_FLEET,
          ]),
          404: errorWith('Token not found', [ERROR_CODES.TOKEN_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { driverId } = request.user as DriverJwtPayload;
      const { id } = request.params as z.infer<typeof tokenParams>;
      if (await refusedWhileReadOnly(reply)) return;

      // Another driver's token answers 404 like a missing one.
      const own = await findOwnToken(id, driverId);
      if (own == null) {
        await reply.status(404).send({ error: 'Token not found', code: 'TOKEN_NOT_FOUND' });
        return;
      }
      if (own.fleetId != null) {
        await reply.status(403).send(MANAGED_BY_FLEET);
        return;
      }
      // Already inactive: nothing to remove, and an operator's reason and
      // block stay as they are.
      if (!own.isActive) return { success: true };

      try {
        await tokenService.updateToken(
          id,
          { isActive: false, revokedReason: 'Removed by driver' },
          { type: 'driver', driverId },
        );
      } catch (err) {
        if (err instanceof tokenService.RfidSelfServiceDisabledError) {
          await reply.status(403).send(SELF_SERVICE_DISABLED);
          return;
        }
        if (err instanceof tokenService.TokenManagedByFleetError) {
          await reply.status(403).send(MANAGED_BY_FLEET);
          return;
        }
        throw err;
      }

      return { success: true };
    },
  );
}
