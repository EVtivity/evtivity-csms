// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Day replay of the site Layout tab: the station states, charging and power
// of one day (GET /v1/sites/:id/layout/replay) turned into the layout
// stations of a moment, so the 2D and 3D views draw a replayed moment exactly
// like a live one. No three.js here.

import {
  PLUGGED_IN_STATUSES,
  isStatusIn,
  parseConnectorStatus,
} from '@evtivity/lib/charger-status';
import type { LayoutTerminal } from './layout-terminals';
import type { HierarchyLinkNode } from './site-layout-links';
import type { LayoutSession, LayoutSessionDriver, LayoutStation } from './StationCard';

export interface ReplayConnector {
  evseId: number;
  connectorId: number | null;
  initialStatus: string | null;
  changes: Array<{ at: string; status: string }>;
}

/** A session of the replayed day (the car and driver as the live layout returns them, by permission). */
export interface ReplaySession {
  startedAt: string;
  endedAt: string | null;
  energyWh: number;
  /** The OCPP EVSE the session ran on (absent in older replies). */
  evseId?: number | null | undefined;
  /** The session id: null without sessions:read (absent in older replies). */
  id?: string | null | undefined;
  currency?: string | null | undefined;
  vehicle?: LayoutSession['vehicle'];
  driver?: LayoutSessionDriver | null | undefined;
}

export interface ReplayStation {
  id: string;
  initialOnline: boolean;
  onlineChanges: Array<{ at: string; online: boolean }>;
  connectors: ReplayConnector[];
  sessions: ReplaySession[];
  power: Array<{ at: string; kw: number }>;
}

export interface ReplayDay {
  date: string;
  timezone: string;
  /** Start of the day in the site's time zone. */
  from: string;
  /** The next midnight, exclusive. */
  to: string;
  stations: ReplayStation[];
}

/** Power samples are 5-minute averages; a sample counts for its bucket only (no sample: 0 kW). */
export const REPLAY_BUCKET_MS = 5 * 60_000;

/** Replay speeds: replayed minutes per real second. */
export const REPLAY_SPEEDS = [5, 15, 60] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

/** A connector status of the replay (OCPP or stored spelling) in the layout's lowercase form. */
export function normalizeConnectorStatus(status: string | null): string {
  if (status == null) return 'unknown';
  const known = parseConnectorStatus(status);
  return isStatusIn(PLUGGED_IN_STATUSES, known) ? 'occupied' : (known ?? status.toLowerCase());
}

function lastBefore<T extends { at: string }>(changes: readonly T[], at: number): T | null {
  let found: T | null = null;
  for (const c of changes) {
    if (Date.parse(c.at) <= at) found = c;
    else break;
  }
  return found;
}

/**
 * The session running at `at`; an open session runs until `openUntil` (now,
 * or the end of the day). Of sessions running at once (a dual-port pedestal),
 * the newest started one, as the live layout shows the newest active session.
 */
export function sessionAt(
  sessions: readonly ReplaySession[],
  at: number,
  openUntil: number,
): (ReplaySession & { energySoFarWh: number }) | null {
  let found: (ReplaySession & { energySoFarWh: number }) | null = null;
  for (const s of sessions) {
    const start = Date.parse(s.startedAt);
    const end = s.endedAt != null ? Date.parse(s.endedAt) : openUntil;
    if (start <= at && at < end) {
      if (found != null && Date.parse(found.startedAt) > start) continue;
      // Energy so far, spread evenly over the session.
      const share = end > start ? (at - start) / (end - start) : 1;
      found = {
        ...s,
        energySoFarWh: Math.round(s.energyWh * Math.min(1, Math.max(0, share))),
      };
    }
  }
  return found;
}

/**
 * The layout session of a replayed one, so the 3D view draws the same car and
 * driver avatar as live: only when the replay named it (sessions:read); the
 * driver only when the replay returned one (drivers:read, not erased).
 */
export function replayLayoutSession(
  session: ReplaySession & { energySoFarWh: number },
): LayoutSession | null {
  if (session.id == null) return null;
  return {
    id: session.id,
    startedAt: session.startedAt,
    energyDeliveredWh: session.energySoFarWh,
    currentCostCents: null,
    currency: session.currency ?? '',
    evseId: session.evseId ?? null,
    driver: session.driver ?? null,
    vehicle: session.vehicle ?? null,
  };
}

/** The power draw of the bucket holding `at`, or 0. */
export function powerAt(power: ReplayStation['power'], at: number): number {
  const sample = lastBefore(power, at);
  if (sample == null) return 0;
  return at - Date.parse(sample.at) < REPLAY_BUCKET_MS ? sample.kw : 0;
}

export interface ReplayFrame {
  stations: LayoutStation[];
  power: Map<string, { currentDrawKw: number; allocatedLimitKw: number | null }>;
}

/** What the live layout says of now, which the replay does not know for its day. */
const NOT_REPLAYED = {
  displayMessage: null,
  screenMessage: null,
  priceDisplay: null,
  signal: null,
  inMaintenance: false,
  reservation: null,
  maintenanceWindow: null,
} satisfies Partial<LayoutStation>;

/**
 * The layout at moment `at` (ms) of a replayed day: each station's online
 * state, connector statuses, a session's energy so far and its power draw.
 * Stations the replay does not cover keep their layout but show offline.
 * The session carries the car and driver the replay returned (as live, by
 * permission) and plugs in at the EVSE it ran on, so a dual-port pedestal
 * shows the car at the right port. Live-only data (`NOT_REPLAYED`,
 * the running cost) is left out. `now` ends sessions still open on
 * today's replay.
 */
