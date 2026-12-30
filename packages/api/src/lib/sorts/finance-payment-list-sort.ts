// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { defineListSort } from '../list-sort.js';

/** The sortable columns of `GET /v1/finance/payments`, over the list alias `p`. */
export const financePaymentListSort = defineListSort(
  {
    occurredAt: sql`p.occurred_at`,
    source: sql`p.source`,
    payerName: sql`p.payer_name`,
    // As the page shows it: money paid back is negative.
    amountCents: sql`CASE WHEN p.source = 'refund' THEN -p.amount_cents ELSE p.amount_cents END`,
    currency: sql`p.currency`,
    method: sql`p.method`,
    status: sql`p.status`,
    reference: sql`p.reference`,
  },
  {
    tieBreaker: sql`p.id`,
    defaultOrder: [sql`p.occurred_at desc`, sql`p.id desc`],
    worded: ['source', 'method', 'status'],
    // What the words depend on: a credit card payment assigned to an invoice reads as that, and
    // each source names its own statuses.
    shownAs: {
      source: sql`CASE WHEN p.source = 'ledger' AND p.method = 'provider' THEN 'assigned' ELSE p.source END`,
      status: sql`p.source || ':' || p.status`,
    },
  },
);
