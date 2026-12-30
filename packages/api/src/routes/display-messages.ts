// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq, and, sql, count, notBetween } from 'drizzle-orm';
import { db } from '@evtivity/database';
import { chargingSessions, displayMessages, chargingStations } from '@evtivity/database';
import {
  FIRST_STATION_MESSAGE_SLOT,
  LAST_STATION_MESSAGE_SLOT,
  nextDisplayMessageId,
} from '@evtivity/lib';
import { zodSchema } from '../lib/zod-schema.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { paginatedResponse, itemResponse, errorWith } from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import { getUserSiteIds, checkStationSiteAccess } from '../lib/site-access.js';
import { siteInScope } from '../lib/site-scope.js';
import { authorize } from '../middleware/rbac.js';
import { ocppCommandQueued, ocppCommandQueuedBody } from '../lib/ocpp-command-queued.js';
import { ocppVersionMismatchReason } from '../lib/ocpp-version-mismatch.js';
import { publishDisplayMessageUpdated } from '../lib/display-message-events.js';
import { auditStationChange } from '../lib/station-audit.js';
import { displayMessageListSort } from '../lib/sorts/display-message-list-sort.js';
import {
  OCPP201_MESSAGE_CONTENT_MAX_LENGTH,
  OCPP21_ONLY_MESSAGE_FORMATS,
  OCPP21_ONLY_MESSAGE_STATES,
  isOcpp2x,
} from '@evtivity/lib/ocpp-version';

/** What of a display message an OCPP 2.0.1 station cannot show, or null. */
export function ocpp201DisplayMessageProblem(body: {
  format: string;
  content: string;
  state?: string | undefined;
  messageExtra?: unknown[] | undefined;
}): string | null {
  if (OCPP21_ONLY_MESSAGE_FORMATS.includes(body.format)) return `Format ${body.format}`;
  if (body.state != null && OCPP21_ONLY_MESSAGE_STATES.includes(body.state)) {
    return `State ${body.state}`;
  }
  if (body.content.length > OCPP201_MESSAGE_CONTENT_MAX_LENGTH) {
    return `Content over ${String(OCPP201_MESSAGE_CONTENT_MAX_LENGTH)} characters`;
  }
  if (body.messageExtra != null && body.messageExtra.length > 0) return 'messageExtra';
  return null;
}

const displayMessageItem = z
  .object({
    id: z.string().describe('Identifier'),
    stationId: z.string().describe('Charging station identifier'),
    ocppMessageId: z.number().int().min(0).describe('OCPP message slot ID assigned on the station'),
    priority: z
      .enum(['AlwaysFront', 'InFront', 'NormalCycle'])
      .describe('OCPP display priority level'),
    status: z
      .enum(['pending', 'accepted', 'rejected', 'cleared', 'expired'])
      .describe('Lifecycle status of this message'),
    format: z.enum(['ASCII', 'HTML', 'URI', 'UTF8', 'QRCODE']).describe('Content encoding format'),
    content: z.string().max(1024).describe('Message body to display on the station'),
    language: z.string().max(8).nullable().describe('ISO 639-1 language code'),
    state: z
      .enum(['Charging', 'Faulted', 'Idle', 'Unavailable', 'Suspended', 'Discharging'])
      .nullable()
      .describe('Operating state in which the message is shown'),
    startDateTime: z.coerce.date().nullable().describe('Earliest time the message is displayed'),
    endDateTime: z.coerce.date().nullable().describe('Latest time the message is displayed'),
    transactionId: z
      .string()
      .max(36)
      .nullable()
      .describe('OCPP transaction the message is scoped to'),
    evseId: z.number().int().min(0).nullable().describe('OCPP EVSE the message targets'),
    messageExtra: z
      .array(z.record(z.string(), z.unknown()))
      .max(50)
      .nullable()
      .describe('Additional OCPP message components'),
    ocppResponse: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('Raw response payload from the station'),
    createdAt: z.coerce.date().describe('Timestamp when created'),
    updatedAt: z.coerce.date().describe('Timestamp when last modified'),
  })
  .loose();

const clearMessageResponse = z
  .object({ status: z.literal('cleared').describe('Outcome status') })
  .loose();

const refreshMessageResponse = z
  .object({ status: z.string().describe('Result status returned by the station') })
  .loose();

const stationIdParams = z.object({
  stationId: ID_PARAMS.stationId.describe('Charging station ID'),
});
const messageIdParams = z.object({
  stationId: ID_PARAMS.stationId.describe('Charging station ID'),
  id: z.coerce.number().int().min(1).describe('Display message ID'),
});