export function replayFrame(
  day: ReplayDay,
  stations: readonly LayoutStation[],
  at: number,
  now: number = Date.now(),
): ReplayFrame {
  const byId = new Map(day.stations.map((s) => [s.id, s]));
  const openUntil = Math.min(Date.parse(day.to), now);
  const power = new Map<string, { currentDrawKw: number; allocatedLimitKw: number | null }>();
  const frame = stations.map((station): LayoutStation => {
    const r = byId.get(station.id);
    if (r == null) {
      return {
        ...station,
        ...NOT_REPLAYED,
        isOnline: false,
        session: null,
      };
    }
    const online = lastBefore(r.onlineChanges, at)?.online ?? r.initialOnline;
    const session = sessionAt(r.sessions, at, openUntil);
    const statusOf = (evseId: number, connectorId: number): string | null => {
      const c =
        r.connectors.find((x) => x.evseId === evseId && x.connectorId === connectorId) ??
        r.connectors.find((x) => x.evseId === evseId && x.connectorId == null);
      if (c == null) return null;
      return normalizeConnectorStatus(lastBefore(c.changes, at)?.status ?? c.initialStatus);
    };
    const withStatus = station.evses.map((evse) => ({
      ...evse,
      connectors: evse.connectors.map((conn) => ({
        ...conn,
        status:
          statusOf(evse.evseId, conn.connectorId) ?? (session != null ? 'occupied' : 'available'),
      })),
    }));
    // The session's energy goes on a connector of the EVSE it ran on (the
    // plugged one first), else on the first plugged connector, else the first.
    const own =
      session?.evseId != null
        ? (withStatus.find((e) => e.evseId === session.evseId)?.connectors ?? [])
        : [];
    const flat = withStatus.flatMap((e) => e.connectors);
    const carrier =
      session == null
        ? null
        : (own.find((c) => c.status === 'occupied') ??
          own[0] ??
          flat.find((c) => c.status === 'occupied') ??
          flat[0] ??
          null);
    // Every EVSE plugs in for the session that ran on it, with its own car and
    // driver (the live layout's `evses[].session`); a session that names no EVSE
    // plugs in on the carrier connector, as before.
    const unknownEvse = session != null && session.evseId == null;
    const evses = withStatus.map((evse) => {
      const own = sessionAt(
        r.sessions.filter((x) => x.evseId === evse.evseId),
        at,
        openUntil,
      );
      const plug =
        own == null
          ? null
          : (evse.connectors.find((c) => c.status === 'occupied') ?? evse.connectors[0] ?? null);
      const layoutSession = own != null ? replayLayoutSession(own) : null;
      return {
        ...evse,
        session:
          layoutSession == null
            ? null
            : {
                id: layoutSession.id,
                startedAt: layoutSession.startedAt,
                energyDeliveredWh: layoutSession.energyDeliveredWh,
                currentCostCents: null,
                currency: layoutSession.currency,
                driver: layoutSession.driver,
                vehicle: layoutSession.vehicle ?? null,
              },
        connectors: evse.connectors.map((conn) => {
          const byEvse = own != null && conn === plug;
          const byCarrier = unknownEvse && conn === carrier;
          return {
            ...conn,
            isPluggedIn: byEvse || byCarrier,
            energyDeliveredWh: byEvse
              ? own.energySoFarWh
              : byCarrier
                ? session.energySoFarWh
                : null,
          };
        }),
      };
    });
    const statuses = evses.flatMap((e) => e.connectors.map((c) => c.status));
    const status = statuses.includes('faulted')
      ? 'faulted'
      : statuses.length > 0 && statuses.every((s) => s === 'unavailable')
        ? 'unavailable'
        : statuses.includes('reserved')
          ? 'reserved'
          : session != null
            ? 'charging'
            : statuses.includes('occupied')
              ? 'ev_connected'
              : 'available';
    power.set(station.id, {
      currentDrawKw: online ? powerAt(r.power, at) : 0,
      allocatedLimitKw: null,
    });
    return {
      ...station,
      ...NOT_REPLAYED,
      status,
      statusReason: null,
      isOnline: online,
      session: session != null ? replayLayoutSession(session) : null,
      evses,
    };
  });
  return { stations: frame, power };
}

/** The hierarchy without what flows now: no supply of batteries and solar, no fixed load. */
export function withoutLiveSupply(nodes: readonly HierarchyLinkNode[]): HierarchyLinkNode[] {
  return nodes.map((node) => ({
    ...node,
    ownFixedKw: 0,
    circuits: node.circuits.map((circuit) => ({ ...circuit, unmanagedLoads: [] })),
    energyAssets: node.energyAssets?.map((asset) => ({
      ...asset,
      supply: { state: 'none' as const, creditKw: 0 },
    })),
    childPanels: withoutLiveSupply(node.childPanels),
  }));
}

/** The payment terminals without their state of now. */
export function withoutTerminalState(
  terminals: ReadonlyMap<string, readonly LayoutTerminal[]>,
): Map<string, LayoutTerminal[]> {
  return new Map(
    [...terminals].map(([id, list]) => [id, list.map((t) => ({ ...t, online: null }))]),
  );
}

/** The moment of `minute` (0 to 1439) into a replayed day. */
export function replayMoment(day: Pick<ReplayDay, 'from' | 'to'>, minute: number): number {
  const from = Date.parse(day.from);
  const to = Date.parse(day.to);
  return Math.min(to, from + Math.round(minute) * 60_000);
}

/** The last minute of the day that has happened (`now` on today), else the end of the day. */
export function replayLastMinute(
  day: Pick<ReplayDay, 'from' | 'to'>,
  now: number = Date.now(),
): number {
  const from = Date.parse(day.from);
  const end = Math.min(Date.parse(day.to), now);
  // `to` is the next midnight (exclusive): the last minute of the day is 1439.
  return Math.min(1439, Math.max(0, Math.floor((end - from) / 60_000)));
}
