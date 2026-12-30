// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { FIRMWARE_URL_PATTERN, OCPP_COMMAND_RESPONSE_TIMEOUT_MS } from '@evtivity/lib';
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ActionRegistry,
  type ActionName,
  ActionRegistry16,
  type ActionName16,
} from '@evtivity/ocpp-protocol';
import {
  awaitPubSubReply,
  isOcpp21OnlyAction,
  OCPP_COMMAND_RESULTS_CHANNEL,
  publishOcppCommand,
} from '@evtivity/lib';
import { eq, and, desc, gte, isNull, sql } from 'drizzle-orm';
import {
  db,
  stationConfigurations,
  stationAuditLog,
  localAuthListAuditLog,
  writeAudit,
  isLocalControllerEnabled,
  authorizeAttempts,
} from '@evtivity/database';
import { zodSchema } from '../lib/zod-schema.js';
import { itemResponse, errorResponse } from '../lib/response-schemas.js';
import { ocppCommandQueued, ocppCommandQueuedBody } from '../lib/ocpp-command-queued.js';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { getAuditActor } from '../lib/audit-actor.js';
import { certificatesOnly } from '../lib/certificate-only.js';
import { assertFirmwareSignature } from '../lib/firmware-signature.js';
import {
  assertMaskableUrlPasswords,
  assertNoStationCredentialWrite,
} from '../lib/station-credential-guard.js';
import {
  isReservedProfileId,
  maxExternalConstraintsIdByIdentity,
  reservedProfileIdMessage,
} from '../lib/charging-profile-id.js';
import { loadManagementProfileConflict } from '../lib/load-management-profile-conflict.js';
import { claimRawLocalListSend } from '../lib/local-list-sync.js';
import { remoteStartPaymentProblem } from '../lib/remote-start-payment.js';

// --- v21 type imports ---
import {
  resetEnum as resetEnumV21,
  operationalStatusEnum,
  evseType,
  messageTriggerEnum as messageTriggerEnumV21,
  updateEnum,
  authorizationData,
  chargingProfileType as chargingProfileTypeV21,
  clearChargingProfileType,
  chargingRateUnitEnum as chargingRateUnitEnumV21,
  firmwareType,
  idTokenType,
  certificateSigningUseEnum,
  installCertificateUseEnum,
  certificateHashDataType,
  getCertificateIdUseEnum,
  reportBaseEnum,
  componentVariableType,
  componentCriterionEnum,
  monitoringBaseEnum,
  setMonitoringDataType,
  monitoringCriterionEnum,
  networkConnectionProfileType,
  messageInfoType,
  messagePriorityEnum,
  messageStateEnum,
  tariffType,
  getVariableDataType,
  setVariableDataType,
  logEnum,
  logParametersType,
  derControlEnum,
  derCurveType,
  enterServiceType,
  fixedPFType,
  fixedVarType,
  freqDroopType,
  gradientType,
  limitMaxDischargeType,
  chargingProfileCriterionType,
  chargingScheduleUpdateType,
  constantStreamDataType,
  periodicEventStreamParamsType,
} from '../lib/ocpp-zod-types-v21.js';

// --- v16 type imports ---
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import {
  ocppCommandPayloadPermission,
  ocppCommandRoutePermissions,
} from '@evtivity/lib/ocpp-command-permissions';
import {
  resetTypeEnum as resetTypeEnumV16,
  availabilityTypeEnum,
  messageTriggerEnum as messageTriggerEnumV16,
  updateTypeEnum,
  authorizationDataType,
  chargingProfileType as chargingProfileTypeV16,
  chargingProfilePurposeEnum as chargingProfilePurposeEnumV16,
  chargingRateUnitEnum as chargingRateUnitEnumV16,
} from '../lib/ocpp-zod-types-v16.js';
import { findCommandStation } from '../lib/command-station.js';
import { stationAnswer } from '../lib/station-command-audit.js';
import { ocppVersionMismatchReason } from '../lib/ocpp-version-mismatch.js';

const REMOTE_START_ACTIONS: ReadonlySet<string> = new Set([
  'RequestStartTransaction',
  'RemoteStartTransaction',
]);

/**
 * Commands for a person who stands at the station now. Sent on a later reconnect they would start
 * a session on somebody's RFID card, or open a connector, with nobody there: an offline station
 * answers 409 STATION_OFFLINE, as for the driver portal and roaming partners.
 */
const NEVER_QUEUED_ACTIONS: ReadonlySet<string> = new Set([
  ...REMOTE_START_ACTIONS,
  'UnlockConnector',
]);

/**
 * Commands that start an installation. A Local Controller takes them from its own update route
 * alone, which decides by its platform and release (`updateLocation`). Every command route, and so
 * the AI assistant and MCP, sends through `dispatchCommandRaw`; a firmware campaign targets
 * operator stations only.
 */
const INSTALL_ACTIONS: ReadonlySet<string> = new Set(['UpdateFirmware', 'SignedUpdateFirmware']);

// ---------------------------------------------------------------------------
// Shared response schemas
// ---------------------------------------------------------------------------

const ocppCommandSuccess = z
  .object({
    status: z.string().describe('Command outcome status (typically "accepted")'),
    stationId: z.string().describe('Target station OCPP ID'),
    action: z.string().describe('OCPP action that was dispatched'),
    response: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Raw OCPP response payload from the station'),
    refusedReason: z
      .string()
      .optional()
      .describe(
        'Set when the CSMS refused the authorization of a remote start, which the station then rejected: the reason of the Authorize Log, for example account_credit_limit',
      ),
    start: z
      .object({
        idToken: z.string().describe('The RFID card or ID the start was sent with'),
        requestedAt: z.string().describe('When it was sent, ISO 8601'),
      })
      .optional()
      .describe(
        'Set for a remote start the station accepted. A station may authorize the ID afterwards: GET /v1/authorize-attempts with stationId, idToken and from has the decision',
      ),
  })
  .loose();

const ocppCommandError = z
  .object({
    status: z.string().describe('Failure status (e.g., "timeout", "error")'),
    code: z.string().describe('Stable error code (e.g., COMMAND_TIMEOUT, COMMAND_ERROR)'),
    stationId: z.string().describe('Target station OCPP ID'),
    action: z.string().describe('OCPP action that was dispatched'),
    error: z.string().describe('Human-readable error message'),
  })
  .loose();

interface CommandResult {
  commandId: string;
  response?: Record<string, unknown>;
  error?: string;
  queued?: boolean;
  timedOut?: boolean;
  offline?: boolean;
  code?: string;
}

const commandResponses = {
  200: itemResponse(ocppCommandSuccess),
  202: itemResponse(ocppCommandQueued),
  400: errorResponse,
  403: errorResponse,
  404: errorResponse,
  409: errorResponse,
  // An unexpected error answers from the error handler, without the command fields.
  500: itemResponse(ocppCommandError.partial({ status: true, stationId: true, action: true })),
  502: itemResponse(ocppCommandError),
  504: itemResponse(ocppCommandError),
};

// ---------------------------------------------------------------------------
// Helper: raw dispatch that returns a result object (no reply coupling)
// ---------------------------------------------------------------------------

interface DispatchResult {
  code: number;
  body: Record<string, unknown>;
}

// Cap on the JSON-serialized payload size we store in the audit row.
// Big OCPP payloads (SendLocalList with thousands of tokens,
// SetChargingProfile with full schedules) can easily exceed 100KB; storing
// them verbatim in every audit row bloats station_audit_log and slows
// snapshot backups. The action + outcome are what compliance actually
// needs; the full payload remains in the OCPP message log if forensics
// need it.
const MAX_AUDIT_PAYLOAD_BYTES = 16 * 1024;

function truncatedAuditPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const serialized = JSON.stringify(payload);
  if (serialized.length <= MAX_AUDIT_PAYLOAD_BYTES) return payload;
  return {
    _truncated: true,
    _originalBytes: serialized.length,
    _maxBytes: MAX_AUDIT_PAYLOAD_BYTES,
  };
}

async function recordCommandAudit(
  app: FastifyInstance,
  actor: ReturnType<typeof getAuditActor>,
  stationInternalId: string | null,
  action: string,
  payload: Record<string, unknown>,
  outcome: string,
  response?: unknown,
): Promise<void> {
  // Skip when we never resolved the station's internal id -- this happens
  // on chunked dispatch continuations (subsequent chunks skip site access)
  // and we don't want a flood of audit rows for one logical operation.
  if (stationInternalId == null) return;
  try {
    await writeAudit(
      { table: stationAuditLog, idColumn: 'station_id' },
      {
        entityId: stationInternalId,
        entityIdSnapshot: stationInternalId,
        // A Reset has its own action so a station's resets are easy to find.
        action: action === 'Reset' ? 'reset_triggered' : 'command_dispatched',
        ...actor,
        notes: `${action} (${outcome})`,
        after: { action, payload: truncatedAuditPayload(payload), outcome },
      },
      db,
      app.log,
    );
    // A successful GetLocalListVersion reads the station's local list
    // version: recorded on the station's local auth list history too.
    if (action === 'GetLocalListVersion' && response != null) {
      const body = response as Record<string, unknown>;
      // 2.1 answers versionNumber, 1.6 listVersion.
      const listVersion = body['versionNumber'] ?? body['listVersion'] ?? null;
      await writeAudit(
        { table: localAuthListAuditLog, idColumn: 'station_id' },
        {
          entityId: stationInternalId,
          entityIdSnapshot: stationInternalId,
          action: 'pulled',
          ...actor,
          after: { listVersion },
        },
        db,
        app.log,
      );
    }
  } catch (err: unknown) {
    // Audit failures must not break the command response. Log at warn so
    // it surfaces in ops monitoring without affecting the operator.
    app.log.warn({ err, stationInternalId, action }, 'Failed to write command audit log');
  }
}

