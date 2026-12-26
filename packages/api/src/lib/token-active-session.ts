// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, count, eq, inArray } from 'drizzle-orm';
import {
  db,
  chargingSessions,
  driverTokens,
  getSessionsAtOncePerCard,
  pickStationTokenRows,
  stationTokenMatch,
} from '@evtivity/database';
import { sessionsAtOnce } from '@evtivity/lib/sessions-at-once';

/** The driver tokens a station value matches, by the rule the OCPP server authorizes with. */
async function matchedTokens(
  value: string,
  type: string | null,
): Promise<
  Array<{ id: string; sessionsAtOnce: number | null; prepaidBalanceCents: number | null }>
> {
  const rows = await db
    .select({
      id: driverTokens.id,
      idToken: driverTokens.idToken,
      tokenType: driverTokens.tokenType,
      sessionsAtOnce: driverTokens.concurrentSessionLimit,
      prepaidBalanceCents: driverTokens.prepaidBalanceCents,
    })
    .from(driverTokens)
    .where(stationTokenMatch(driverTokens, value, type));
  return pickStationTokenRows(rows, value).rows;
}

/**
 * Whether a token value already runs as many charging sessions as it may (its own Sessions at
 * Once Limit, else the company setting) at the caller's sites, so a station would answer it
 * ConcurrentTx. `type` is the IdToken type a 2.x station sends; null for a 1.6 idTag.
 * `siteIds` are the caller's sites (`getUserSiteIds`), null for access to every site: a session
 * at another site is never revealed; the station's own
 * ConcurrentTx answer still refuses that card.
 */
export async function tokenAtSessionLimit(
  value: string,
  type: string | null,
  siteIds: readonly string[] | null,
): Promise<boolean> {
  if (siteIds != null && siteIds.length === 0) return false;
  const tokens = await matchedTokens(value, type);
  if (tokens.length === 0) return false;
  const [active] = await db
    .select({ count: count() })
    .from(chargingSessions)
    .where(
      and(
        inArray(
          chargingSessions.tokenId,
          tokens.map((t) => t.id),
        ),
        eq(chargingSessions.status, 'active'),
        siteIds == null ? undefined : inArray(chargingSessions.siteId, [...siteIds]),
      ),
    );
  const running = active?.count ?? 0;
  if (running === 0) return false;
  const company = await getSessionsAtOncePerCard();
  // The rule of the OCPP server: a prepaid RFID card 1, its own value, else the company's.
  const allowed = tokens.map((t) =>
    sessionsAtOnce({ prepaid: t.prepaidBalanceCents != null, limit: t.sessionsAtOnce }, company),
  );
  return running >= Math.min(...allowed);
}
