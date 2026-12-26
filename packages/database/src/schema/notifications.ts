// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  pgTable,
  pgEnum,
  serial,
  varchar,
  text,
  boolean,
  timestamp,
  index,
  unique,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { packedJsonb } from './jsonb.js';
import { drivers } from './drivers.js';

export const notificationChannelEnum = pgEnum('notification_channel', [
  'email',
  'webhook',
  'push',
  'sms',
  'log',
]);

export const notificationStatusEnum = pgEnum('notification_status', ['pending', 'sent', 'failed']);

export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    channel: notificationChannelEnum('channel').notNull(),
    recipient: varchar('recipient', { length: 500 }).notNull(),
    subject: varchar('subject', { length: 500 }),
    body: text('body').notNull(),
    status: notificationStatusEnum('status').notNull().default('pending'),
    eventType: varchar('event_type', { length: 255 }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    metadata: packedJsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_notifications_status').on(table.status),
    index('idx_notifications_created_at').on(table.createdAt),
    index('idx_notifications_event_type').on(table.eventType, table.id),
    index('idx_notifications_status_created').on(table.status, table.createdAt),
  ],
);

export const notificationTemplates = pgTable(
  'notification_templates',
  {
    id: serial('id').primaryKey(),
    eventType: varchar('event_type', { length: 255 }).notNull(),
    channel: notificationChannelEnum('channel').notNull(),
    language: varchar('language', { length: 10 }).notNull().default('en'),
    subject: varchar('subject', { length: 500 }),
    bodyHtml: text('body_html'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('uq_notification_templates').on(table.eventType, table.channel, table.language),
  ],
);

export const ocppEventSettings = pgTable(
  'ocpp_event_settings',
  {
    id: serial('id').primaryKey(),
    eventType: varchar('event_type', { length: 255 }).notNull(),
    channel: notificationChannelEnum('channel').notNull().default('email'),
    recipient: varchar('recipient', { length: 500 }).notNull().default(''),
    templateHtml: text('template_html'),
    language: varchar('language', { length: 10 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('uq_ocpp_event_settings_event_channel').on(table.eventType, table.channel)],
);

export const driverEventSettings = pgTable(
  'driver_event_settings',
  {
    id: serial('id').primaryKey(),
    eventType: varchar('event_type', { length: 255 }).notNull(),
    isEnabled: boolean('is_enabled').notNull().default(true),
    // Channels the operator made mandatory (discussion 56): sent whatever the
    // driver chose. Only for driver preference events; an event turned off
    // (is_enabled false) is never sent, mandatory or not.
    emailMandatory: boolean('email_mandatory').notNull().default(false),
    smsMandatory: boolean('sms_mandatory').notNull().default(false),
    pushMandatory: boolean('push_mandatory').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('uq_driver_event_settings_event_type').on(table.eventType)],
);

// Native push tokens registered by the mobile app (Expo / APNs / FCM). One row
// per device token; the dispatcher fans a driver notification out to all of a
// driver's tokens when push is enabled.
export const driverPushTokens = pgTable(
  'driver_push_tokens',
  {
    id: serial('id').primaryKey(),
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    platform: varchar('platform', { length: 10 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_driver_push_tokens_token').on(table.token),
    index('idx_driver_push_tokens_driver').on(table.driverId),
  ],
);