const listMessagesQuery = paginationQuery.extend({
  status: z
    .enum(['pending', 'accepted', 'rejected', 'cleared', 'expired'])
    .optional()
    .describe('Filter by message status'),
  ...displayMessageListSort.query,
});

const createMessageBody = z.object({
  priority: z
    .enum(['AlwaysFront', 'InFront', 'NormalCycle'])
    .describe('OCPP display priority level'),
  format: z.enum(['ASCII', 'HTML', 'URI', 'UTF8', 'QRCODE']).describe('Content encoding format'),
  content: z.string().min(1).max(1024),
  language: z.string().max(8).optional().describe('ISO 639-1 language code'),
  state: z
    .enum(['Charging', 'Faulted', 'Idle', 'Unavailable', 'Suspended', 'Discharging'])
    .optional()
    .describe('Show message only when station is in this state'),
  startDateTime: z.iso.datetime().optional().describe('ISO 8601 start time for the message'),
  endDateTime: z.iso.datetime().optional().describe('ISO 8601 end time for the message'),
  transactionId: z.string().max(36).optional().describe('Limit display to this transaction'),
  evseId: z.coerce.number().int().min(0).optional().describe('OCPP EVSE ID to target'),
  messageExtra: z
    .array(
      z.object({
        format: z
          .enum(['ASCII', 'HTML', 'URI', 'UTF8', 'QRCODE'])
          .describe('Content encoding format'),
        content: z.string().min(1).max(1024).describe('Message body to display on the station'),
        language: z.string().max(8).optional().describe('ISO 639-1 language code'),
      }),
    )
    .min(1)
    .max(4)
    .optional()
    .describe('The same message in up to four more languages (OCPP 2.1 only)'),
});

