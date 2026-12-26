// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { client } from '@evtivity/database';
import { LOAD_LIMIT_METHODS } from '@evtivity/lib';
import { LIMIT_CHECK_STEP_IDS } from '@evtivity/lib/charging-limit-check';
import {
  applyLimitCheckMethod,
  cancelLimitCheck,
  defaultLimitCheckDeps,
  getLimitCheck,
  listLimitChecks,
  readLimitCheck,
  runLimitCheck,
  startLimitCheck,
  stationLimitMethodStatus,
  stationLimitSwitchOver,
  stationLoadManagementContext,
  type LimitCheckActor,
  type LimitCheckError,
  type LimitCheckOutcome,
} from '@evtivity/services/station-limit-check.service';
import { hideInvisibleUsers } from '../lib/user-management-scope.js';
import { zodSchema } from '../lib/zod-schema.js';
import { errorResponse, itemResponse, paginatedResponse } from '../lib/response-schemas.js';
import { paginationQuery } from '../lib/pagination.js';
import { checkStationSiteAccess } from '../lib/site-access.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { isAiToolRequest } from '../services/ai/tools/execute.js';

// The Charging Limit Check of a station: which profile shape the station takes,
// tried step by step on an idle station, all sending steps
// after one confirmation.

const stationParams = z.object({ id: ID_PARAMS.stationId.describe('Station ID') });
const checkParams = stationParams.extend({
  checkId: z.string().min(1).max(40).describe('Charging Limit Check run ID'),
});
const applyBody = z.object({
  method: z
    .enum(LOAD_LIMIT_METHODS)
    .describe(
      'The load limit method to apply: the one this run passed (accepted and updated in place)',
    ),
});
const runBody = z.object({
  confirmUnchecked: z
    .boolean()
    .optional()
    .describe(
      'OCPP 1.6: the operator confirms there is no profile set outside EVtivity on the connectors whose composite schedule could not be read',
    ),
});

const evseResultItem = z
  .object({
    evseId: z.number().describe('EVSE number (0: the station); the 1.6 connector id'),
    limit: z.number().nullable().describe('Limit sent'),
    unit: z.enum(['A', 'W']).nullable().describe('Charging rate unit sent'),
    profileId: z.number().nullable().describe('Test profile id'),
    request: z.record(z.string(), z.unknown()).nullable().describe('SetChargingProfile request'),
    reply: z.record(z.string(), z.unknown()).nullable().describe('Station reply'),
    reasonCode: z.string().nullable().describe('OCPP 2.x statusInfo.reasonCode'),
    composite: z
      .object({
        reply: z.record(z.string(), z.unknown()).nullable().describe('GetCompositeSchedule reply'),
        limit: z.number().nullable().describe('Composite limit now, null without one'),
      })
      .nullable()
      .describe('Composite schedule read after the send'),
    clear: z
      .object({ reply: z.record(z.string(), z.unknown()).nullable().describe('Clear reply') })
      .nullable()
      .describe('ClearChargingProfile of the test profile'),
    outcome: z.enum(['passed', 'failed', 'skipped', 'pending']).describe('Result on this EVSE'),
    problem: z.string().nullable().describe('Why this EVSE failed'),
  })
  .loose();

