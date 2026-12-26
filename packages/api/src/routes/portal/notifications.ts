// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq, and, sql, desc } from 'drizzle-orm';
import { db } from '@evtivity/database';
import {
  chargingSessions,
  chargingStations,
  drivers,
  driverPushTokens,
  invoices,
  notifications,
  supportCases,
} from '@evtivity/database';
import { zodSchema } from '../../lib/zod-schema.js';
import { successResponse, paginatedResponse, itemResponse } from '../../lib/response-schemas.js';
import { paginationQuery } from '../../lib/pagination.js';
import type { PaginatedResponse } from '../../lib/pagination.js';
import type { DriverJwtPayload } from '../../plugins/auth.js';

const notificationItem = z
  .object({
    id: z.number().int().min(1).describe('Notification ID'),
    channel: z
      .enum(['email', 'webhook', 'sms', 'log', 'push'])
      .describe('Delivery channel used for this notification'),
    subject: z
      .string()
      .max(500)
      .nullable()
      .describe('Subject line (email) or summary text (other channels)'),
    body: z.string().nullable().describe('The message as plain text'),
    reservationId: z.string().nullable().describe('The reservation the notification is about'),
    sessionId: z.string().nullable().describe('The charging session the notification is about'),
    supportCaseId: z.string().nullable().describe('The support case the notification is about'),
    invoiceId: z.string().nullable().describe('The invoice the notification is about'),
    stationId: z
      .string()
      .nullable()
      .describe('OCPP station ID of the charger that is free again (a watched charger)'),
    eventType: z
      .string()
      .max(255)
      .nullable()
      .describe('Domain event type that triggered this notification'),
    createdAt: z.coerce.date().describe('Timestamp the notification was dispatched'),
  })
  .loose();

const unreadCountResponse = z
  .object({
    count: z.number().int().min(0).describe('Number of notifications since lastNotificationReadAt'),
  })
  .loose();

function driverPushFilter(driverId: string): ReturnType<typeof sql> {
  return sql`${notifications.metadata}->>'driverId' = ${driverId} AND ${notifications.channel} = 'push'`;
}

/** The text of a push row, stored as `{"title": ..., "message": ...}`. */
function messageText(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed != null && typeof parsed === 'object' && 'message' in parsed) {
      return typeof parsed.message === 'string' ? parsed.message : '';
    }
  } catch {
    // fail-open: a body that is no JSON is the text itself
  }
  return body;
}

/** What a notification is about, from its metadata. The keys are fixed words of this file. */
const about = (key: string): ReturnType<typeof sql<string | null>> =>
  sql<string | null>`${notifications.metadata}->>'${sql.raw(key)}'`;

