// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { desc, sql } from 'drizzle-orm';
import { notifications } from '@evtivity/database';
import { defineListSort } from '../list-sort.js';

/**
 * The recipient as every reader may see it. The address of a web call can hold a secret in its
 * path, query or sign-in part, so only its host is shown, searched and sorted.
 */
export const shownRecipient = sql<string>`CASE WHEN ${notifications.channel} = 'webhook'
  THEN coalesce(substring(${notifications.recipient} from '^[A-Za-z]+://(?:[^/?#\\\\]*@)?(\\[[^]]*\\]|[^/?#:\\\\@]+)'), '')
  ELSE ${notifications.recipient} END`;

/**
 * The sortable columns of `GET /v1/notifications` (`api/routes.md`, "List sorting"). The
 * timestamp sorts as the log tabs show it: the send time, else the creation time.
 */
export const notificationListSort = defineListSort(
  {
    timestamp: sql`coalesce(${notifications.sentAt}, ${notifications.createdAt})`,
    recipient: shownRecipient,
    subject: notifications.subject,
    eventType: notifications.eventType,
    status: notifications.status,
  },
  {
    tieBreaker: notifications.id,
    defaultOrder: [desc(notifications.createdAt), desc(notifications.id)],
    worded: ['eventType', 'status'],
  },
);
