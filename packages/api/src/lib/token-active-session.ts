// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, inArray } from 'drizzle-orm';
import {
  db,
  chargingSessions,
  driverTokens,
  pickStationTokenRows,
  stationTokenMatch,
} from '@evtivity/database';

/** The driver tokens a station value matches, by the rule the OCPP server authorizes with. */
async function matchedTokenIds(value: string, type: string | null): Promise<string[]> {
  const rows = await db
    .select({
      id: driverTokens.id,
      idToken: driverTokens.idToken,
      tokenType: driverTokens.tokenType,
    })
    .from(driverTokens)
    .where(stationTokenMatch(driverTokens, value, type));
  return pickStationTokenRows(rows, value).rows.map((r) => r.id);
}

/**
 * Whether a token value already has an active charging session at one of the
 * caller's sites, so a station would answer it ConcurrentTx. `type` is the
 * IdToken type a 2.x station sends; null for a 1.6 idTag. `siteIds` are the
 * caller's sites (`getUserSiteIds`), null for access to every site: a session
 * at another site is never revealed (security review Z-L2 of beta.23); the
 * station's own ConcurrentTx answer still refuses that card.
 */
export async function tokenHasActiveSession(
  value: string,
  type: string | null,
  siteIds: readonly string[] | null,
): Promise<boolean> {
  if (siteIds != null && siteIds.length === 0) return false;
  const tokenIds = await matchedTokenIds(value, type);
  if (tokenIds.length === 0) return false;
  const [active] = await db
    .select({ id: chargingSessions.id })
    .from(chargingSessions)
    .where(
      and(
        inArray(chargingSessions.tokenId, tokenIds),
        eq(chargingSessions.status, 'active'),
        siteIds == null ? undefined : inArray(chargingSessions.siteId, [...siteIds]),
      ),
    )
    .limit(1);
  return active != null;
}
