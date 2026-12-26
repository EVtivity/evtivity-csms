// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one model of the CDRs of a corrected roaming session: charge, credit,
// new charge, credit, new charge. It decides what happens to each of them
// next. The OCPI push, the sweep and the CSMS list all ask it.
//
// Invariant: a partner never holds two charges of a session without the credit
// of the first between them. So a charge goes only when every charge before it
// is closed, and "the partner never got it" is only said when no request for
// it can have arrived (`maybeDelivered`).

import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { db } from '../config.js';
import { ocpiCdrs } from '../schema/ocpi.js';

export interface ChainCdr {
  /** Row id: the order the CDRs were issued in. */
  id: number;
  ocpiCdrId: string;
  isCredit: boolean;
  /** The charge a credit credits. */
  creditedCdrId: string | null;
  pushStatus: string;
  /** A request for it may have reached the partner without an answer we know. */
  maybeDelivered: boolean;
  /** A credit an earlier version left behind; an operator decides about it. */
  heldAt: Date | null;
}

/**
 * send: POST it. drop: the partner never got the charge and it is credited, so
 * neither the charge nor its credit is needed. waiting_for_credit: a charge
 * before it is not closed. waiting_for_original: the credit of a charge the
 * partner may or may not have. held: an operator decides. done: final.
 */
export type CdrStep =
  | 'send'
  | 'drop'
  | 'waiting_for_credit'
  | 'waiting_for_original'
  | 'held'
  | 'done';

const DELIVERED = new Set(['sent', 'confirmed']);
const FINAL = new Set(['sent', 'confirmed', 'not_needed', 'settled_outside']);

/** What happens next to one CDR of a session's chain (every CDR of ours for that session). */
export function nextCdrStep(chain: readonly ChainCdr[], ocpiCdrId: string): CdrStep {
  const cdr = chain.find((c) => c.ocpiCdrId === ocpiCdrId);
  if (cdr == null || FINAL.has(cdr.pushStatus)) return 'done';
  const creditOf = (charge: ChainCdr): ChainCdr | undefined =>
    chain.find((c) => c.isCredit && c.creditedCdrId === charge.ocpiCdrId);

  if (cdr.isCredit) {
    const charge = chain.find((c) => !c.isCredit && c.ocpiCdrId === cdr.creditedCdrId);
    if (charge == null) return 'waiting_for_original';
    if (charge.pushStatus === 'not_needed') return 'drop';
    if (DELIVERED.has(charge.pushStatus)) return cdr.heldAt != null ? 'held' : 'send';
    if (!charge.maybeDelivered) return 'drop';
    return cdr.heldAt != null ? 'held' : 'waiting_for_original';
  }

  const credit = creditOf(cdr);
  if (credit != null) {
    // Settled outside, or never at the partner: the charge must not go out any more.
    if (credit.pushStatus === 'settled_outside' || !cdr.maybeDelivered) return 'drop';
  }
  const open = chain.some((earlier) => {
    if (earlier.isCredit || earlier.id >= cdr.id || earlier.pushStatus === 'not_needed') {
      return false;
    }
    const closing = creditOf(earlier);
    return closing == null || !FINAL.has(closing.pushStatus);
  });
  return open ? 'waiting_for_credit' : 'send';
}

const chainColumns = {
  id: ocpiCdrs.id,
  ocpiCdrId: ocpiCdrs.ocpiCdrId,
  chargingSessionId: ocpiCdrs.chargingSessionId,
  isCredit: ocpiCdrs.isCredit,
  creditedCdrId: sql<string | null>`${ocpiCdrs.cdrData}->>'credit_reference_id'`,
  pushStatus: ocpiCdrs.pushStatus,
  maybeDelivered: ocpiCdrs.maybeDelivered,
  heldAt: ocpiCdrs.heldAt,
};

type Executor = Pick<typeof db, 'select'>;