async function dispatchCommandRaw(
  app: FastifyInstance,
  userId: string,
  actor: ReturnType<typeof getAuditActor>,
  stationId: string,
  action: string,
  payload: Record<string, unknown>,
  ocppVersion?: 'ocpp1.6' | 'ocpp2.1',
  options?: {
    skipValidation?: boolean;
    skipSiteAccess?: boolean;
    readsTokens?: () => Promise<boolean>;
  },
): Promise<DispatchResult> {
  const pubsub = getPubSub();

  if (options?.skipValidation !== true) {
    let entry: { validateRequest: (p: unknown) => boolean & { errors?: unknown } } | undefined;
    if (ocppVersion != null) {
      const is16 = ocppVersion === 'ocpp1.6';
      const registry = is16 ? ActionRegistry16 : ActionRegistry;
      entry = registry[action as ActionName & ActionName16];
    } else {
      entry =
        (ActionRegistry as Record<string, typeof entry>)[action] ??
        (ActionRegistry16 as Record<string, typeof entry>)[action];
    }
    if (entry == null) {
      return { code: 400, body: { error: 'Unknown OCPP action', code: 'UNKNOWN_ACTION', action } };
    }

    const valid = entry.validateRequest(payload);
    if (!valid) {
      return {
        code: 400,
        body: {
          error: 'Invalid OCPP payload',
          code: 'INVALID_PAYLOAD',
          action,
          validationErrors: (entry.validateRequest as { errors?: unknown }).errors,
        },
      };
    }
  }

  // Resolve the station's internal (nanoid) id so we can audit-log the
  // dispatch below. Also serves the site-access check for users who have
  // restricted site visibility.
  let stationInternalId: string | null = null;
  if (options?.skipSiteAccess !== true) {
    const station = await findCommandStation(userId, stationId);
    if (station == null) {
      return {
        code: 404,
        body: { error: 'Station not found', code: 'STATION_NOT_FOUND' },
      };
    }
    // While Local Controllers are off, no command reaches a controller row.
    if (station.kind === 'local_controller' && !(await isLocalControllerEnabled())) {
      return {
        code: 400,
        body: {
          error: 'Local controllers are turned off in Settings',
          code: 'LOCAL_CONTROLLER_DISABLED',
        },
      };
    }
    if (station.kind === 'local_controller' && INSTALL_ACTIONS.has(action)) {
      return {
        code: 409,
        body: {
          error:
            'A Local Controller is updated with POST /v1/local-controllers/{id}/firmware-update, not with this command',
          code: 'LOCAL_CONTROLLER_COMMAND_REFUSED',
          action,
        },
      };
    }
    // A versioned command is sent as is, so a 2.1 message to a 1.6 station (or
    // the reverse) would reach a real charger as an unknown action.
    if (
      ocppVersion != null &&
      station.ocppProtocol != null &&
      (ocppVersion === 'ocpp1.6') !== (station.ocppProtocol === 'ocpp1.6')
    ) {
      return {
        code: 400,
        body: {
          error: `This is an ${ocppVersion} command but the station uses ${station.ocppProtocol}`,
          code: 'OCPP_VERSION_MISMATCH',
          action,
        },
      };
    }
    // A 2.0.1 station takes the v21 command routes for the actions both
    // versions define; an action only 2.1 defines would never reach it.
    if (station.ocppProtocol === 'ocpp2.0.1' && isOcpp21OnlyAction(action)) {
      return {
        code: 400,
        body: {
          error: `${action} is defined in OCPP 2.1 only and the station uses ocpp2.0.1`,
          code: 'OCPP_VERSION_MISMATCH',
          action,
        },
      };
    }
    stationInternalId = station.id;
  }

  if (action === 'SetChargingProfile') {
    // K01.FR.81: a 2.1 station rejects a profile id at or below its
    // MaxExternalConstraintsId. 1.6 has no such variable.
    let maxExternalId: number | null = null;
    if (ocppVersion !== 'ocpp1.6') {
      const profileId = (payload['chargingProfile'] as { id?: unknown } | undefined)?.id;
      if (typeof profileId === 'number') {
        maxExternalId = await maxExternalConstraintsIdByIdentity(stationId);
        if (isReservedProfileId(profileId, maxExternalId) && maxExternalId != null) {
          return {
            code: 400,
            body: {
              error: reservedProfileIdMessage(profileId, maxExternalId),
              code: 'CHARGING_PROFILE_ID_RESERVED',
              action,
            },
          };
        }
      }
    }
    // 1.6 has no MaxExternalConstraintsId; a 2.x value read above is reused.
    const conflict = await loadManagementProfileConflict(
      stationId,
      action,
      payload,
      ocppVersion === 'ocpp1.6'
        ? { maxExternalId: null }
        : maxExternalId != null
          ? { maxExternalId }
          : {},
    );
    if (conflict != null) {
      return {
        code: 400,
        body: { error: conflict, code: 'CHARGING_PROFILE_LOAD_MANAGED', action },
      };
    }
  }

  if (
    action === 'ClearChargingProfile' ||
    action === 'UsePriorityCharging' ||
    action === 'RequestStartTransaction' ||
    action === 'RemoteStartTransaction'
  ) {
    const conflict = await loadManagementProfileConflict(stationId, action, payload);
    if (conflict != null) {
      return {
        code: 400,
        body: { error: conflict, code: 'CHARGING_PROFILE_LOAD_MANAGED', action },
      };
    }
  }

  const paymentProblem =
    action === 'RequestStartTransaction' || action === 'RemoteStartTransaction'
      ? await remoteStartPaymentProblem(stationId, payload, app.log)
      : null;
  if (paymentProblem === 'provider_unavailable') {
    return {
      code: 409,
      body: {
        error: 'The selected payment provider cannot be used, so nobody can pay for this start',
        code: 'PAYMENT_PROVIDER_UNAVAILABLE',
        action,
      },
    };
  }
  if (paymentProblem === 'no_payment_method') {
    return {
      code: 400,
      body: {
        error: 'The driver has no payment method and charging here is not free',
        code: 'PAYMENT_METHOD_REQUIRED',
        action,
      },
    };
  }

  // A list the push did not build: the next push cannot trust the stored list.
  // It takes the push lease while it goes out, so a push cannot build a
  // Differential on a list read before this one landed.
  let releaseLocalList: (() => Promise<void>) | null = null;
  if (action === 'SendLocalList') {
    const claim = await claimRawLocalListSend(stationId);
    if (claim === 'busy') {
      return {
        code: 409,
        body: {
          error: 'A local list push to this station is in progress',
          code: 'LOCAL_LIST_PUSH_IN_PROGRESS',
          action,
        },
      };
    }
    releaseLocalList = claim;
  }

  const commandId = crypto.randomUUID();
  // A little earlier: the database has a clock of its own.
  const requestedAt = new Date(Date.now() - 2000);
  app.log.info({ commandId, stationId, action }, 'OCPP command requested');

  try {
    const reply = await awaitPubSubReply<CommandResult>(pubsub, {
      replyChannel: OCPP_COMMAND_RESULTS_CHANNEL,
      commandId,
      timeoutMs: OCPP_COMMAND_RESPONSE_TIMEOUT_MS,
      send: () =>
        publishOcppCommand(pubsub, {
          commandId,
          stationId,
          action,
          payload,
          version: ocppVersion,
          ...(NEVER_QUEUED_ACTIONS.has(action) ? { noQueue: true } : {}),
        }),
    });
    const result: CommandResult = reply ?? {
      commandId,
      error: 'No response within 35s',
      timedOut: true,
    };

    // The CommandListener publishes { queued: true } when the station is
    // not connected to any OCPP pod -- the command is held in
    // offline_command_queue and dispatched on next reconnect. Surface that
    // explicitly with 202 Accepted so the operator UI can render a
    // "queued" badge instead of a generic command-failed state.
    if (result.queued === true) {
      void recordCommandAudit(
        app,
        actor,
        stationInternalId,
        action,
        payload,
        'queued (station offline)',
      );
      return {
        code: 202,
        body: ocppCommandQueuedBody(stationId, action, result.error),
      };
    }

    if (result.offline === true) {
      void recordCommandAudit(app, actor, stationInternalId, action, payload, 'offline, not sent');
      return {
        code: 409,
        body: { error: 'Station is offline, the command was not sent', code: 'STATION_OFFLINE' },
      };
    }

    // Refused by the OCPP server before sending: the station's OCPP version
    // (2.0.1) cannot express the command. Not a station error.
    const refusal = ocppVersionMismatchReason(result);
    if (refusal != null) {
      void recordCommandAudit(
        app,
        actor,
        stationInternalId,
        action,
        payload,
        `refused: ${refusal}`,
      );
      return { code: 400, body: { error: refusal, code: 'OCPP_VERSION_MISMATCH', action } };
    }

    if (result.error != null) {
      const isTimeout = result.timedOut === true;
      void recordCommandAudit(
        app,
        actor,
        stationInternalId,
        action,
        payload,
        isTimeout ? 'timeout' : `error: ${result.error}`,
      );
      return {
        code: isTimeout ? 504 : 502,
        body: {
          status: isTimeout ? 'timeout' : 'error',
          code: isTimeout ? 'COMMAND_TIMEOUT' : 'COMMAND_ERROR',
          stationId,
          action,
          error: result.error,
        },
      };
    }

    void recordCommandAudit(
      app,
      actor,
      stationInternalId,
      action,
      payload,
      stationAnswer(result.response),
      result.response ?? {},
    );
    return {
      code: 200,
      body: {
        status: 'accepted',
        stationId,
        action,
        response: result.response,
        ...(REMOTE_START_ACTIONS.has(action)
          ? await startFacts(app, stationId, payload, result.response, {
              since: requestedAt,
              readsTokens: options?.readsTokens,
            })
          : {}),
      },
    };
  } catch (err: unknown) {
    app.log.error({ commandId, error: err }, 'Command listener error');
    return {
      code: 500,
      body: {
        status: 'error',
        code: 'INTERNAL_ERROR',
        stationId,
        action,
        error: 'Internal server error',
      },
    };
  } finally {
    if (releaseLocalList != null) await releaseLocalList();
  }
}

