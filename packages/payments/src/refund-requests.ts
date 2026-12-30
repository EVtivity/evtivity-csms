// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db, paymentRefundRequests } from '@evtivity/database';
import type { RefundPart } from '@evtivity/database';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** What a request id is bound to, besides the payment. */
export interface IdentifiedRefund {
  /** The caller's id of this request: sent again, it answers with the refund it made. */
  requestId?: string | undefined;
  amountCents?: number | undefined;
  /** The reason as the caller sent it. */
  reason?: string | null | undefined;
}

/** The request id was used for another payment, amount or reason. Undoes the transaction. */
export class RefundRequestIdReused extends Error {
  constructor() {
    super('The request id was already used for another refund');
    this.name = 'RefundRequestIdReused';
  }
}

function contentHash({ amountCents, reason }: IdentifiedRefund): string {
  return createHash('sha256')
    .update(JSON.stringify([amountCents ?? null, reason ?? null]))
    .digest('hex');
}

/**
 * The parts of the refund this request id began, null for a new one. Read with the payment record
 * locked: a request with the same id that runs now has committed or was undone.
 */
export async function refundOfRequest(
  tx: Tx,
  recordId: number,
  request: IdentifiedRefund,
): Promise<RefundPart[] | null> {
  if (request.requestId == null) return null;
  const [row] = await tx
    .select()
    .from(paymentRefundRequests)
    .where(eq(paymentRefundRequests.requestId, request.requestId));
  if (row == null) return null;
  if (row.paymentRecordId !== recordId || row.contentHash !== contentHash(request)) {
    throw new RefundRequestIdReused();
  }
  return row.parts;
}

/**
 * Binds the request id to the refund that begins in this transaction. Two payments at once are not
 * kept apart by the record lock, but by the primary key.
 */
export async function claimRefundRequest(
  tx: Tx,
  recordId: number,
  request: IdentifiedRefund,
  parts: RefundPart[],
): Promise<void> {
  if (request.requestId == null) return;
  const claimed = await tx
    .insert(paymentRefundRequests)
    .values({
      requestId: request.requestId,
      paymentRecordId: recordId,
      contentHash: contentHash(request),
      parts,
    })
    .onConflictDoNothing({ target: paymentRefundRequests.requestId })
    .returning({ requestId: paymentRefundRequests.requestId });
  if (claimed.length === 0) throw new RefundRequestIdReused();
}
