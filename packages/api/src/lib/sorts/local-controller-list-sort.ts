// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { desc } from 'drizzle-orm';
import { chargingStations, localControllers, sites } from '@evtivity/database';
import { defineListSort } from '../list-sort.js';

/** The sortable columns of `GET /v1/local-controllers`. */
export const localControllerListSort = defineListSort(
  {
    stationId: chargingStations.stationId,
    site: sites.name,
    dnsName: localControllers.dnsName,
    online: chargingStations.isOnline,
    firmwareVersion: chargingStations.firmwareVersion,
    createdAt: chargingStations.createdAt,
  },
  {
    tieBreaker: chargingStations.id,
    defaultOrder: [desc(chargingStations.createdAt), desc(chargingStations.id)],
    worded: ['online'],
  },
);