/**
 * What the CSMS knows about a remote start. A station that authorizes the RFID card first rejects
 * the command with a code only (NoCredit); the Authorize Log has the reason. One that accepts it
 * may authorize later, when the cable is plugged in: the reply says what to look for.
 * `stationId` is the OCPP identity, as the Authorize Log keeps it. For a caller with `tokens:read`,
 * the permission of that log.
 */
async function startFacts(
  app: FastifyInstance,
  stationId: string,
  payload: Record<string, unknown>,
  response: unknown,
  { since, readsTokens }: { since: Date; readsTokens: (() => Promise<boolean>) | undefined },
): Promise<{ refusedReason?: string; start?: { idToken: string; requestedAt: string } }> {
  const status = (response as { status?: unknown } | null | undefined)?.status;
  const idToken =
    (payload['idToken'] as { idToken?: unknown } | undefined)?.idToken ?? payload['idTag'];
  if (typeof idToken !== 'string' || (await readsTokens?.()) !== true) return {};
  if (status === 'Accepted') return { start: { idToken, requestedAt: since.toISOString() } };
  if (status !== 'Rejected') return {};
  try {
    const [attempt] = await db
      .select({ outcome: authorizeAttempts.outcome, reason: authorizeAttempts.reason })
      .from(authorizeAttempts)
      .where(
        and(
          eq(authorizeAttempts.stationId, stationId),
          // A station may present the ID in other letters than it was sent.
          sql`lower(${authorizeAttempts.idToken}) = lower(${idToken})`,
          gte(authorizeAttempts.createdAt, since),
        ),
      )
      .orderBy(desc(authorizeAttempts.id))
      .limit(1);
    if (attempt == null || attempt.outcome === 'accepted' || attempt.reason == null) return {};
    return { refusedReason: attempt.reason };
  } catch (err) {
    app.log.warn({ err, stationId }, 'Reason of a refused remote start not read');
    return {};
  }
}

// ---------------------------------------------------------------------------
// Helper: dispatch a command and wait for a result (sends reply)
// ---------------------------------------------------------------------------

async function dispatchCommand(
  app: FastifyInstance,
  request: FastifyRequest,
  reply: {
    status: (code: number) => { send: (body: unknown) => Promise<unknown> };
  },
  stationId: string,
  action: string,
  payload: Record<string, unknown>,
  ocppVersion?: 'ocpp1.6' | 'ocpp2.1',
): Promise<unknown> {
  const { userId } = request.user as { userId: string };
  const actor = getAuditActor(request);
  const result = await dispatchCommandRaw(
    app,
    userId,
    actor,
    stationId,
    action,
    payload,
    ocppVersion,
    { readsTokens: () => requestHasPermission(request, 'tokens:read') },
  );
  return reply.status(result.code).send(result.body);
}

/** Checks the secure firmware update fields of an UpdateFirmware / SignedUpdateFirmware body. */
function validateFirmwarePayload(payload: Record<string, unknown>): void {
  const firmware = payload['firmware'] as
    | { signingCertificate?: string; signature?: string }
    | undefined;
  assertFirmwareSignature(firmware?.signingCertificate, firmware?.signature);
}

// ---------------------------------------------------------------------------
// Helper: register a typed command route
// ---------------------------------------------------------------------------

function commandRoute(
  app: FastifyInstance,
  version: 'v21' | 'v16',
  commandName: string,
  ocppVersion: 'ocpp2.1' | 'ocpp1.6',
  summary: string,
  bodySchema: z.ZodType,
  description: string,
  validatePayload?: (payload: Record<string, unknown>) => void,
): void {
  app.post(
    `/ocpp/commands/${version}/${commandName}`,
    {
      // stations:write plus the feature permission of the action.
      onRequest: [authorize(...ocppCommandRoutePermissions(commandName))],
      schema: {
        tags: [`OCPP ${version === 'v21' ? '2.1' : '1.6'} Commands`],
        summary,
        description,
        operationId: `ocpp${version}_${commandName}`,
        security: [{ bearerAuth: [] }],
        body: zodSchema(bodySchema),
        response: commandResponses,
      },
    },
    async (request, reply) => {
      const body = request.body as { stationId: string } & Record<string, unknown>;
      const { stationId, ...payload } = body;
      // Station passwords change only through the station security service (P3).
      assertNoStationCredentialWrite(commandName, payload);
      // A file transfer URL password every stored copy can mask.
      assertMaskableUrlPasswords(payload);
      // A certificate signing trigger is a certificate action, a sign-in certificate configuration.
      const payloadPermission = ocppCommandPayloadPermission(commandName, payload);
      if (payloadPermission != null && !(await requestHasPermission(request, payloadPermission))) {
        return reply
          .status(403)
          .send({ error: 'Insufficient permissions', code: 'INSUFFICIENT_PERMISSIONS' });
      }
      // A certificate goes to the station alone, never with its private key.
      if (commandName === 'InstallCertificate') {
        payload['certificate'] = certificatesOnly(payload['certificate'] as string);
      }
      if (commandName === 'CertificateSigned') {
        payload['certificateChain'] = certificatesOnly(payload['certificateChain'] as string);
      }
      validatePayload?.(payload);
      return dispatchCommand(
        app,
        request,
        reply as unknown as {
          status: (code: number) => { send: (body: unknown) => Promise<unknown> };
        },
        stationId,
        commandName,
        payload,
        ocppVersion,
      );
    },
  );
}

// ---------------------------------------------------------------------------
// stationId field (shared across all command bodies)
// ---------------------------------------------------------------------------

const stationIdField = z.string().describe('Target station OCPP ID');

// ===========================================================================
// OCPP 2.1 Command Body Schemas
// ===========================================================================

const resetV21Body = z.object({
  stationId: stationIdField,
  type: resetEnumV21.describe('Reset type'),
  evseId: z.number().int().optional().describe('EVSE ID (omit for whole station)'),
});

const requestStartTransactionV21Body = z.object({
  stationId: stationIdField,
  remoteStartId: z.number().int().describe('Remote start ID'),
  idToken: idTokenType.describe('ID token for authorization'),
  evseId: z.number().int().optional().describe('EVSE ID'),
  groupIdToken: idTokenType.optional().describe('Group ID token'),
  chargingProfile: chargingProfileTypeV21.optional().describe('Charging profile'),
});

const requestStopTransactionV21Body = z.object({
  stationId: stationIdField,
  transactionId: z.string().describe('Transaction ID to stop'),
});

const getTransactionStatusV21Body = z.object({
  stationId: stationIdField,
  transactionId: z.string().optional().describe('Transaction ID to query status for'),
});

const changeAvailabilityV21Body = z.object({
  stationId: stationIdField,
  operationalStatus: operationalStatusEnum.describe('Operational status'),
  evse: evseType.optional().describe('Target EVSE (omit for whole station)'),
});

const unlockConnectorV21Body = z.object({
  stationId: stationIdField,
  evseId: z.number().int().describe('EVSE ID'),
  connectorId: z.number().int().describe('Connector ID'),
});

const triggerMessageV21Body = z.object({
  stationId: stationIdField,
  requestedMessage: messageTriggerEnumV21.describe('Message type to trigger'),
  evse: evseType.optional().describe('Target EVSE'),
  customTrigger: z.string().optional().describe('Custom trigger identifier'),
});

const getLocalListVersionV21Body = z.object({
  stationId: stationIdField,
});

const sendLocalListV21Body = z.object({
  stationId: stationIdField,
  versionNumber: z.number().int().describe('List version number'),
  updateType: updateEnum.describe('Update type (Differential or Full)'),
  localAuthorizationList: z.array(authorizationData).optional().describe('Authorization entries'),
});

const setChargingProfileV21Body = z.object({
  stationId: stationIdField,
  evseId: z.number().int().describe('EVSE ID'),
  chargingProfile: chargingProfileTypeV21.describe('Charging profile to set'),
});

const clearChargingProfileV21Body = z.object({
  stationId: stationIdField,
  chargingProfileId: z.number().int().optional().describe('Charging profile ID to clear'),
  chargingProfileCriteria: clearChargingProfileType.optional().describe('Criteria for clearing'),
});

const getChargingProfilesV21Body = z.object({
  stationId: stationIdField,
  requestId: z.number().int().describe('Request ID'),
  evseId: z.number().int().optional().describe('EVSE ID (0 = grid connection, omit for all)'),
  chargingProfile: chargingProfileCriterionType.describe('Charging profile filter criteria'),
});

const getCompositeScheduleV21Body = z.object({
  stationId: stationIdField,
  duration: z.number().int().describe('Duration in seconds'),
  evseId: z.number().int().describe('EVSE ID'),
  chargingRateUnit: chargingRateUnitEnumV21.optional().describe('Preferred rate unit'),
});

const clearCacheV21Body = z.object({
  stationId: stationIdField,
});

