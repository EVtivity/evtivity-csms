// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { CERTIFICATE_HEALTH } from '@evtivity/lib/certificate-health';
import { defineListSort } from '../list-sort.js';

/** The states by urgency, the most urgent first. */
const urgency = sql`array_position(ARRAY[${sql.join(
  CERTIFICATE_HEALTH.map((state) => sql`${state}`),
  sql`, `,
)}]::text[], d.health)`;

/**
 * The sortable columns of `GET /v1/certificates/devices` over `CERTIFICATE_DEVICES_SQL` (`d`).
 * Without a sort the most urgent come first, then by name: the page is a work list.
 */
export const certificateDeviceListSort = defineListSort(
  {
    name: sql`d.name`,
    type: sql`d.type`,
    site: sql`d."siteName"`,
    status: urgency,
    expires: sql`d."validTo"`,
    lastRenewal: sql`d."renewedAt"`,
  },
  {
    tieBreaker: sql`d.id`,
    defaultOrder: [sql`${urgency} asc`, sql`d.name asc`, sql`d.id asc`],
    worded: ['type'],
  },
);
