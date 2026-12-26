// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Blocked driver tokens a partner refuses for good (`ocpi_refused_tokens`): it
// may still accept the card. The partner page shows them, and each goes out
// again once a day. A token leaves the list when the partner takes it, or
// when it is valid again.

import { and, eq, inArray, lte, notInArray, sql } from 'drizzle-orm';
import { db, ocpiPartners, ocpiRefusedTokens } from '@evtivity/database';
import { partnerMayUse } from '../lib/partner-roles.js';

/** The sync log's reason; the partner page words it. */
export const BLOCKED_TOKENS_REFUSED = 'PARTNER_REFUSED_BLOCKED_TOKENS';

const REPEAT_MS = 24 * 60 * 60_000;
/** The partner's own words, cut: they are shown, never read. */
const MAX_REASON = 200;

export interface TokenOutcome {
  idToken: string;
  /** The OCPI type: a partner knows a Token by uid and type. */
  tokenType: string;
  /** Why the partner refused it although it is blocked; null: nothing is open. */
  refusal: string | null;
}

/** Stores what the partner answered to a batch of tokens. */
export async function recordTokenOutcomes(
  partnerId: string,
  outcomes: readonly TokenOutcome[],
): Promise<void> {
  const settled = outcomes.filter((o) => o.refusal == null);
  if (settled.length > 0) {
    await db.delete(ocpiRefusedTokens).where(
      and(
        eq(ocpiRefusedTokens.partnerId, partnerId),
        sql`(${ocpiRefusedTokens.idToken}, ${ocpiRefusedTokens.tokenType}) IN (${sql.join(
          settled.map((o) => sql`(${o.idToken}, ${o.tokenType})`),
          sql`, `,
        )})`,
      ),
    );
  }
  const refused = new Map(
    outcomes.flatMap(({ idToken, tokenType, refusal }) =>
      refusal != null
        ? [
            [
              `${tokenType} ${idToken}`,
              { partnerId, idToken, tokenType, reason: refusal.slice(0, MAX_REASON) },
            ] as const,
          ]
        : [],
    ),
  );
  if (refused.size > 0) {
    await db
      .insert(ocpiRefusedTokens)
      .values([...refused.values()])
      .onConflictDoUpdate({
        target: [
          ocpiRefusedTokens.partnerId,
          ocpiRefusedTokens.idToken,
          ocpiRefusedTokens.tokenType,
        ],
        set: { reason: sql`excluded.reason` },
      });
  }
}

/** The card numbers a partner refused, oldest try first. */
export async function refusedTokenIds(partnerId: string): Promise<string[]> {
  const rows = await db
    .select({ idToken: ocpiRefusedTokens.idToken })
    .from(ocpiRefusedTokens)
    .where(eq(ocpiRefusedTokens.partnerId, partnerId))
    .groupBy(ocpiRefusedTokens.idToken)
    .orderBy(sql`min(${ocpiRefusedTokens.triedAt})`, ocpiRefusedTokens.idToken);
  return rows.map((r) => r.idToken);
}

/** Drops refusals of numbers that are no driver token any more, of this list. */
export async function dropUnknownRefusals(
  partnerId: string,
  asked: readonly string[],
  found: readonly string[],
): Promise<void> {
  await db
    .delete(ocpiRefusedTokens)
    .where(
      and(
        eq(ocpiRefusedTokens.partnerId, partnerId),
        inArray(ocpiRefusedTokens.idToken, [...asked]),
        found.length > 0 ? notInArray(ocpiRefusedTokens.idToken, [...found]) : undefined,
      ),
    );
}

/** The partners to ask again now, their refusals marked as tried. */
export async function claimDueRefusals(now: Date): Promise<string[]> {
  const due = new Date(now.getTime() - REPEAT_MS);
  const rows = await db
    .selectDistinct({
      id: ocpiPartners.id,
      status: ocpiPartners.status,
      approvedRoles: ocpiPartners.approvedRoles,
    })
    .from(ocpiRefusedTokens)
    .innerJoin(ocpiPartners, eq(ocpiPartners.id, ocpiRefusedTokens.partnerId))
    .where(and(eq(ocpiPartners.status, 'connected'), lte(ocpiRefusedTokens.triedAt, due)));
  const partnerIds = rows.filter((p) => partnerMayUse(p, 'emsp/tokens')).map((p) => p.id);
  if (partnerIds.length > 0) {
    await db
      .update(ocpiRefusedTokens)
      .set({ triedAt: now })
      .where(inArray(ocpiRefusedTokens.partnerId, partnerIds));
  }
  return partnerIds;
}