const stepItem = z
  .object({
    id: z.enum(LIMIT_CHECK_STEP_IDS).describe('Step id'),
    kind: z
      .enum(['read', 'send'])
      .describe('read runs at the start, send runs after the one confirmation'),
    state: z.string().describe('pending, running, passed, failed, skipped, warning or conflict'),
    summary: z
      .object({
        code: z.string().describe('One-line result code'),
        params: z.record(z.string(), z.union([z.string(), z.number()])).describe('Result values'),
      })
      .describe('One-line result'),
    startedAt: z.string().nullable().describe('Start time'),
    finishedAt: z.string().nullable().describe('End time'),
    shape: z.string().nullable().describe('Profile shape tested'),
    evses: z.array(evseResultItem).describe('Results per EVSE'),
    conflicts: z
      .array(
        z
          .object({
            evseId: z.number().describe('EVSE'),
            profileId: z.number().nullable().describe('Known profile id'),
            purpose: z.string().nullable().describe('Known profile purpose'),
            stackLevel: z.number().nullable().describe('Known profile stack level'),
            source: z.string().describe('known_profile, composite or profile_id'),
          })
          .loose(),
      )
      .describe('Known profiles in the slots this step would use'),
    unchecked: z.array(z.number()).describe('EVSEs whose composite could not be read (1.6)'),
    data: z.record(z.string(), z.unknown()).nullable().describe('Step data'),
    planned: z
      .array(
        z
          .object({
            evseId: z.number().describe('EVSE number (0: the station)'),
            purpose: z.string().describe('Charging profile purpose'),
            stackLevel: z.number().describe('Stack level'),
            kind: z.enum(['Absolute', 'Relative']).describe('Charging profile kind'),
            unit: z.enum(['A', 'W']).describe('Charging rate unit'),
            limits: z
              .array(z.number())
              .describe('Limits sent in order (update in place: the rating, then the lower limit)'),
          })
          .loose(),
      )
      .nullable()
      .optional()
      .describe('Sending steps: the test profiles the step may send, listed in the confirmation'),
  })
  .loose();

const checkItem = z
  .object({
    id: z.string().describe('Run ID'),
    stationId: z.string().describe('Station ID'),
    status: z.enum(['running', 'completed', 'incomplete', 'cancelled']).describe('Run status'),
    incompleteReason: z.string().nullable().describe('Why the run stopped early'),
    ocppProtocol: z.string().nullable().describe('OCPP version at the start'),
    firmwareVersion: z.string().nullable().describe('Firmware at the start'),
    startedBy: z.string().nullable().describe('User who started the run'),
    startedAt: z.string().describe('Start time'),
    finishedAt: z.string().nullable().describe('End time'),
    steps: z.array(stepItem).describe('Steps in order'),
    awaitingConfirmation: z
      .boolean()
      .describe('The run waits for the one confirmation that runs every sending step'),
    pendingClears: z
      .array(z.object({ evseId: z.number(), profileId: z.number() }).loose())
      .describe('Test profiles the station has not confirmed cleared'),
    result: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe(
        'shape and method: the first shape that passed (accepted and updated in place), null when none did; pauseAccepted (informational), provenUnits, failures of every shape tried, blindSpots',
      ),
    appliedMethod: z.string().nullable().describe('Method applied with Apply <method>'),
    appliedBy: z.string().nullable().describe('User who applied it'),
    appliedAt: z.string().nullable().describe('When it was applied'),
    followState: z.string().describe('Step 6: pending, confirmed or not_followed'),
    outOfDateAt: z
      .string()
      .nullable()
      .describe('When a firmware change marked this run out of date, else null'),
    switchOver: z
      .object({
        managed: z
          .boolean()
          .describe('Load management holds the station (it has a load management entry)'),
        method: z.string().nullable().describe('The station load limit method now'),
        newLimits: z
          .object({
            kind: z
              .enum(['evse_defaults', 'station_limit'])
              .describe('What carries the new limits'),
            inForce: z.number().describe('Limits the station accepted'),
            total: z.number().describe('EVSE defaults (or 1 for the station limit) to send'),
            problems: z
              .array(
                z
                  .object({
                    evseId: z.number().describe('EVSE number, 0 for the station limit'),
                    reason: z.enum(['refused', 'no_answer']).describe('Why it is not in force'),
                  })
                  .loose(),
              )
              .describe('Each limit the station refused or did not answer'),
          })
          .loose()
          .nullable()
          .describe('The new limits, null while load management has sent none'),
        oldLimitsWaiting: z
          .number()
          .describe('Limits of the earlier method still waiting to be cleared'),
        done: z.boolean().describe('Every new limit is in force and every old one cleared'),
      })
      .loose()
      .nullable()
      .optional()
      .describe('The switch-over to the applied method, on the run that applied it'),
  })
  .loose();

