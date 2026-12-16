// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { logger } from './lib/logger.js';

/**
 * The station URL of the Local Controller a station is a member of, when it may connect there:
 * a wss:// URL on the controller's registered DNS name, without credentials, query or fragment.
 * The CSMS sends a member this URL in SetNetworkProfile (Connect Through Local Controller), so a
 * simulator follows the CSMS membership exactly; a station that is no member gets null.
 */
export function memberControllerTarget(
  lcUrl: string | null,
  dnsName: string | null,
): string | null {
  if (lcUrl == null || dnsName == null) return null;
  const url = URL.parse(lcUrl);
  if (url == null || url.protocol !== 'wss:') return null;
  if (url.hostname.toLowerCase() !== dnsName.toLowerCase()) return null;
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    return null;
  }
  return lcUrl;
}

/** Reads the controller station URL a station may connect to (see memberControllerTarget). */
export async function readMemberControllerUrl(
  sql: postgres.Sql,
  stationId: string,
): Promise<string | null> {
  try {
    const [row] = await sql<Array<{ lc_url: string | null; dns_name: string | null }>>`
      SELECT lc.lc_url, lc.dns_name
      FROM charging_stations m
      JOIN local_controllers lc ON lc.station_id = m.local_controller_id
      WHERE m.station_id = ${stationId}
    `;
    return memberControllerTarget(row?.lc_url ?? null, row?.dns_name ?? null);
  } catch (err) {
    logger.warn(
      { err, stationId },
      'Local Controller membership read failed, only the OCPP server is allowed',
    );
    return null;
  }
}
