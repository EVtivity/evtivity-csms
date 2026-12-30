// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { desc } from 'drizzle-orm';
import { receivedPayments } from '@evtivity/database';
import { defineListSort } from '../list-sort.js';

/** The sortable columns of `GET /v1/received-payments` (`api/routes.md`, "List sorting"). */
export const receivedPaymentListSort = defineListSort(
  {
    receivedAt: receivedPayments.receivedAt,
    amountCents: receivedPayments.amountCents,
    method: receivedPayments.method,
    reference: receivedPayments.reference,
    createdAt: receivedPayments.createdAt,
  },
  {
    tieBreaker: receivedPayments.id,
    defaultOrder: [desc(receivedPayments.receivedAt), desc(receivedPayments.id)],
    worded: ['method'],
  },
);