const statusItem = z
  .object({
    status: z
      .enum(['confirmed', 'not_confirmed', 'not_checked', 'out_of_date', 'failed'])
      .describe('Method status'),
    method: z.string().nullable().describe('The station load limit method'),
    checkId: z.string().nullable().describe('The run that applied the method'),
    appliedAt: z.string().nullable().describe('When it was applied'),
    appliedBy: z.string().nullable().describe('User who applied it'),
    followState: z.string().nullable().describe('Step 6 of that run'),
    runningCheckId: z.string().nullable().describe('The open run, if any'),
    pendingClears: z.number().describe('Test profiles of finished runs still to clear'),
    loadManagement: z
      .object({
        enabled: z.boolean().describe('Load management is on at the station site'),
        onCircuit: z.boolean().describe('The station is on a circuit of its site'),
        siteId: z.string().nullable().describe('The station site, with loadManagement:read'),
        siteName: z.string().nullable().describe('The site name, with loadManagement:read'),
        circuitName: z
          .string()
          .nullable()
          .describe('The circuit the station is on, with loadManagement:read'),
      })
      .describe('Where the station sits in load management'),
  })
  .loose();

const ERROR_REPLIES: Record<
  LimitCheckError,
  { status: 400 | 404 | 409; error: string; code: string }
> = {
  station_not_found: { status: 404, error: 'Station not found', code: 'STATION_NOT_FOUND' },
  station_offline: { status: 400, error: 'Station is offline', code: 'STATION_OFFLINE' },
  station_charging: {
    status: 409,
    error: 'The station has an active charging session',
    code: 'STATION_HAS_ACTIVE_SESSION',
  },
  station_not_idle: {
    status: 409,
    error: 'The station is not idle: every connector must report Available',
    code: 'LIMIT_CHECK_STATION_NOT_IDLE',
  },
  controller_zone: {
    status: 400,
    error: 'A local controller sets the limits of this station',
    code: 'CHARGING_PROFILE_LOAD_MANAGED',
  },
  no_profile_id: {
    status: 409,
    error: 'The station leaves no profile id for the test profiles below the TxProfile range',
    code: 'LIMIT_CHECK_NO_PROFILE_ID',
  },
  check_outdated: {
    status: 409,
    error:
      'Only the newest finished check, run on the current firmware and OCPP version, can be applied',
    code: 'LIMIT_CHECK_NOT_NEWEST',
  },
  check_running: {
    status: 409,
    error: 'A Charging Limit Check is already running',
    code: 'LIMIT_CHECK_RUNNING',
  },
  check_not_found: {
    status: 404,
    error: 'Charging Limit Check not found',
    code: 'LIMIT_CHECK_NOT_FOUND',
  },
  step_not_ready: {
    status: 409,
    error: 'The check does not wait for the confirmation',
    code: 'LIMIT_CHECK_STEP_NOT_READY',
  },
  confirmation_required: {
    status: 409,
    error: 'Confirm that no profile set outside EVtivity is on the unchecked connectors',
    code: 'LIMIT_CHECK_CONFIRMATION_REQUIRED',
  },
  method_not_passed: {
    status: 409,
    error: 'This Charging Limit Check did not pass that method',
    code: 'LIMIT_CHECK_METHOD_NOT_PASSED',
  },
  evse_defaults_only: {
    status: 409,
    error:
      'A station with unit box budgets balanced per EVSE takes EVSE Default Limits only; set the balancing mode to Station for the Whole-Station Limit',
    code: 'LOAD_LIMIT_METHOD_NEEDS_STATION_MODE',
  },
  station_not_on_site: {
    status: 409,
    error: 'The station has no site',
    code: 'STATION_NOT_ON_SITE',
  },
};

function actorOf(request: FastifyRequest): LimitCheckActor {
  const info = getAuditActor(request);
  return {
    actor: info.actor,
    actorUserId: info.actorUserId,
    actorApiKeyId: info.actorApiKeyId,
    userId: info.actorUserId ?? null,
  };
}

async function inScope(
  request: FastifyRequest,
  reply: FastifyReply,
  stationId: string,
): Promise<boolean> {
  const { userId } = request.user as { userId: string };
  if (await checkStationSiteAccess(stationId, userId)) return true;
  await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
  return false;
}

/** The fields of a run that name a user. */
const CHECK_USERS = ['startedBy', 'appliedBy'] as const;