/** The chains of sessions, by charging session id. */
export async function loadCdrChains(
  sessionIds: readonly string[],
  executor: Executor = db,
): Promise<Map<string, ChainCdr[]>> {
  const chains = new Map<string, ChainCdr[]>();
  if (sessionIds.length === 0) return chains;
  const rows = await executor
    .select(chainColumns)
    .from(ocpiCdrs)
    .where(inArray(ocpiCdrs.chargingSessionId, [...new Set(sessionIds)]))
    .orderBy(asc(ocpiCdrs.id));
  for (const { chargingSessionId, ...cdr } of rows) {
    if (chargingSessionId == null) continue;
    const chain = chains.get(chargingSessionId) ?? [];
    chain.push(cdr);
    chains.set(chargingSessionId, chain);
  }
  return chains;
}

/** The chain of one session with its rows locked, for a decision that is acted on. */
export async function lockCdrChain(tx: Executor, sessionId: string): Promise<ChainCdr[]> {
  const rows = await tx
    .select(chainColumns)
    .from(ocpiCdrs)
    .where(eq(ocpiCdrs.chargingSessionId, sessionId))
    .orderBy(asc(ocpiCdrs.id))
    .for('update');
  return rows;
}

/** The charge and its credit are not needed at the partner: a final state of both. */
export function chargeAndCreditIds(chain: readonly ChainCdr[], ocpiCdrId: string): number[] {
  const cdr = chain.find((c) => c.ocpiCdrId === ocpiCdrId);
  const chargeId = cdr?.isCredit === true ? cdr.creditedCdrId : cdr?.ocpiCdrId;
  return chain
    .filter((c) => (c.isCredit ? c.creditedCdrId : c.ocpiCdrId) === chargeId)
    .filter((c) => !FINAL.has(c.pushStatus))
    .map((c) => c.id);
}

export type SettleCreditResult =
  | {
      status: 'settled';
      creditCdrId: string;
      chargingSessionId: string;
      partnerId: string;
      before: string;
    }
  | { status: 'not_found' }
  /** Not a credit, or one that is sent, settled or not needed. */
  | { status: 'not_open'; pushStatus: string };

/**
 * An operator settled a credit with the partner outside OCPI: it is not sent
 * any more, a charge of it that never arrived is not sent either, and the next
 * charge of the session may go.
 */
export async function settleCreditOutside(creditCdrId: string): Promise<SettleCreditResult> {
  return db.transaction(async (tx): Promise<SettleCreditResult> => {
    const [row] = await tx
      .select({ sessionId: ocpiCdrs.chargingSessionId, partnerId: ocpiCdrs.partnerId })
      .from(ocpiCdrs)
      .where(and(eq(ocpiCdrs.ocpiCdrId, creditCdrId), isNotNull(ocpiCdrs.chargingSessionId)))
      .limit(1);
    if (row?.sessionId == null) return { status: 'not_found' };
    const chain = await lockCdrChain(tx, row.sessionId);
    const credit = chain.find((c) => c.ocpiCdrId === creditCdrId);
    if (credit == null) return { status: 'not_found' };
    if (!credit.isCredit || FINAL.has(credit.pushStatus)) {
      return { status: 'not_open', pushStatus: credit.pushStatus };
    }
    const now = new Date();
    const chargeIds = chargeAndCreditIds(chain, creditCdrId).filter((id) => id !== credit.id);
    await tx
      .update(ocpiCdrs)
      .set({ pushStatus: 'settled_outside', heldAt: null, pushError: null, updatedAt: now })
      .where(eq(ocpiCdrs.id, credit.id));
    if (chargeIds.length > 0) {
      await tx
        .update(ocpiCdrs)
        .set({ pushStatus: 'not_needed', pushError: null, updatedAt: now })
        .where(inArray(ocpiCdrs.id, chargeIds));
    }
    return {
      status: 'settled',
      creditCdrId,
      chargingSessionId: row.sessionId,
      partnerId: row.partnerId,
      before: credit.pushStatus,
    };
  });
}