export function displayMessageRoutes(app: FastifyInstance): void {
  // List display messages for a station
  app.get(
    '/stations/:stationId/display-messages',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Display Messages'],
        summary: 'List display messages for a station',
        operationId: 'listDisplayMessages',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        querystring: zodSchema(listMessagesQuery),
        response: {
          200: paginatedResponse(displayMessageItem),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;
      const query = request.query as z.infer<typeof listMessagesQuery>;

      const { userId } = request.user as { userId: string };
      if (!(await checkStationSiteAccess(stationId, userId))) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const page = query.page;
      const limit = query.limit;
      const offset = (page - 1) * limit;

      const conditions = [eq(displayMessages.stationId, stationId)];
      if (query.status != null) {
        conditions.push(eq(displayMessages.status, query.status));
      }

      const where = and(...conditions);

      const [data, totalResult] = await Promise.all([
        db
          .select()
          .from(displayMessages)
          .where(where)
          .orderBy(...displayMessageListSort.orderBy(query))
          .limit(limit)
          .offset(offset),
        db.select({ count: count() }).from(displayMessages).where(where),
      ]);

      return { data, total: totalResult[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  // Create and send a display message
  app.post(
    '/stations/:stationId/display-messages',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Display Messages'],
        summary: 'Create and send a display message to a station',
        description:
          'Inserts a display_messages row with a freshly allocated ocppMessageId, then dispatches SetDisplayMessage and waits synchronously for the station response. The row status flips to accepted or rejected based on the station reply. Returns 504 on timeout, 502 on station rejection, and 400 if the station is offline or has no running session with the given transactionId. Returns 202 with status queued when the station disconnected before the command reached it: the OCPP server sends it on reconnect and the row stays pending.',
        operationId: 'createDisplayMessage',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        body: zodSchema(createMessageBody),
        response: {
          200: itemResponse(displayMessageItem),
          202: itemResponse(ocppCommandQueued),
          400: errorWith('Bad request', [
            ERROR_CODES.STATION_OFFLINE,
            ERROR_CODES.MESSAGE_TRANSACTION_NOT_RUNNING,
            ERROR_CODES.NOT_SUPPORTED,
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.OCPP_VERSION_MISMATCH,
          ]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          500: errorWith('Internal server error', [ERROR_CODES.MESSAGE_CREATE_FAILED]),
          502: errorWith('Station rejected the command', [ERROR_CODES.MESSAGE_SEND_FAILED]),
          504: errorWith('Station did not respond within timeout', [ERROR_CODES.MESSAGE_TIMEOUT]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;
      const body = request.body as z.infer<typeof createMessageBody>;

      // Find station
      const [station] = await db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          siteId: chargingStations.siteId,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, stationId));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, station.siteId)) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      if (!station.isOnline) {
        await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
        return;
      }

      // SetDisplayMessage is OCPP 2.x only. Reject before INSERT so a 1.6
      // station does not leave an unresolvable pending row behind when the
      // command-translation layer downstream returns NotSupported.
      if (!isOcpp2x(station.ocppProtocol)) {
        await reply.status(400).send({
          error: 'SetDisplayMessage requires OCPP 2.0.1 or 2.1',
          code: 'NOT_SUPPORTED',
        });
        return;
      }

      // A 2.0.1 station cannot show these; refused before the INSERT so no
      // pending row waits for a command the OCPP server would refuse.
      const ocpp201Problem =
        station.ocppProtocol === 'ocpp2.0.1' ? ocpp201DisplayMessageProblem(body) : null;
      if (ocpp201Problem != null) {
        await reply.status(400).send({
          error: `${ocpp201Problem} is not available in OCPP 2.0.1`,
          code: 'OCPP_VERSION_MISMATCH',
        });
        return;
      }

      // A station refuses a message for a transaction it does not know (O02.FR.01): only one that
      // runs there is accepted.
      if (body.transactionId != null) {
        const [running] = await db
          .select({ id: chargingSessions.id })
          .from(chargingSessions)
          .where(
            and(
              eq(chargingSessions.stationId, stationId),
              eq(chargingSessions.transactionId, body.transactionId),
              eq(chargingSessions.status, 'active'),
            ),
          )
          .limit(1);
        if (running == null) {
          await reply.status(400).send({
            error: 'The station has no running session with this transaction ID',
            code: 'MESSAGE_TRANSACTION_NOT_RUNNING',
          });
          return;
        }
      }

      // Generate next ocppMessageId for this station
      const maxResult = await db
        .select({ maxId: sql<number>`COALESCE(MAX(${displayMessages.ocppMessageId}), 0)` })
        .from(displayMessages)
        .where(
          and(
            eq(displayMessages.stationId, stationId),
            // Rows an earlier refresh stored for the automatic station messages.
            notBetween(
              displayMessages.ocppMessageId,
              FIRST_STATION_MESSAGE_SLOT,
              LAST_STATION_MESSAGE_SLOT,
            ),
          ),
        );
      const ocppMessageId = nextDisplayMessageId(maxResult[0]?.maxId ?? 0);

      // Insert row with pending status
      const [message] = await db
        .insert(displayMessages)
        .values({
          stationId,
          ocppMessageId,
          priority: body.priority,
          status: 'pending',
          format: body.format,
          content: body.content,
          language: body.language ?? null,
          state: body.state ?? null,
          startDateTime: body.startDateTime != null ? new Date(body.startDateTime) : null,
          endDateTime: body.endDateTime != null ? new Date(body.endDateTime) : null,
          transactionId: body.transactionId ?? null,
          evseId: body.evseId ?? null,
          messageExtra: body.messageExtra ?? null,
        })
        .returning();

      if (message == null) {
        await reply
          .status(500)
          .send({ error: 'Failed to create message', code: 'MESSAGE_CREATE_FAILED' });
        return;
      }

      // Build OCPP SetDisplayMessage payload
      const messageContent: Record<string, unknown> = {
        format: body.format,
        content: body.content,
      };
      if (body.language != null) messageContent['language'] = body.language;

      const messageInfo: Record<string, unknown> = {
        id: ocppMessageId,
        priority: body.priority,
        message: messageContent,
      };
      if (body.messageExtra != null) messageInfo['messageExtra'] = body.messageExtra;
      if (body.state != null) messageInfo['state'] = body.state;
      if (body.startDateTime != null) messageInfo['startDateTime'] = body.startDateTime;
      if (body.endDateTime != null) messageInfo['endDateTime'] = body.endDateTime;
      if (body.transactionId != null) messageInfo['transactionId'] = body.transactionId;
      if (body.evseId != null) {
        // OCPP names the component of the display: Display (2.1 Part 2 appendix, components).
        messageInfo['display'] = { name: 'Display', evse: { id: body.evseId } };
      }

      const result = await sendOcppCommandAndWait(station.stationId, 'SetDisplayMessage', {
        message: messageInfo,
      });

      // The message row exists from here on, whatever the station answers.
      const auditSet = (outcome: string): Promise<void> =>
        auditStationChange(request, stationId, 'display_message_set', {
          after: {
            messageId: message.id,
            ocppMessageId,
            priority: body.priority,
            format: body.format,
            content: body.content,
            language: body.language ?? null,
            messageExtra: body.messageExtra ?? null,
            state: body.state ?? null,
            startDateTime: body.startDateTime ?? null,
            endDateTime: body.endDateTime ?? null,
            evseId: body.evseId ?? null,
            transactionId: body.transactionId ?? null,
            outcome,
          },
          notes: `SetDisplayMessage (${outcome})`,
        });

      if (result.queued === true) {
        await auditSet('queued (station offline)');
        await reply
          .status(202)
          .send(ocppCommandQueuedBody(station.stationId, 'SetDisplayMessage', result.error));
        return;
      }

      // Refused by the OCPP server for the station's OCPP version: never sent,
      // so the row is rejected instead of left pending.
      const refusal = ocppVersionMismatchReason(result);
      if (refusal != null) {
        await db
          .update(displayMessages)
          .set({ status: 'rejected', updatedAt: new Date() })
          .where(eq(displayMessages.id, message.id));
        await publishDisplayMessageUpdated(station, request.log);
        await auditSet(`refused: ${refusal}`);
        await reply.status(400).send({ error: refusal, code: 'OCPP_VERSION_MISMATCH' });
        return;
      }

      if (result.error != null) {
        const isTimeout = result.timedOut === true;
        await auditSet(isTimeout ? 'timeout' : `error: ${result.error}`);
        await reply.status(isTimeout ? 504 : 502).send({
          error: result.error,
          code: isTimeout ? 'MESSAGE_TIMEOUT' : 'MESSAGE_SEND_FAILED',
        });
        return;
      }

      // Update status based on station response
      const responseStatus = result.response?.['status'] as string | undefined;
      const newStatus =
        responseStatus === 'Accepted' ? ('accepted' as const) : ('rejected' as const);

      // The event projection stores the same reply: only the one that changes the row announces it.
      const [updated] = await db
        .update(displayMessages)
        .set({ status: newStatus, ocppResponse: result.response ?? null, updatedAt: new Date() })
        .where(and(eq(displayMessages.id, message.id), eq(displayMessages.status, 'pending')))
        .returning();
      if (updated != null) await publishDisplayMessageUpdated(station, request.log);
      await auditSet(responseStatus ?? 'unknown');
      if (updated != null) return updated;

      const [current] = await db
        .select()
        .from(displayMessages)
        .where(eq(displayMessages.id, message.id));
      return current;
    },
  );

  // Clear a display message
  app.delete(
    '/stations/:stationId/display-messages/:id',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Display Messages'],
        summary: 'Clear a display message from a station',
        description:
          'Dispatches ClearDisplayMessage to the station for the given OCPP message slot and marks the row cleared on Accepted. Returns 400 if the message is not in accepted state, 502 on station rejection, and 504 on timeout. Returns 202 with status queued when the station is offline: the OCPP server sends the clear on reconnect and the row stays accepted until then.',
        operationId: 'clearDisplayMessage',
        security: [{ bearerAuth: [] }],
        params: zodSchema(messageIdParams),
        response: {
          200: itemResponse(clearMessageResponse),
          202: itemResponse(ocppCommandQueued),
          400: errorWith('Bad request', [
            ERROR_CODES.MESSAGE_CLEAR_REJECTED,
            ERROR_CODES.MESSAGE_NOT_CLEARABLE,
          ]),
          404: errorWith('Message not found', [ERROR_CODES.MESSAGE_NOT_FOUND]),
          502: errorWith('Station rejected the command', [ERROR_CODES.MESSAGE_CLEAR_FAILED]),
          504: errorWith('Station did not respond within timeout', [ERROR_CODES.MESSAGE_TIMEOUT]),
        },
      },
    },
    async (request, reply) => {
      const { stationId, id } = request.params as z.infer<typeof messageIdParams>;

      const [message] = await db
        .select({
          id: displayMessages.id,
          ocppMessageId: displayMessages.ocppMessageId,
          status: displayMessages.status,
          stationOcppId: chargingStations.stationId,
          siteId: chargingStations.siteId,
        })
        .from(displayMessages)
        .innerJoin(chargingStations, eq(displayMessages.stationId, chargingStations.id))
        .where(and(eq(displayMessages.id, id), eq(displayMessages.stationId, stationId)));

      if (message == null) {
        await reply.status(404).send({ error: 'Message not found', code: 'MESSAGE_NOT_FOUND' });
        return;
      }

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, message.siteId)) {
        await reply.status(404).send({ error: 'Message not found', code: 'MESSAGE_NOT_FOUND' });
        return;
      }

      if (message.status !== 'accepted') {
        await reply.status(400).send({
          error: 'Only accepted messages can be cleared',
          code: 'MESSAGE_NOT_CLEARABLE',
        });
        return;
      }

      const result = await sendOcppCommandAndWait(message.stationOcppId, 'ClearDisplayMessage', {
        id: message.ocppMessageId,
      });

      const clearAudit = {
        before: { status: message.status },
        facts: { messageId: message.id, ocppMessageId: message.ocppMessageId },
      };
      if (result.queued === true) {
        await auditStationChange(request, stationId, 'display_message_cleared', {
          ...clearAudit,
          after: { status: message.status },
          notes: 'ClearDisplayMessage (queued (station offline))',
        });
        await reply
          .status(202)
          .send(ocppCommandQueuedBody(message.stationOcppId, 'ClearDisplayMessage', result.error));
        return;
      }

      if (result.error != null) {
        const isTimeout = result.timedOut === true;
        await reply.status(isTimeout ? 504 : 502).send({
          error: result.error,
          code: isTimeout ? 'MESSAGE_TIMEOUT' : 'MESSAGE_CLEAR_FAILED',
        });
        return;
      }

      const responseStatus = result.response?.['status'] as string | undefined;
      if (responseStatus !== 'Accepted') {
        await reply.status(400).send({
          error: `Station rejected clear: ${responseStatus ?? 'Unknown'}`,
          code: 'MESSAGE_CLEAR_REJECTED',
          details: { stationAnswer: responseStatus ?? 'Unknown' },
        });
        return;
      }

      // The event projection stores the same reply: only the one that changes the row announces it.
      const [cleared] = await db
        .update(displayMessages)
        .set({ status: 'cleared', ocppResponse: result.response ?? null, updatedAt: new Date() })
        .where(and(eq(displayMessages.id, id), eq(displayMessages.status, 'accepted')))
        .returning({ id: displayMessages.id });
      if (cleared != null) {
        await publishDisplayMessageUpdated({ id: stationId, siteId: message.siteId }, request.log);
      }
      await auditStationChange(request, stationId, 'display_message_cleared', {
        ...clearAudit,
        after: { status: 'cleared' },
        notes: 'ClearDisplayMessage (Accepted)',
      });

      return { status: 'cleared' };
    },
  );

  // Refresh display messages from station
  app.post(
    '/stations/:stationId/display-messages/refresh',
    {
      onRequest: [authorize('stations:write')],
      schema: {
        tags: ['Display Messages'],
        summary: 'Refresh display messages from a station',
        description:
          'Dispatches GetDisplayMessages to the station. Message data arrives asynchronously via the NotifyDisplayMessages event projection, which upserts rows into display_messages. Returns the synchronous Accepted/Rejected status from the trigger call. Returns 202 with status queued when the station disconnected before the command reached it: the OCPP server sends it on reconnect.',
        operationId: 'refreshDisplayMessages',
        security: [{ bearerAuth: [] }],
        params: zodSchema(stationIdParams),
        response: {
          200: itemResponse(refreshMessageResponse),
          202: itemResponse(ocppCommandQueued),
          400: errorWith('Station offline', [ERROR_CODES.STATION_OFFLINE]),
          404: errorWith('Station not found', [ERROR_CODES.STATION_NOT_FOUND]),
          502: errorWith('Station rejected the command', [ERROR_CODES.MESSAGE_REFRESH_FAILED]),
          504: errorWith('Station did not respond within timeout', [ERROR_CODES.MESSAGE_TIMEOUT]),
        },
      },
    },
    async (request, reply) => {
      const { stationId } = request.params as z.infer<typeof stationIdParams>;

      const [station] = await db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          siteId: chargingStations.siteId,
          isOnline: chargingStations.isOnline,
        })
        .from(chargingStations)
        .where(eq(chargingStations.id, stationId));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, station.siteId)) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      if (!station.isOnline) {
        await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
        return;
      }

      const requestId = Math.floor(Math.random() * 2147483647);

      const result = await sendOcppCommandAndWait(station.stationId, 'GetDisplayMessages', {
        requestId,
      });

      if (result.queued === true) {
        await reply
          .status(202)
          .send(ocppCommandQueuedBody(station.stationId, 'GetDisplayMessages', result.error));
        return;
      }

      if (result.error != null) {
        const isTimeout = result.timedOut === true;
        await reply.status(isTimeout ? 504 : 502).send({
          error: result.error,
          code: isTimeout ? 'MESSAGE_TIMEOUT' : 'MESSAGE_REFRESH_FAILED',
        });
        return;
      }

      const responseStatus = result.response?.['status'] as string | undefined;
      return { status: responseStatus ?? 'Unknown' };
    },
  );
}