/**
 * A file transfer URL is at most 2000 characters, as the OCPP 2.1 schemas
 * bound GetLog `remoteLocation`, UpdateFirmware and PublishFirmware
 * `location`; the 1.6 GetDiagnostics and UpdateFirmware `location` have no
 * schema bound and take the same one here. It also keeps every URL well
 * under the URL password scan bound (`MAX_URL_SCAN_LENGTH`).
 */
const FILE_TRANSFER_URL_MAX = 2000;

const updateFirmwareV21Body = z.object({
  stationId: stationIdField,
  requestId: z.number().int().describe('Request ID'),
  firmware: firmwareType
    .extend({
      location: z
        .string()
        .max(FILE_TRANSFER_URL_MAX)
        .regex(FIRMWARE_URL_PATTERN)
        .describe('URL of the firmware (http, https, ftp, ftps or sftp).'),
    })
    .describe('Firmware details'),
  retries: z.number().int().optional().describe('Number of retries'),
  retryInterval: z.number().int().optional().describe('Seconds between retries'),
});

const reserveNowV21Body = z.object({
  stationId: stationIdField,
  id: z.number().int().describe('Reservation ID'),
  expiryDateTime: z.string().describe('ISO 8601 reservation expiry'),
  idToken: idTokenType.describe('ID token for reservation'),
  connectorType: z.string().optional().describe('Connector type filter'),
  evseId: z.number().int().optional().describe('EVSE ID'),
  groupIdToken: idTokenType.optional().describe('Group ID token'),
});

const cancelReservationV21Body = z.object({
  stationId: stationIdField,
  reservationId: z.number().int().describe('Reservation ID to cancel'),
});

const dataTransferV21Body = z.object({
  stationId: stationIdField,
  vendorId: z.string().describe('Vendor identifier'),
  messageId: z.string().optional().describe('Message identifier'),
  data: z.unknown().optional().describe('Data payload'),
});

const getVariablesV21Body = z.object({
  stationId: stationIdField,
  getVariableData: z.array(getVariableDataType).describe('Variables to get'),
});

const setVariablesV21Body = z.object({
  stationId: stationIdField,
  setVariableData: z.array(setVariableDataType).describe('Variables to set'),
});

const getLogV21Body = z.object({
  stationId: stationIdField,
  logType: logEnum.describe('Log type'),
  requestId: z.number().int().describe('Request ID'),
  log: logParametersType
    .extend({
      remoteLocation: z
        .string()
        .max(FILE_TRANSFER_URL_MAX)
        .describe('The URL of the location at the remote system where the log should be stored.'),
    })
    .describe('Log parameters'),
  retries: z.number().int().optional().describe('Number of retries'),
  retryInterval: z.number().int().optional().describe('Seconds between retries'),
});

const certificateSignedV21Body = z.object({
  stationId: stationIdField,
  certificateChain: z.string().describe('PEM encoded certificate chain'),
  certificateType: certificateSigningUseEnum.optional().describe('Certificate type'),
  requestId: z.number().int().optional().describe('Request ID from SignCertificate'),
});

const installCertificateV21Body = z.object({
  stationId: stationIdField,
  certificateType: installCertificateUseEnum.describe('Certificate type to install'),
  certificate: z.string().describe('PEM encoded certificate'),
});

const deleteCertificateV21Body = z.object({
  stationId: stationIdField,
  certificateHashData: certificateHashDataType.describe('Certificate hash data'),
});

const getInstalledCertificateIdsV21Body = z.object({
  stationId: stationIdField,
  certificateType: z
    .array(getCertificateIdUseEnum)
    .optional()
    .describe('Certificate types to query'),
});

const getBaseReportV21Body = z.object({
  stationId: stationIdField,
  requestId: z.number().int().describe('Request ID'),
  reportBase: reportBaseEnum.describe('Report base type'),
});

const getReportV21Body = z.object({
  stationId: stationIdField,
  requestId: z.number().int().describe('Request ID'),
  componentVariable: z
    .array(componentVariableType)
    .optional()
    .describe('Component variables to report'),
  componentCriteria: z
    .array(componentCriterionEnum)
    .optional()
    .describe('Component criteria filter'),
});

const setMonitoringBaseV21Body = z.object({
  stationId: stationIdField,
  monitoringBase: monitoringBaseEnum.describe('Monitoring base to set'),
});

const setMonitoringLevelV21Body = z.object({
  stationId: stationIdField,
  severity: z.number().int().describe('Severity level (0-9)'),
});

const setVariableMonitoringV21Body = z.object({
  stationId: stationIdField,
  setMonitoringData: z.array(setMonitoringDataType).describe('Monitoring data to set'),
});

const clearVariableMonitoringV21Body = z.object({
  stationId: stationIdField,
  id: z.array(z.number().int()).describe('Monitor IDs to clear'),
});

const getMonitoringReportV21Body = z.object({
  stationId: stationIdField,
  requestId: z.number().int().describe('Request ID'),
  componentVariable: z
    .array(componentVariableType)
    .optional()
    .describe('Component variables to report'),
  monitoringCriteria: z
    .array(monitoringCriterionEnum)
    .optional()
    .describe('Monitoring criteria filter'),
});

const setNetworkProfileV21Body = z.object({
  stationId: stationIdField,
  configurationSlot: z.number().int().describe('Configuration slot number'),
  connectionData: networkConnectionProfileType.describe('Network connection profile'),
});

const setDisplayMessageV21Body = z.object({
  stationId: stationIdField,
  message: messageInfoType.describe('Display message to set'),
});

const getDisplayMessagesV21Body = z.object({
  stationId: stationIdField,
  requestId: z.number().int().describe('Request ID'),
  id: z.array(z.number().int()).optional().describe('Message IDs to query'),
  priority: messagePriorityEnum.optional().describe('Priority filter'),
  state: messageStateEnum.optional().describe('State filter'),
});

const clearDisplayMessageV21Body = z.object({
  stationId: stationIdField,
  id: z.number().int().describe('Display message ID to clear'),
});

const setDefaultTariffV21Body = z.object({
  stationId: stationIdField,
  evseId: z.number().int().describe('EVSE ID'),
  tariff: tariffType.describe('Tariff to set'),
});

const getTariffsV21Body = z.object({
  stationId: stationIdField,
  evseId: z.number().int().describe('EVSE ID'),
});

const clearTariffsV21Body = z.object({
  stationId: stationIdField,
  tariffIds: z.array(z.string()).max(100).optional().describe('Tariff IDs to clear'),
  evseId: z.number().int().optional().describe('EVSE ID'),
});

const changeTransactionTariffV21Body = z.object({
  stationId: stationIdField,
  transactionId: z.string().describe('Transaction ID'),
  tariff: tariffType.describe('New tariff'),
});

const customerInformationV21Body = z.object({
  stationId: stationIdField,
  requestId: z.number().int().describe('Request ID'),
  report: z.boolean().describe('Request report'),
  clear: z.boolean().describe('Clear customer info'),
  customerIdentifier: z.string().optional().describe('Customer identifier'),
  idToken: idTokenType.optional().describe('ID token'),
  customerCertificate: certificateHashDataType.optional().describe('Customer certificate hash'),
});

const costUpdatedV21Body = z.object({
  stationId: stationIdField,
  totalCost: z.number().min(0).describe('Total cost in major currency units'),
  transactionId: z.string().min(1).max(36).describe('Transaction ID'),
});

const usePriorityChargingV21Body = z.object({
  stationId: stationIdField,
  transactionId: z.string().describe('Transaction ID'),
  activate: z.boolean().describe('Activate or deactivate priority charging'),
});

const updateDynamicScheduleV21Body = z.object({
  stationId: stationIdField,
  chargingProfileId: z.number().int().describe('Charging profile ID'),
  scheduleUpdate: chargingScheduleUpdateType.describe('Schedule update'),
});

const publishFirmwareV21Body = z.object({
  stationId: stationIdField,
  location: z.string().max(FILE_TRANSFER_URL_MAX).describe('URI of firmware image'),
  checksum: z.string().describe('MD5 checksum of firmware'),
  requestId: z.number().int().describe('Request ID'),
  retries: z.number().int().optional().describe('Number of retries'),
  retryInterval: z.number().int().optional().describe('Seconds between retries'),
});

const unpublishFirmwareV21Body = z.object({
  stationId: stationIdField,
  checksum: z.string().describe('MD5 checksum of firmware to unpublish'),
});

const afrrSignalV21Body = z.object({
  stationId: stationIdField,
  timestamp: z.string().describe('ISO 8601 timestamp'),
  signal: z.number().int().describe('AFRR signal value'),
});

const setDERControlV21Body = z.object({
  stationId: stationIdField,
  isDefault: z.boolean().describe('Is default control'),
  controlId: z.string().describe('Control ID'),
  controlType: derControlEnum.describe('DER control type'),
  curve: derCurveType.optional().describe('DER curve'),
  enterService: enterServiceType.optional().describe('Enter service settings'),
  fixedPFAbsorb: fixedPFType.optional().describe('Fixed power factor absorb'),
  fixedPFInject: fixedPFType.optional().describe('Fixed power factor inject'),
  fixedVar: fixedVarType.optional().describe('Fixed var settings'),
  freqDroop: freqDroopType.optional().describe('Frequency droop settings'),
  gradient: gradientType.optional().describe('Gradient settings'),
  limitMaxDischarge: limitMaxDischargeType.optional().describe('Max discharge limit'),
});

const getDERControlV21Body = z.object({
  stationId: stationIdField,
  requestId: z.number().int().describe('Request ID'),
  isDefault: z.boolean().optional().describe('Filter by default'),
  controlType: derControlEnum.optional().describe('Filter by control type'),
  controlId: z.string().optional().describe('Filter by control ID'),
});

