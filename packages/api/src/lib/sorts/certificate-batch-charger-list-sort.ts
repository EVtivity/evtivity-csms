// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { BATCH_RUN_RESULTS } from '@evtivity/services/certificate-batch-step';
import { defineListSort } from '../list-sort.js';

/** The results in the order an operator looks at them. */
const urgency = sql`array_position(ARRAY[${sql.join(
  BATCH_RUN_RESULTS.map((result) => sql`${result}`),
  sql`, `,
)}]::text[], r.result)`;

/** The sortable columns of `GET /v1/certificate-batches/:id/chargers` (`r`). */
export const certificateBatchChargerListSort = defineListSort(
  { name: sql`r.name`, group: sql`r."group"`, result: urgency },
  {
    tieBreaker: sql`r."stationId"`,
    defaultOrder: [sql`${urgency} asc`, sql`r."group" asc`, sql`r.name asc`],
  },
);