export function portalNotificationRoutes(app: FastifyInstance): void {
  app.get(
    '/portal/notifications',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Notifications'],
        summary: 'List notification history for the driver',
        operationId: 'portalListNotifications',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(paginationQuery),
        response: { 200: paginatedResponse(notificationItem) },
      },
    },
    async (request) => {
      const { driverId } = request.user as DriverJwtPayload;
      const { page, limit } = request.query as z.infer<typeof paginationQuery>;
      const offset = (page - 1) * limit;

      const baseFilter = driverPushFilter(driverId);
      const [data, countRows] = await Promise.all([
        db
          .select({
            id: notifications.id,
            channel: notifications.channel,
            subject: notifications.subject,
            body: notifications.body,
            reservationId: about('reservationId'),
            sessionId: sql<string | null>`(
              SELECT s.id FROM ${chargingSessions} s
              JOIN ${chargingStations} st ON st.id = s.station_id
              WHERE s.driver_id = ${driverId}
                -- A refund notice names the session itself.
                AND (s.id = ${about('transactionId')}
                  OR (s.transaction_id = ${about('transactionId')}
                    AND st.station_id = ${about('transactionStationId')}))
              LIMIT 1
            )`,
            supportCaseId: sql<string | null>`(
              SELECT c.id FROM ${supportCases} c
              WHERE c.driver_id = ${driverId} AND c.case_number = ${about('caseNumber')}
            )`,
            invoiceId: sql<string | null>`(
              SELECT i.id FROM ${invoices} i
              WHERE i.driver_id = ${driverId} AND i.invoice_number = ${about('invoiceNumber')}
            )`,
            stationId: about('stationId'),
            eventType: notifications.eventType,
            createdAt: notifications.createdAt,
          })
          .from(notifications)
          .where(baseFilter)
          .orderBy(desc(notifications.createdAt), desc(notifications.id))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(notifications)
          .where(baseFilter),
      ]);

      return {
        data: data.map((row) => ({ ...row, body: messageText(row.body) })),
        total: countRows[0]?.count ?? 0,
      } satisfies PaginatedResponse<(typeof data)[number]>;
    },
  );

  app.get(
    '/portal/notifications/unread-count',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Notifications'],
        summary: 'Get unread notification count',
        operationId: 'portalGetUnreadNotificationCount',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(unreadCountResponse) },
      },
    },
    async (request) => {
      const { driverId } = request.user as DriverJwtPayload;

      // Compare in SQL: a JS Date round trip truncates the microsecond timestamp.
      const lastReadAt = sql`(SELECT ${drivers.lastNotificationReadAt} FROM ${drivers} WHERE ${drivers.id} = ${driverId})`;
      const [result] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(notifications)
        .where(
          sql`${driverPushFilter(driverId)} AND (${lastReadAt} IS NULL OR ${notifications.createdAt} > ${lastReadAt})`,
        );

      return { count: result?.count ?? 0 };
    },
  );

  app.post(
    '/portal/notifications/mark-read',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Notifications'],
        summary: 'Mark all notifications as read',
        operationId: 'portalMarkNotificationsRead',
        security: [{ bearerAuth: [] }],
        response: { 200: successResponse },
      },
    },
    async (request) => {
      const { driverId } = request.user as DriverJwtPayload;

      await db
        .update(drivers)
        // Database clock, so read time and notification created_at share one clock.
        .set({ lastNotificationReadAt: sql`now()` })
        .where(eq(drivers.id, driverId));

      return { success: true as const };
    },
  );

  const pushTokenBody = z.object({
    token: z.string().min(1).max(512).describe('Native push token (Expo / APNs / FCM)'),
    platform: z.enum(['ios', 'android']).describe('Device platform'),
  });
  const pushTokenQuery = z.object({
    token: z.string().min(1).max(512).describe('The push token to remove'),
  });

  app.post(
    '/portal/notifications/push-token',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Notifications'],
        summary: 'Register or refresh a native push token',
        operationId: 'portalRegisterPushToken',
        security: [{ bearerAuth: [] }],
        body: zodSchema(pushTokenBody),
        response: { 200: successResponse },
      },
    },
    async (request) => {
      const { driverId } = request.user as DriverJwtPayload;
      const { token, platform } = request.body as z.infer<typeof pushTokenBody>;
      // Only the token's current owner may update it. A plain Bearer does not
      // prove device ownership, so an upsert that reassigned driver_id would let
      // any driver hijack another driver's token (silently stealing their push
      // delivery). The setWhere keeps a conflicting row owned by a different
      // driver untouched; a device handed to a new user unregisters on logout,
      // clearing the row so the next register inserts cleanly.
      await db
        .insert(driverPushTokens)
        .values({ driverId, token, platform, lastUsedAt: new Date() })
        .onConflictDoUpdate({
          target: driverPushTokens.token,
          set: { platform, lastUsedAt: new Date() },
          setWhere: eq(driverPushTokens.driverId, driverId),
        });
      return { success: true as const };
    },
  );

  app.delete(
    '/portal/notifications/push-token',
    {
      onRequest: [app.authenticateDriver],
      schema: {
        tags: ['Portal Notifications'],
        summary: 'Unregister a native push token',
        operationId: 'portalUnregisterPushToken',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(pushTokenQuery),
        response: { 200: successResponse },
      },
    },
    async (request) => {
      const { driverId } = request.user as DriverJwtPayload;
      const { token } = request.query as z.infer<typeof pushTokenQuery>;
      await db
        .delete(driverPushTokens)
        .where(and(eq(driverPushTokens.token, token), eq(driverPushTokens.driverId, driverId)));
      return { success: true as const };
    },
  );
}
