// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Driver tokens a partner did not get. `ocpi_partners.tokens_unsent_since` is
// the time of the oldest change that did not reach it: every token changed
// since then is sent again, once an hour, until all were taken. One time per
// partner, no row per token: a token sent twice changes nothing there.

import { and, eq, inArray, isNotNull, notInArray, sql } from 'drizzle-orm';
import { db, ocpiPartners } from '@evtivity/database';
import { partnerMayUse } from '../lib/partner-roles.js';

const REPEAT_MS = 60 * 60_000;

// Named in full: Drizzle leaves the table out where a query has only one.
const hasTokensReceiver = sql`EXISTS (
  SELECT 1 FROM ocpi_partner_endpoints e
  WHERE e.partner_id = "ocpi_partners"."id" AND e.module = 'tokens'
    AND e.interface_role = 'RECEIVER')`;

/** Tokens changed at `since` did not reach these partners. */
export async function partnerMissesTokens(
  partnerIds: readonly string[],
  since: Date,
): Promise<void> {
  if (partnerIds.length === 0) return;
  await db
    .update(ocpiPartners)
    .set({
      tokensUnsentSince: sql`LEAST(COALESCE(${ocpiPartners.tokensUnsentSince}, ${since}::timestamptz), ${since}::timestamptz)`,
    })
    .where(inArray(ocpiPartners.id, [...partnerIds]));
}

/**
 * The partners that take driver tokens but may not have them now, beside
 * `served`: suspended, or without the role.
 */
export async function partnersWaitingForTokens(served: readonly string[]): Promise<string[]> {
  const rows = await db
    .select({ id: ocpiPartners.id })
    .from(ocpiPartners)
    .where(
      and(
        inArray(ocpiPartners.status, ['connected', 'suspended']),
        served.length > 0 ? notInArray(ocpiPartners.id, [...served]) : undefined,
        hasTokensReceiver,
      ),
    );
  return rows.map((r) => r.id);
}

/** Every token changed since `since` reached the partner; an older miss noted meanwhile stays. */
export async function partnerHasTokens(partnerId: string, since: Date): Promise<void> {
  await db
    .update(ocpiPartners)
    .set({ tokensUnsentSince: null, tokensTriedAt: null })
    .where(
      and(
        eq(ocpiPartners.id, partnerId),
        // A Date holds milliseconds, the column microseconds.
        sql`date_trunc('milliseconds', ${ocpiPartners.tokensUnsentSince}) = ${since}`,
      ),
    );
}

/** The partners to send missed tokens to now, marked as tried. */
export async function claimDueTokens(
  now: Date,
): Promise<Array<{ partnerId: string; since: Date }>> {
  const rows = await db
    .select()
    .from(ocpiPartners)
    .where(
      and(
        eq(ocpiPartners.status, 'connected'),
        isNotNull(ocpiPartners.tokensUnsentSince),
        sql`(${ocpiPartners.tokensTriedAt} IS NULL
          OR ${ocpiPartners.tokensTriedAt} <= ${new Date(now.getTime() - REPEAT_MS)})`,
        hasTokensReceiver,
      ),
    );
  const due = rows.flatMap((p) =>
    p.tokensUnsentSince != null && partnerMayUse(p, 'emsp/tokens')
      ? [{ partnerId: p.id, since: p.tokensUnsentSince }]
      : [],
  );
  if (due.length > 0) {
    await db
      .update(ocpiPartners)
      .set({ tokensTriedAt: now })
      .where(
        inArray(
          ocpiPartners.id,
          due.map((d) => d.partnerId),
        ),
      );
  }
  return due;
}
