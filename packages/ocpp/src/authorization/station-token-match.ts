// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { asc, desc, sql, type SQL } from 'drizzle-orm';
import { db, driverTokens, pickStationTokenRows, stationTokenMatch } from '@evtivity/database';

export { pickStationTokenRows };

/**
 * The driver tokens a value a station sent matches (`stationTokenMatch` of
 * `@evtivity/database`, the rule the API's simulator start check shares), on
 * the `driver_tokens` table.
 */
export function stationTokenCondition(value: string, type?: string | null): SQL {
  return stationTokenMatch(driverTokens, value, type);
}

export interface LinkableStationToken {
  id: string;
  idToken: string;
  tokenType: string;
  driverId: string | null;
  /** The fleet that owns the card, null for a driver's own card. */
  fleetId: string | null;
  prepaidBalanceCents: number | null;
}

/**
 * The active driver tokens a started session may link to, by the station
 * token rule (`stationTokenCondition`, `pickStationTokenRows`): the exact
 * spelling first, then by id. Only active cards link; Authorize already
 * refused an inactive one. A value that matches two case variants and no exact
 * spelling links nothing (`ambiguous`).
 */
export async function findLinkableStationTokenMatch(
  value: string,
  type?: string | null,
): Promise<{ tokens: LinkableStationToken[]; ambiguous: boolean }> {
  const rows = await db
    .select({
      id: driverTokens.id,
      idToken: driverTokens.idToken,
      tokenType: driverTokens.tokenType,
      isActive: driverTokens.isActive,
      driverId: driverTokens.driverId,
      fleetId: driverTokens.fleetId,
      prepaidBalanceCents: driverTokens.prepaidBalanceCents,
    })
    .from(driverTokens)
    .where(stationTokenCondition(value, type))
    .orderBy(desc(sql`${driverTokens.idToken} = ${value}`), asc(driverTokens.id));
  const picked = pickStationTokenRows(rows, value);
  const tokens = picked.rows
    .filter((r) => r.isActive)
    .map((r) => ({
      id: r.id,
      idToken: r.idToken,
      tokenType: r.tokenType,
      driverId: r.driverId,
      fleetId: r.fleetId,
      prepaidBalanceCents: r.prepaidBalanceCents,
    }));
  return { tokens, ambiguous: picked.ambiguous };
}

export async function findLinkableStationTokens(
  value: string,
  type?: string | null,
): Promise<LinkableStationToken[]> {
  return (await findLinkableStationTokenMatch(value, type)).tokens;
}