async function sendOutcome(
  request: FastifyRequest,
  reply: FastifyReply,
  outcome: LimitCheckOutcome,
): Promise<unknown> {
  if (outcome.ok) return (await hideInvisibleUsers(request, [outcome.check], CHECK_USERS))[0];
  const e = ERROR_REPLIES[outcome.error];
  await reply.status(e.status).send({ error: e.error, code: e.code });
  return undefined;
}

const writeResponses = {
  200: itemResponse(checkItem),
  400: errorResponse,
  404: errorResponse,
  409: errorResponse,
};

export function stationLimitCheckRoutes(app: FastifyInstance): void {
  app.get(
    '/stations/:id/limit-checks',
    {
      onRequest: [authorize('loadManagement:read')],
      schema: {
        tags: ['Load Management'],
        summary: 'List the Charging Limit Check runs of a station',
        operationId: 'listStationLimitChecks',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        querystring: zodSchema(paginationQuery.pick({ page: true, limit: true })),
        response: { 200: paginatedResponse(checkItem), 404: errorResponse },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      const { page, limit } = request.query as { page: number; limit: number };
      if (!(await inScope(request, reply, id))) return;
      const { data, total } = await listLimitChecks(client, { stationId: id, page, limit });
      return { data: await hideInvisibleUsers(request, data, CHECK_USERS), total };
    },
  );

  app.get(
    '/stations/:id/limit-checks/status',
    {
      onRequest: [authorize('smartCharging:read')],
      schema: {
        tags: ['Load Management'],
        summary: 'The load limit method status of a station',
        description:
          'Confirmed: the method a Charging Limit Check applied, on the same firmware. Out of date: the firmware changed since. Failed: the newest finished run proposed no method. Not confirmed otherwise.',
        operationId: 'getStationLimitMethodStatus',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: { 200: itemResponse(statusItem), 404: errorResponse },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      if (!(await inScope(request, reply, id))) return;
      const [status, context] = await Promise.all([
        stationLimitMethodStatus(client, id),
        stationLoadManagementContext(client, id),
      ]);
      if (status == null || context == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      const showLoadManagement = await requestHasPermission(request, 'loadManagement:read');
      const [shown = status] = await hideInvisibleUsers(request, [status], ['appliedBy']);
      return {
        ...shown,
        loadManagement: {
          enabled: context.enabled,
          onCircuit: context.circuitId != null,
          siteId: showLoadManagement ? context.siteId : null,
          siteName: showLoadManagement ? context.siteName : null,
          circuitName: showLoadManagement ? context.circuitName : null,
        },
      };
    },
  );

  app.get(
    '/stations/:id/limit-checks/:checkId',
    {
      onRequest: [authorize('loadManagement:read')],
      schema: {
        tags: ['Load Management'],
        summary: 'A Charging Limit Check run',
        description:
          'A running check whose station is no longer idle stops (incomplete, session_started or station_not_idle) and clears its test profiles. Through the AI assistant the read changes nothing.',
        operationId: 'getStationLimitCheck',
        security: [{ bearerAuth: [] }],
        params: zodSchema(checkParams),
        response: { 200: itemResponse(checkItem), 404: errorResponse },
      },
    },
    async (request, reply) => {
      const { id, checkId } = request.params as z.infer<typeof checkParams>;
      if (!(await inScope(request, reply, id))) return;
      const read = isAiToolRequest()
        ? await readLimitCheck(client, { stationId: id, checkId })
        : await getLimitCheck(defaultLimitCheckDeps(request.log), {
            stationId: id,
            checkId,
            actor: actorOf(request),
          });
      if (read == null) {
        await reply
          .status(404)
          .send({ error: 'Charging Limit Check not found', code: 'LIMIT_CHECK_NOT_FOUND' });
        return;
      }
      const [check = read] = await hideInvisibleUsers(request, [read], CHECK_USERS);
      if (check.appliedMethod == null) return { ...check, switchOver: null };
      return { ...check, switchOver: await stationLimitSwitchOver(client, id) };
    },
  );

  app.post(
    '/stations/:id/limit-checks',
    {
      onRequest: [authorize('loadManagement:write')],
      schema: {
        tags: ['Load Management'],
        summary: 'Start a Charging Limit Check',
        description:
          'Idle stations only: no active session and every connector Available. Load management holds the station while the check runs. Runs the read-only steps, then waits for one confirmation (run) that lists every sending step and its test profiles. Shapes are tried in order: on a station with unit box budgets EVSE Default Limits at stack level 1, then 0, then the Whole-Station Limit; elsewhere the Whole-Station Limit, then EVSE Default Limits at stack level 1, then 0. The first shape that passes gets the update in place and pause steps; later shapes are skipped.',
        operationId: 'startStationLimitCheck',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationParams),
        response: writeResponses,
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof stationParams>;
      if (!(await inScope(request, reply, id))) return;
      return sendOutcome(
        request,
        reply,
        await startLimitCheck(defaultLimitCheckDeps(request.log), {
          stationId: id,
          actor: actorOf(request),
        }),
      );
    },
  );

  app.post(
    '/stations/:id/limit-checks/:checkId/run',
    {
      onRequest: [authorize('loadManagement:write')],
      schema: {
        tags: ['Load Management'],
        summary: 'Confirm a Charging Limit Check and run its sending steps',
        description:
          'The one confirmation of a run that waits for it: runs every sending step to the end (send, read the composite schedule, clear every test profile by id), each only on an idle station and never into a slot a known profile holds. A session, a connector status other than Available or a failed command stops the run and clears its test profiles.',
        operationId: 'runStationLimitCheck',
        security: [{ bearerAuth: [] }],
        params: zodSchema(checkParams),
        body: zodSchema(runBody),
        response: writeResponses,
      },
    },
    async (request, reply) => {
      const { id, checkId } = request.params as z.infer<typeof checkParams>;
      const body = (request.body ?? {}) as z.infer<typeof runBody>;
      if (!(await inScope(request, reply, id))) return;
      return sendOutcome(
        request,
        reply,
        await runLimitCheck(defaultLimitCheckDeps(request.log), {
          stationId: id,
          checkId,
          confirmUnchecked: body.confirmUnchecked === true,
          actor: actorOf(request),
        }),
      );
    },
  );

  app.post(
    '/stations/:id/limit-checks/:checkId/cancel',
    {
      onRequest: [authorize('loadManagement:write')],
      schema: {
        tags: ['Load Management'],
        summary: 'Cancel a Charging Limit Check',
        description: 'Clears the test profiles of the run and ends it.',
        operationId: 'cancelStationLimitCheck',
        security: [{ bearerAuth: [] }],
        params: zodSchema(checkParams),
        response: writeResponses,
      },
    },
    async (request, reply) => {
      const { id, checkId } = request.params as z.infer<typeof checkParams>;
      if (!(await inScope(request, reply, id))) return;
      return sendOutcome(
        request,
        reply,
        await cancelLimitCheck(defaultLimitCheckDeps(request.log), {
          stationId: id,
          checkId,
          actor: actorOf(request),
        }),
      );
    },
  );

  app.post(
    '/stations/:id/limit-checks/:checkId/apply',
    {
      onRequest: [authorize('loadManagement:write')],
      schema: {
        tags: ['Load Management'],
        summary: 'Apply the method a Charging Limit Check passed',
        description:
          'Sets the station load limit method to the method the check passed (its first shape accepted and updated in place) and records the rate units that shape proved; load management then computes the station again at once. Only the newest finished check of the station, on its current firmware and OCPP version, while no check is open. Refused while the station charges, and for the Whole-Station Limit on a station with unit box budgets balanced per EVSE.',
        operationId: 'applyStationLimitCheck',
        security: [{ bearerAuth: [] }],
        params: zodSchema(checkParams),
        body: zodSchema(applyBody),
        response: writeResponses,
      },
    },
    async (request, reply) => {
      const { id, checkId } = request.params as z.infer<typeof checkParams>;
      const body = request.body as z.infer<typeof applyBody>;
      if (!(await inScope(request, reply, id))) return;
      return sendOutcome(
        request,
        reply,
        await applyLimitCheckMethod(defaultLimitCheckDeps(request.log), {
          stationId: id,
          checkId,
          method: body.method,
          actor: actorOf(request),
        }),
      );
    },
  );
}
