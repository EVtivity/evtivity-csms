// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { defineListSort } from '../list-sort.js';

/** The sortable columns of `GET /v1/finance/payments`, over the list alias `p`. */
export const financePaymentListSort = defineListSort(
  {
    occurredAt: sql`p.occurred_at`,
    source: sql`p.source`,
    payerName: sql`p.payer_name`,
    amountCents: sql`p.amount_cents`,
    currency: sql`p.currency`,
    method: sql`p.method`,
    status: sql`p.status`,
    reference: sql`p.reference`,
  },
  {
    tieBreaker: sql`p.id`,
    defaultOrder: [sql`p.occurred_at desc`, sql`p.id desc`],
  },
);