const clearDERControlV21Body = z.object({
  stationId: stationIdField,
  isDefault: z.boolean().describe('Clear default controls'),
  controlType: derControlEnum.optional().describe('Control type to clear'),
  controlId: z.string().optional().describe('Control ID to clear'),
});

const openPeriodicEventStreamV21Body = z.object({
  stationId: stationIdField,
  constantStreamData: constantStreamDataType.describe('Stream configuration'),
});

const closePeriodicEventStreamV21Body = z.object({
  stationId: stationIdField,
  id: z.number().int().describe('Stream ID to close'),
});

const adjustPeriodicEventStreamV21Body = z.object({
  stationId: stationIdField,
  id: z.number().int().describe('Stream ID to adjust'),
  params: periodicEventStreamParamsType.describe('New stream parameters'),
});

const getPeriodicEventStreamV21Body = z.object({
  stationId: stationIdField,
});

const requestBatterySwapV21Body = z.object({
  stationId: stationIdField,
  requestId: z.number().int().describe('Request ID'),
  idToken: idTokenType.describe('ID token'),
});

const vatNumberValidationV21Body = z.object({
  stationId: stationIdField,
  vatNumber: z.string().describe('VAT number to validate'),
  evseId: z.number().int().optional().describe('EVSE ID'),
});

// ===========================================================================
// OCPP 1.6 Command Body Schemas
// ===========================================================================

const remoteStartTransactionV16Body = z.object({
  stationId: stationIdField,
  connectorId: z.number().int().optional().describe('Connector ID'),
  idTag: z.string().max(20).describe('ID tag for authorization'),
  chargingProfile: chargingProfileTypeV16.optional().describe('Charging profile'),
});

const remoteStopTransactionV16Body = z.object({
  stationId: stationIdField,
  transactionId: z.number().int().describe('Transaction ID to stop'),
});

const resetV16Body = z.object({
  stationId: stationIdField,
  type: resetTypeEnumV16.describe('Reset type'),
});

const changeAvailabilityV16Body = z.object({
  stationId: stationIdField,
  connectorId: z.number().int().describe('Connector ID (0 = charge point)'),
  type: availabilityTypeEnum.describe('Availability type'),
});

const unlockConnectorV16Body = z.object({
  stationId: stationIdField,
  connectorId: z.number().int().describe('Connector ID to unlock'),
});

const triggerMessageV16Body = z.object({
  stationId: stationIdField,
  requestedMessage: messageTriggerEnumV16.describe('Message type to trigger'),
  connectorId: z.number().int().optional().describe('Connector ID'),
});

const getLocalListVersionV16Body = z.object({
  stationId: stationIdField,
});

const sendLocalListV16Body = z.object({
  stationId: stationIdField,
  listVersion: z.number().int().describe('List version number'),
  updateType: updateTypeEnum.describe('Update type (Differential or Full)'),
  localAuthorizationList: z
    .array(authorizationDataType)
    .optional()
    .describe('Authorization entries'),
});

const setChargingProfileV16Body = z.object({
  stationId: stationIdField,
  connectorId: z.number().int().describe('Connector ID'),
  csChargingProfiles: chargingProfileTypeV16.describe('Charging profile to set'),
});

const clearChargingProfileV16Body = z.object({
  stationId: stationIdField,
  id: z.number().int().optional().describe('Charging profile ID'),
  connectorId: z.number().int().optional().describe('Connector ID'),
  chargingProfilePurpose: chargingProfilePurposeEnumV16
    .optional()
    .describe('Profile purpose filter'),
  stackLevel: z.number().int().optional().describe('Stack level filter'),
});

const getCompositeScheduleV16Body = z.object({
  stationId: stationIdField,
  connectorId: z.number().int().describe('Connector ID'),
  duration: z.number().int().describe('Duration in seconds'),
  chargingRateUnit: chargingRateUnitEnumV16.optional().describe('Preferred rate unit'),
});

const clearCacheV16Body = z.object({
  stationId: stationIdField,
});

const updateFirmwareV16Body = z.object({
  stationId: stationIdField,
  location: z
    .string()
    .max(FILE_TRANSFER_URL_MAX)
    .regex(FIRMWARE_URL_PATTERN)
    .describe('URL of the firmware image (http, https, ftp, ftps or sftp)'),
  retrieveDate: z.string().describe('ISO 8601 retrieve date'),
  retries: z.number().int().optional().describe('Number of retries'),
  retryInterval: z.number().int().optional().describe('Seconds between retries'),
});

const reserveNowV16Body = z.object({
  stationId: stationIdField,
  connectorId: z.number().int().describe('Connector ID'),
  expiryDate: z.string().describe('ISO 8601 reservation expiry'),
  idTag: z.string().max(20).describe('ID tag for reservation'),
  parentIdTag: z.string().max(20).optional().describe('Parent ID tag'),
  reservationId: z.number().int().describe('Reservation ID'),
});

const cancelReservationV16Body = z.object({
  stationId: stationIdField,
  reservationId: z.number().int().describe('Reservation ID to cancel'),
});

const dataTransferV16Body = z.object({
  stationId: stationIdField,
  vendorId: z.string().max(255).describe('Vendor identifier'),
  messageId: z.string().max(50).optional().describe('Message identifier'),
  data: z.string().optional().describe('Data payload'),
});

const getConfigurationV16Body = z.object({
  stationId: stationIdField,
  key: z.array(z.string().max(50)).optional().describe('Keys to retrieve'),
});

const changeConfigurationV16Body = z.object({
  stationId: stationIdField,
  key: z.string().max(50).describe('Configuration key'),
  value: z.string().max(500).describe('Configuration value'),
});

const getDiagnosticsV16Body = z.object({
  stationId: stationIdField,
  location: z.string().max(FILE_TRANSFER_URL_MAX).describe('URI for diagnostics upload'),
  retries: z.number().int().optional().describe('Number of retries'),
  retryInterval: z.number().int().optional().describe('Seconds between retries'),
  startTime: z.string().optional().describe('ISO 8601 log start time'),
  stopTime: z.string().optional().describe('ISO 8601 log end time'),
});

// --- OCPP 1.6 Security Extension Commands ---

const signedUpdateFirmwareV16Body = z.object({
  stationId: stationIdField,
  requestId: z.number().int().describe('Request ID'),
  firmware: z
    .object({
      location: z
        .string()
        .max(512)
        .regex(FIRMWARE_URL_PATTERN)
        .describe('URL of the firmware image (http, https, ftp, ftps or sftp)'),
      retrieveDateTime: z.string().describe('ISO 8601 retrieve date'),
      installDateTime: z.string().optional().describe('ISO 8601 install date'),
      signingCertificate: z.string().max(5500).describe('PEM signing certificate'),
      signature: z.string().max(800).describe('Base64 encoded firmware signature'),
    })
    .describe('Signed firmware details'),
  retries: z.number().int().optional().describe('Number of retries'),
  retryInterval: z.number().int().optional().describe('Seconds between retries'),
});

const extendedTriggerMessageV16Body = z.object({
  stationId: stationIdField,
  requestedMessage: z
    .enum([
      'BootNotification',
      'LogStatusNotification',
      'FirmwareStatusNotification',
      'Heartbeat',
      'MeterValues',
      'SignChargePointCertificate',
      'StatusNotification',
    ])
    .describe('Message type to trigger'),
  connectorId: z.number().int().optional().describe('Connector ID'),
});

const certificateSignedV16Body = z.object({
  stationId: stationIdField,
  certificateChain: z.string().describe('PEM encoded certificate chain'),
});

const installCertificateV16Body = z.object({
  stationId: stationIdField,
  certificateType: z
    .enum(['CentralSystemRootCertificate', 'ManufacturerRootCertificate'])
    .describe('Certificate type to install'),
  certificate: z.string().max(5500).describe('PEM encoded certificate'),
});

const deleteCertificateV16Body = z.object({
  stationId: stationIdField,
  certificateHashData: z
    .object({
      hashAlgorithm: z.enum(['SHA256', 'SHA384', 'SHA512']).describe('Hash algorithm'),
      issuerNameHash: z.string().max(128).describe('Issuer name hash'),
      issuerKeyHash: z.string().max(128).describe('Issuer key hash'),
      serialNumber: z.string().max(40).describe('Certificate serial number'),
    })
    .describe('Certificate hash data'),
});

const getInstalledCertificateIdsV16Body = z.object({
  stationId: stationIdField,
  certificateType: z
    .enum(['CentralSystemRootCertificate', 'ManufacturerRootCertificate'])
    .describe('Certificate type to query'),
});

const getLogV16Body = z.object({
  stationId: stationIdField,
  logType: z.enum(['DiagnosticsLog', 'SecurityLog']).describe('Log type'),
  requestId: z.number().int().describe('Request ID'),
  log: z
    .object({
      remoteLocation: z.string().max(512).describe('URI for log upload'),
      oldestTimestamp: z.string().optional().describe('ISO 8601 oldest log entry'),
      latestTimestamp: z.string().optional().describe('ISO 8601 latest log entry'),
    })
    .describe('Log parameters'),
  retries: z.number().int().optional().describe('Number of retries'),
  retryInterval: z.number().int().optional().describe('Seconds between retries'),
});

// ===========================================================================
// Route registration
// ===========================================================================

