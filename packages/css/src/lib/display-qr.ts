// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** What the display of a simulated station shows: null for an unknown station or no dynamic QR code. */
export type DisplayQrLookup = (stationId: string, evseId: number, atMs: number) => string | null;

/** Long enough that a code of this age is refused at every validity time a station can have. */
const EXPIRED_AGE_MS = 24 * 60 * 60 * 1000;

const PATH = /^\/display\/([^/]+)\/(\d+)$/;

/**
 * `GET /display/<station ID>/<EVSE>` of the simulator's health port: the
 * dynamic QR code the simulated display shows now, and one of a day ago to try
 * an expired code. A person cannot look at a simulated display, so this is it.
 * Null for any other path.
 */
export function displayQrReply(
  url: string | undefined,
  lookup: DisplayQrLookup,
  nowMs: number = Date.now(),
): { status: number; body: Record<string, unknown> } | null {
  const match = PATH.exec(url ?? '');
  if (match == null) return null;
  const evseId = Number(match[2]);
  let stationId: string;
  try {
    stationId = decodeURIComponent(match[1] ?? '');
  } catch {
    // fail-open: a malformed name is simply not a station
    return { status: 404, body: { error: 'Unknown station' } };
  }
  const current = lookup(stationId, evseId, nowMs);
  if (current == null) {
    return {
      status: 404,
      body: { error: 'No simulated station with this ID shows a dynamic QR code' },
    };
  }
  return {
    status: 200,
    body: { current, expired: lookup(stationId, evseId, nowMs - EXPIRED_AGE_MS) },
  };
}
