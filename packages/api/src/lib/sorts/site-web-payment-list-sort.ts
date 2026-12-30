// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { desc } from 'drizzle-orm';
import { chargingStations } from '@evtivity/database';
import { defineListSort } from '../list-sort.js';

/**
 * The sortable columns of `GET /v1/sites/:id/web-payments`. The status and the last
 * change are decided after the query (`describeStation`), so they do not sort.
 */
export const siteWebPaymentListSort = defineListSort(
  { stationId: chargingStations.stationId, online: chargingStations.isOnline },
  {
    tieBreaker: chargingStations.id,
    defaultOrder: [desc(chargingStations.createdAt), desc(chargingStations.id)],
    worded: ['online'],
  },
);