export function ocppCommandRoutes(app: FastifyInstance): void {
  // -------------------------------------------------------------------------
  // OCPP 2.1 Commands
  // -------------------------------------------------------------------------

  commandRoute(
    app,
    'v21',
    'Reset',
    'ocpp2.1',
    'Reset a station',
    resetV21Body,
    'Reboots the station via OCPP Reset. Type Immediate cycles the station now; OnIdle waits until no active transaction; ImmediateAndResume resumes the transaction after reboot. Stations may take seconds to minutes to reconnect.',
  );

  commandRoute(
    app,
    'v21',
    'RequestStartTransaction',
    'ocpp2.1',
    'Request to start a transaction',
    requestStartTransactionV21Body,
    'Sends RequestStartTransaction to start a charging session remotely. The command is dispatched asynchronously via Redis pub/sub; the API blocks until the station responds (max 35s). The station answer comes back with HTTP 200 in `response`, also when it is Rejected (e.g., transaction already in progress, EVSE unavailable). 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'RequestStopTransaction',
    'ocpp2.1',
    'Request to stop a transaction',
    requestStopTransactionV21Body,
    'Sends RequestStopTransaction to stop an active charging session. The transactionId in the payload must match an active transaction on the station. The station answer comes back with HTTP 200 in `response`, also when it is Rejected (e.g., transactionId not found). 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetTransactionStatus',
    'ocpp2.1',
    'Get status of a transaction',
    getTransactionStatusV21Body,
    'Queries the station for the status of a specific transaction or all ongoing transactions. The response indicates whether messages are still in the offline queue and whether the transaction is active. Returns 504 on timeout.',
  );

  commandRoute(
    app,
    'v21',
    'ChangeAvailability',
    'ocpp2.1',
    'Change station or EVSE availability',
    changeAvailabilityV21Body,
    'Sets the operational status (Operative or Inoperative) of the whole station or a specific EVSE. If a transaction is active on the targeted EVSE, the station may return Scheduled and apply the change after the transaction ends. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'UnlockConnector',
    'ocpp2.1',
    'Unlock a connector',
    unlockConnectorV21Body,
    'Forces the station to mechanically unlock a connector, typically used when a cable is stuck. Stops any active transaction on the connector first. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'TriggerMessage',
    'ocpp2.1',
    'Trigger a message from station',
    triggerMessageV21Body,
    'Asks the station to proactively send a specific OCPP message (e.g., BootNotification, StatusNotification, MeterValues, SignChargingStationCertificate). Useful for refreshing CSMS state on demand. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetLocalListVersion',
    'ocpp2.1',
    'Get local authorization list version',
    getLocalListVersionV21Body,
    'Returns the version number of the local authorization list currently stored on the station. A version of 0 means no list is loaded. Used to decide whether SendLocalList Differential or Full is required. Returns 504 on timeout.',
  );

  commandRoute(
    app,
    'v21',
    'SendLocalList',
    'ocpp2.1',
    'Send local authorization list',
    sendLocalListV21Body,
    'Pushes a local authorization list (Full or Differential update) to the station so it can authorize tokens while offline. The station enforces ItemsPerMessageSendLocalList; callers must split larger lists themselves. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'SetChargingProfile',
    'ocpp2.1',
    'Set a charging profile',
    setChargingProfileV21Body,
    'Installs a charging profile (e.g., ChargingStationMaxProfile, TxDefaultProfile, TxProfile) on the station to limit power per the schedule. Profiles stack by purpose and stackLevel; the station enforces the most restrictive limit. On a station load management manages, a ChargingStationMaxProfile at stack level 1 or above, or a profile with the load management profile id, is refused with 400 CHARGING_PROFILE_LOAD_MANAGED. The station answer comes back with HTTP 200 in `response`, also when it is Rejected (e.g., invalid schedule). 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'ClearChargingProfile',
    'ocpp2.1',
    'Clear charging profiles',
    clearChargingProfileV21Body,
    'Removes one or more charging profiles from the station, optionally filtered by profile ID, purpose, stack level, or EVSE. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetChargingProfiles',
    'ocpp2.1',
    'Get charging profiles from station',
    getChargingProfilesV21Body,
    'Asks the station to report installed charging profiles matching the given criteria. The station responds Accepted synchronously, then streams ReportChargingProfiles messages asynchronously. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetCompositeSchedule',
    'ocpp2.1',
    'Get composite charging schedule',
    getCompositeScheduleV21Body,
    'Asks the station to compute and return the merged power schedule from all active charging profiles for the given EVSE and duration. Useful for verifying the effective limit a connected EV will see. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'ClearCache',
    'ocpp2.1',
    'Clear authorization cache',
    clearCacheV21Body,
    'Wipes the station-side authorization cache so previously cached idTokens must re-authorize against the CSMS on next presentation. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'UpdateFirmware',
    'ocpp2.1',
    'Update station firmware',
    updateFirmwareV21Body,
    'Instructs the station to download and install firmware from the given URI at the scheduled time. For a secure firmware update (L01) set firmware.signingCertificate (PEM) and firmware.signature (base64) together; 400 VALIDATION_ERROR when only one is set or either is malformed. The station replies Accepted/Rejected synchronously, then streams FirmwareStatusNotification messages as it downloads, installs, and reboots. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time. 409 LOCAL_CONTROLLER_COMMAND_REFUSED for a Local Controller, which has an update route of its own.',
    validateFirmwarePayload,
  );

  commandRoute(
    app,
    'v21',
    'ReserveNow',
    'ocpp2.1',
    'Create a reservation',
    reserveNowV21Body,
    'Reserves an EVSE (or any EVSE matching connectorType) for a specific idToken until expiryDateTime. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time. Reservations are released automatically when the EV plugs in or expiry passes.',
  );

  commandRoute(
    app,
    'v21',
    'CancelReservation',
    'ocpp2.1',
    'Cancel a reservation',
    cancelReservationV21Body,
    'Cancels a previously created reservation by ID. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'DataTransfer',
    'ocpp2.1',
    'Send a vendor-specific data transfer',
    dataTransferV21Body,
    'Sends a vendor-specific payload to the station using the OCPP DataTransfer extension mechanism. Use vendorId and messageId to match the station vendor implementation. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  // GetVariables needs custom handling to respect ItemsPerMessageGetVariables limit.
  // The CSMS must split requests that exceed the station's reported limit.
  app.post(
    '/ocpp/commands/v21/GetVariables',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['OCPP 2.1 Commands'],
        summary: 'Get station variables',
        description:
          'Reads one or more OCPP 2.1 configuration variables from the station. The CSMS must respect the station-reported ItemsPerMessageGetVariables limit; this endpoint splits requests automatically and aggregates the results. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
        operationId: 'ocppv21_GetVariables',
        security: [{ bearerAuth: [] }],
        body: zodSchema(getVariablesV21Body),
        response: commandResponses,
      },
    },
    async (request, reply) => {
      const body = request.body as { stationId: string; getVariableData: unknown[] };
      const { stationId, ...payload } = body;
      const { userId } = request.user as { userId: string };
      const actor = getAuditActor(request);
      const getVariableData = payload.getVariableData;

      // The site check comes first, before any read of the station's
      // settings: a station outside the caller's
      // sites answers like an unknown one.
      const station = await findCommandStation(userId, stationId);
      if (station == null) {
        return reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
      }

      let itemsPerMessage = getVariableData.length; // default: no splitting
      // B06.FR.05: the limit is DeviceDataCtrlr.ItemsPerMessage[GetVariables] (Actual).
      // Other instances (GetReport) are different variables with their own limits.
      const [match] = await db
        .select({ value: stationConfigurations.value })
        .from(stationConfigurations)
        .where(
          and(
            eq(stationConfigurations.stationId, station.id),
            eq(stationConfigurations.component, 'DeviceDataCtrlr'),
            isNull(stationConfigurations.instance),
            isNull(stationConfigurations.evseId),
            isNull(stationConfigurations.connectorId),
            eq(stationConfigurations.variable, 'ItemsPerMessage'),
            eq(stationConfigurations.variableInstance, 'GetVariables'),
            eq(stationConfigurations.attributeType, 'Actual'),
          ),
        )
        .limit(1);
      if (match?.value != null) {
        const parsed = parseInt(match.value, 10);
        if (!isNaN(parsed) && parsed > 0) {
          itemsPerMessage = parsed;
        }
      }

      // If within limit, dispatch as a single command
      if (getVariableData.length <= itemsPerMessage) {
        const result = await dispatchCommandRaw(
          app,
          userId,
          actor,
          stationId,
          'GetVariables',
          payload,
          'ocpp2.1',
        );
        return reply.status(result.code as 200).send(result.body);
      }

      // Split into chunks and dispatch sequentially, aggregating results
      const chunks: unknown[][] = [];
      for (let i = 0; i < getVariableData.length; i += itemsPerMessage) {
        chunks.push(getVariableData.slice(i, i + itemsPerMessage));
      }

      const allResults: unknown[] = [];
      for (let i = 0; i < chunks.length; i++) {
        const chunkPayload = { getVariableData: chunks[i] };
        const result = await dispatchCommandRaw(
          app,
          userId,
          actor,
          stationId,
          'GetVariables',
          chunkPayload,
          'ocpp2.1',
          // Skip validation and site access on subsequent chunks (already checked on first)
          i > 0 ? { skipValidation: true, skipSiteAccess: true } : undefined,
        );
        if (result.code !== 200) {
          return reply.status(result.code as 502).send(result.body);
        }
        const response = result.body['response'] as Record<string, unknown> | undefined;
        const getVariableResult = response?.['getVariableResult'];
        if (Array.isArray(getVariableResult)) {
          allResults.push(...(getVariableResult as Record<string, unknown>[]));
        }
      }

      return reply.status(200).send({
        status: 'accepted',
        stationId,
        action: 'GetVariables',
        response: { getVariableResult: allResults },
      });
    },
  );

  commandRoute(
    app,
    'v21',
    'SetVariables',
    'ocpp2.1',
    'Set station variables',
    setVariablesV21Body,
    'Sets one or more OCPP 2.1 configuration variables on the station. A write to SecurityCtrlr.BasicAuthPassword is refused with 400 STATION_CREDENTIALS_ROUTE_REQUIRED: change station passwords with POST /v1/stations/{id}/credentials, which keeps the stored password hash in step with the station. The CSMS must respect the station-reported ItemsPerMessageSetVariables limit; oversized batches must be split by the caller. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetLog',
    'ocpp2.1',
    'Request log upload from station',
    getLogV21Body,
    'Asks the station to upload diagnostics or security logs to the given remote location (HTTP/HTTPS/FTP). The station replies Accepted/Rejected synchronously, then streams LogStatusNotification messages as it uploads. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'CertificateSigned',
    'ocpp2.1',
    'Send signed certificate to station',
    certificateSignedV21Body,
    'Delivers a signed certificate chain to the station in response to its earlier SignCertificate request. Used for charging-station mTLS certificates (SP3 renewal) and V2G contract certificates. A charging station certificate also needs settings.stationConfig:write. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'InstallCertificate',
    'ocpp2.1',
    'Install a CA certificate on station',
    installCertificateV21Body,
    'Installs a root CA certificate (CSMS root, Manufacturer root, V2G root, MO root) into the station trust store. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time. Stations enforce a vendor-specific maximum number of installed certificates.',
  );

  commandRoute(
    app,
    'v21',
    'DeleteCertificate',
    'ocpp2.1',
    'Delete a certificate from station',
    deleteCertificateV21Body,
    'Removes an installed certificate from the station, identified by its issuer name hash, issuer key hash, and serial number. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetInstalledCertificateIds',
    'ocpp2.1',
    'Query installed certificate IDs',
    getInstalledCertificateIdsV21Body,
    'Lists the installed certificates on the station with their hash data, optionally filtered by certificate type. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetBaseReport',
    'ocpp2.1',
    'Get base report from station',
    getBaseReportV21Body,
    'Asks the station to report its full configuration baseline (ConfigurationInventory, FullInventory, or SummaryInventory). The station replies Accepted synchronously, then streams NotifyReport messages with the data. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetReport',
    'ocpp2.1',
    'Get detailed report from station',
    getReportV21Body,
    'Asks the station to report a custom subset of components and variables matching the given criteria. The station replies Accepted synchronously, then streams NotifyReport messages with the matching data. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'SetMonitoringBase',
    'ocpp2.1',
    'Set monitoring base configuration',
    setMonitoringBaseV21Body,
    'Activates a built-in monitoring baseline on the station (All, FactoryDefault, or HardWiredOnly). Replaces any active monitoring rules. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'SetMonitoringLevel',
    'ocpp2.1',
    'Set monitoring severity level',
    setMonitoringLevelV21Body,
    'Sets the minimum severity level (0 = Danger to 9 = Debug) at which the station emits NotifyEvent monitoring messages. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'SetVariableMonitoring',
    'ocpp2.1',
    'Set variable monitoring rules',
    setVariableMonitoringV21Body,
    'Installs threshold, delta, or periodic monitoring rules on specific component variables. The station fires NotifyEvent when rules trigger. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'ClearVariableMonitoring',
    'ocpp2.1',
    'Clear variable monitoring rules',
    clearVariableMonitoringV21Body,
    'Removes one or more variable monitoring rules from the station by monitor ID. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetMonitoringReport',
    'ocpp2.1',
    'Get monitoring report',
    getMonitoringReportV21Body,
    'Asks the station to report installed monitoring rules matching the given component variables and criteria. The station replies Accepted synchronously, then streams NotifyMonitoringReport messages. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'SetNetworkProfile',
    'ocpp2.1',
    'Set network connection profile',
    setNetworkProfileV21Body,
    'Configures a network connection profile (e.g., OCPP server URL, security profile, APN) for the station to use on next boot. A profile with connectionData.basicAuthPassword is refused with 400 STATION_CREDENTIALS_ROUTE_REQUIRED: change station passwords and security profiles with POST /v1/stations/{id}/credentials and PATCH /v1/stations/{id}. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time. The station applies the profile after a reset.',
  );

  commandRoute(
    app,
    'v21',
    'SetDisplayMessage',
    'ocpp2.1',
    'Set a display message on station',
    setDisplayMessageV21Body,
    'Pushes a message to the station display, scoped by message state (Idle, Charging, Faulted, etc.) and priority. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetDisplayMessages',
    'ocpp2.1',
    'Get display messages from station',
    getDisplayMessagesV21Body,
    'Asks the station to report installed display messages, optionally filtered by ID, priority, or state. The station replies Accepted synchronously, then streams NotifyDisplayMessages. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'ClearDisplayMessage',
    'ocpp2.1',
    'Clear a display message',
    clearDisplayMessageV21Body,
    'Removes a previously installed display message by ID. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'SetDefaultTariff',
    'ocpp2.1',
    'Set default tariff on station',
    setDefaultTariffV21Body,
    'Installs the default tariff for the given EVSE so the station can display real-time pricing on its screen. The station answer comes back with HTTP 200 in `response`, also when it is Rejected (e.g., TooManyElements). 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetTariffs',
    'ocpp2.1',
    'Get tariffs from station',
    getTariffsV21Body,
    'Returns the list of tariffs currently installed on the station for the given EVSE, including the default tariff and any transaction-specific tariffs. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'ClearTariffs',
    'ocpp2.1',
    'Clear tariffs from station',
    clearTariffsV21Body,
    'Removes installed tariffs from the station, optionally filtered by tariff IDs or EVSE. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'ChangeTransactionTariff',
    'ocpp2.1',
    'Change tariff for active transaction',
    changeTransactionTariffV21Body,
    'Sends a new tariff for an active transaction to a station that calculates the cost locally (I11). The station applies it from now on; the CSMS bill does not change, it is priced from the tariff segments. With split billing the CSMS sends this command itself at a tariff boundary when the tariff the station applies no longer describes the session. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'CustomerInformation',
    'ocpp2.1',
    'Request or clear customer information',
    customerInformationV21Body,
    'Asks the station to report stored data about a customer (report=true) and/or clear it (clear=true), identified by idToken, customer identifier, or certificate hash. Used for GDPR right-to-access and right-to-erasure. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'CostUpdated',
    'ocpp2.1',
    'Send updated cost to station',
    costUpdatedV21Body,
    'Pushes the running total cost of an active transaction to the station so its display shows up-to-date pricing to the driver. Used periodically during charging when a custom display is configured. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'UsePriorityCharging',
    'ocpp2.1',
    'Activate or deactivate priority charging',
    usePriorityChargingV21Body,
    'Toggles priority charging on an active transaction so the station bypasses normal load-management throttling for this session. Typically used for emergency vehicles or premium subscribers. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'UpdateDynamicSchedule',
    'ocpp2.1',
    'Update dynamic charging schedule',
    updateDynamicScheduleV21Body,
    'Updates one or more periods of an existing dynamic charging profile in place, without re-sending the whole profile. Used by external EMS systems for real-time grid response. The station answer comes back with HTTP 200 in `response`, also when it is Rejected (e.g., NoProfile). 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'PublishFirmware',
    'ocpp2.1',
    'Publish firmware to local controller',
    publishFirmwareV21Body,
    'Tells a local controller to download a firmware image and host it for downstream stations to fetch (used in hub-and-spoke deployments). The station streams PublishFirmwareStatusNotification updates as the publish progresses. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'UnpublishFirmware',
    'ocpp2.1',
    'Unpublish firmware from local controller',
    unpublishFirmwareV21Body,
    'Removes a previously published firmware image from a local controller, identified by its MD5 checksum. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'AFRRSignal',
    'ocpp2.1',
    'Send AFRR signal to station',
    afrrSignalV21Body,
    'Sends an automatic Frequency Restoration Reserve setpoint signal to a grid-services-enabled station so it can adjust power output in response to grid frequency. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'SetDERControl',
    'ocpp2.1',
    'Set DER control on station',
    setDERControlV21Body,
    'Installs a Distributed Energy Resource control configuration (e.g., volt-var curve, fixed power factor, frequency droop) on the station to support grid-interactive operation. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetDERControl',
    'ocpp2.1',
    'Get DER control settings from station',
    getDERControlV21Body,
    'Asks the station to report installed DER control configurations, optionally filtered by control type, control ID, or default flag. The station replies Accepted synchronously, then streams ReportDERControl messages. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'ClearDERControl',
    'ocpp2.1',
    'Clear DER control settings',
    clearDERControlV21Body,
    'Removes one or more DER control configurations from the station, optionally filtered by control type or ID. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'OpenPeriodicEventStream',
    'ocpp2.1',
    'Open periodic event stream',
    openPeriodicEventStreamV21Body,
    'Opens a periodic event stream so the station emits NotifyPeriodicEventStream messages on the configured interval for the named variable. Used for high-frequency telemetry that does not fit normal MeterValues. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'ClosePeriodicEventStream',
    'ocpp2.1',
    'Close periodic event stream',
    closePeriodicEventStreamV21Body,
    'Closes an existing periodic event stream by ID so the station stops sending NotifyPeriodicEventStream messages. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'AdjustPeriodicEventStream',
    'ocpp2.1',
    'Adjust periodic event stream',
    adjustPeriodicEventStreamV21Body,
    'Updates the parameters (interval, values per message) of an open periodic event stream without closing and reopening it. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'GetPeriodicEventStream',
    'ocpp2.1',
    'Get periodic event streams',
    getPeriodicEventStreamV21Body,
    'Returns the list of currently open periodic event streams on the station with their parameters. Returns 504 on timeout.',
  );

  commandRoute(
    app,
    'v21',
    'RequestBatterySwap',
    'ocpp2.1',
    'Request battery swap',
    requestBatterySwapV21Body,
    'Triggers a battery swap operation on a station that supports swappable batteries (e.g., e-scooter or fleet stations). The station replies Accepted synchronously, then streams BatterySwap status events. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v21',
    'VatNumberValidation',
    'ocpp2.1',
    'Validate VAT number',
    vatNumberValidationV21Body,
    'Returns the VAT validation result for the given VAT number, optionally scoped to an EVSE. Used for invoice/B2B charging flows. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  // -------------------------------------------------------------------------
  // OCPP 1.6 Commands
  // -------------------------------------------------------------------------

  commandRoute(
    app,
    'v16',
    'RemoteStartTransaction',
    'ocpp1.6',
    'Remote start a transaction',
    remoteStartTransactionV16Body,
    'Sends RemoteStartTransaction to start a charging session on an OCPP 1.6 station. The connectorId is optional; when omitted the station picks an available connector. The station answer comes back with HTTP 200 in `response`, also when it is Rejected (e.g., no connector available, idTag invalid). 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'RemoteStopTransaction',
    'ocpp1.6',
    'Remote stop a transaction',
    remoteStopTransactionV16Body,
    'Sends RemoteStopTransaction to stop an active charging session on an OCPP 1.6 station. The transactionId in the payload must match a transaction the station currently knows. The station answer comes back with HTTP 200 in `response`, also when it is Rejected (e.g., transactionId not active). 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'Reset',
    'ocpp1.6',
    'Reset a station',
    resetV16Body,
    'Reboots an OCPP 1.6 station. Type Hard cycles power immediately and resets all configuration in volatile memory; Soft restarts the OCPP application but preserves transient state. Stations may take seconds to minutes to reconnect. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'ChangeAvailability',
    'ocpp1.6',
    'Change connector availability',
    changeAvailabilityV16Body,
    'Sets the availability (Operative or Inoperative) of a specific connector or the whole charge point (connectorId=0). If a transaction is active, the station may return Scheduled and apply the change after the transaction ends. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'UnlockConnector',
    'ocpp1.6',
    'Unlock a connector',
    unlockConnectorV16Body,
    'Forces the station to mechanically unlock a connector, typically used when a cable is stuck. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'TriggerMessage',
    'ocpp1.6',
    'Trigger a message from station',
    triggerMessageV16Body,
    'Asks the station to proactively send a specific OCPP 1.6 message (e.g., BootNotification, StatusNotification, MeterValues, Heartbeat). Useful for refreshing CSMS state on demand. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'GetLocalListVersion',
    'ocpp1.6',
    'Get local authorization list version',
    getLocalListVersionV16Body,
    'Returns the listVersion currently stored on the station. A version of 0 means no list is loaded; -1 means the station does not support local lists. Used to decide whether SendLocalList Differential or Full is required. Returns 504 on timeout.',
  );

  commandRoute(
    app,
    'v16',
    'SendLocalList',
    'ocpp1.6',
    'Send local authorization list',
    sendLocalListV16Body,
    'Pushes a local authorization list (Full or Differential update) to an OCPP 1.6 station so it can authorize idTags while offline. The station enforces SendLocalListMaxLength; callers must split larger lists themselves. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'SetChargingProfile',
    'ocpp1.6',
    'Set a charging profile',
    setChargingProfileV16Body,
    'Installs a charging profile (ChargePointMaxProfile, TxDefaultProfile, or TxProfile) on the OCPP 1.6 station to limit power per the schedule. Profiles stack by purpose and stackLevel. On a station load management manages, a ChargePointMaxProfile at stack level 1 or above, or a profile with the load management profile id, is refused with 400 CHARGING_PROFILE_LOAD_MANAGED. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'ClearChargingProfile',
    'ocpp1.6',
    'Clear charging profiles',
    clearChargingProfileV16Body,
    'Removes one or more charging profiles from an OCPP 1.6 station, optionally filtered by profile ID, connector ID, purpose, or stack level. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'GetCompositeSchedule',
    'ocpp1.6',
    'Get composite charging schedule',
    getCompositeScheduleV16Body,
    'Asks the OCPP 1.6 station to compute and return the merged power schedule from all active charging profiles for the given connector and duration. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'ClearCache',
    'ocpp1.6',
    'Clear authorization cache',
    clearCacheV16Body,
    'Wipes the OCPP 1.6 station-side authorization cache so previously cached idTags must re-authorize against the CSMS on next presentation. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'UpdateFirmware',
    'ocpp1.6',
    'Update station firmware',
    updateFirmwareV16Body,
    'Instructs the OCPP 1.6 station to download firmware from the given URI starting at retrieveDate. The station streams FirmwareStatusNotification messages as it downloads, installs, and reboots. This is the unsigned variant; use SignedUpdateFirmware for SP2/SP3 stations. Returns 504 on timeout. 409 LOCAL_CONTROLLER_COMMAND_REFUSED for a Local Controller, which has an update route of its own.',
  );

  commandRoute(
    app,
    'v16',
    'ReserveNow',
    'ocpp1.6',
    'Create a reservation',
    reserveNowV16Body,
    'Reserves a connector for a specific idTag until expiryDate on an OCPP 1.6 station. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time. Reservations are released automatically when the EV plugs in or expiry passes.',
  );

  commandRoute(
    app,
    'v16',
    'CancelReservation',
    'ocpp1.6',
    'Cancel a reservation',
    cancelReservationV16Body,
    'Cancels a previously created reservation by ID on an OCPP 1.6 station. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'DataTransfer',
    'ocpp1.6',
    'Send a vendor-specific data transfer',
    dataTransferV16Body,
    'Sends a vendor-specific payload to an OCPP 1.6 station using the DataTransfer extension mechanism. Use vendorId and messageId to match the station vendor implementation. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'GetConfiguration',
    'ocpp1.6',
    'Get station configuration keys',
    getConfigurationV16Body,
    'Reads OCPP 1.6 configuration keys from the station. When key is omitted, returns all known keys. Unknown keys are returned in the unknownKey list. Returns 504 on timeout.',
  );

  commandRoute(
    app,
    'v16',
    'ChangeConfiguration',
    'ocpp1.6',
    'Change a station configuration key',
    changeConfigurationV16Body,
    'Sets a single OCPP 1.6 configuration key on the station. The AuthorizationKey is refused with 400 STATION_CREDENTIALS_ROUTE_REQUIRED: change station passwords with POST /v1/stations/{id}/credentials, which keeps the stored password hash in step with the station. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time. Some keys require a station reset to take effect.',
  );

  commandRoute(
    app,
    'v16',
    'GetDiagnostics',
    'ocpp1.6',
    'Request diagnostics upload',
    getDiagnosticsV16Body,
    'Asks the OCPP 1.6 station to upload a diagnostics archive to the given remote location (HTTP/HTTPS/FTP). The station streams DiagnosticsStatusNotification messages as it uploads. Returns 504 on timeout.',
  );

  commandRoute(
    app,
    'v16',
    'SignedUpdateFirmware',
    'ocpp1.6',
    'Update firmware with signature verification',
    signedUpdateFirmwareV16Body,
    'OCPP 1.6 Security Extension variant of UpdateFirmware that requires the firmware image to be signed by an installed manufacturer root certificate. Used by SP2/SP3 stations. Returns 400 VALIDATION_ERROR when the signing certificate is not PEM or the signature is not base64, 502 with Rejected, AcceptedCanceled, InvalidCertificate, or RevokedCertificate, or 504 on timeout. 409 LOCAL_CONTROLLER_COMMAND_REFUSED for a Local Controller, which has an update route of its own.',
    validateFirmwarePayload,
  );

  commandRoute(
    app,
    'v16',
    'ExtendedTriggerMessage',
    'ocpp1.6',
    'Trigger an extended message from station',
    extendedTriggerMessageV16Body,
    'OCPP 1.6 Security Extension variant of TriggerMessage that adds SignChargePointCertificate and LogStatusNotification to the trigger menu. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'CertificateSigned',
    'ocpp1.6',
    'Send signed certificate to station',
    certificateSignedV16Body,
    'OCPP 1.6 Security Extension command that delivers a signed certificate chain to the station in response to its earlier SignCertificate request. Used for SP2/SP3 mTLS renewal. Also needs settings.stationConfig:write. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'InstallCertificate',
    'ocpp1.6',
    'Install a CA certificate on station',
    installCertificateV16Body,
    'OCPP 1.6 Security Extension command to install a Central System or Manufacturer root CA certificate into the station trust store. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'DeleteCertificate',
    'ocpp1.6',
    'Delete a certificate from station',
    deleteCertificateV16Body,
    'OCPP 1.6 Security Extension command to remove an installed certificate from the station, identified by its issuer name hash, issuer key hash, and serial number. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'GetInstalledCertificateIds',
    'ocpp1.6',
    'Query installed certificate IDs',
    getInstalledCertificateIdsV16Body,
    'OCPP 1.6 Security Extension command that lists installed certificates of the given type with their hash data. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );

  commandRoute(
    app,
    'v16',
    'GetLog',
    'ocpp1.6',
    'Request log upload from station',
    getLogV16Body,
    'OCPP 1.6 Security Extension command that asks the station to upload diagnostics or security logs to the given remote location. The station streams LogStatusNotification messages as it uploads. The station answer comes back with HTTP 200 in `response`, also when it is Rejected. 502 COMMAND_ERROR means the station answered with an OCPP error or the command could not be delivered; 504 COMMAND_TIMEOUT means no answer in time.',
  );
}
