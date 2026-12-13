// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import crypto from 'node:crypto';
import type postgres from 'postgres';
import {
  awaitPubSubReply,
  isOcpp2x,
  OCPP_COMMAND_RESULTS_CHANNEL,
  publishOcppCommand,
  type Logger,
  type PubSubClient,
} from '@evtivity/lib';
import {
  latestEvsePhaseCurrentA,
  latestEvsePhaseCurrentAtMs,
} from '@evtivity/services/load-management-site-status';
import {
  evseLimitAwaitsReading,
  type EvseFollowReading,
  type EvseLimitTarget,
} from '@evtivity/load-rules/load-limit-views';

/** How many sends the ledger keeps: far more than the sends in flight at once. */
export const FOLLOW_READING_LEDGER_SIZE = 10_000;

/** Reading requests per EVSE and accepted send: one at the acceptance, one second ask. */
export const FOLLOW_READING_ASKS_PER_SEND = 2;

/**
 * The wait before the second ask, ms. IEC 61851-1 lets an EV take several seconds
 * to come down after the station lowers its pilot signal, so a reading taken at
 * the acceptance can still show the old draw (owner decision D9, 2026-12-08).
 */
export const FOLLOW_READING_RETRY_MS = 6_000;

/** Second asks pending at once per station: two per EVSE of a 16-EVSE master. */
export const FOLLOW_READING_RETRIES_PER_STATION = 32;

/** How far back the second ask looks for the EVSE's latest reading, by receipt time. */
const READING_WINDOW_SECONDS = 60;

/**
 * A bound on the station timestamp of those readings, only so the station,
 * measurand and timestamp index serves the query. A station clock further behind
 * hides its reading, and the gate then asks again.
 */
const READING_STATION_CLOCK_BOUND_SECONDS = 600;

/**
 * How long the OCPP process waits for the result of a reading request: an
 * unkeyed CALL waits at most 30 s in the station's queue, then 30 s for the answer.
 */
export const FOLLOW_READING_REPLY_WAIT_MS = 65_000;

/** Stations remembered as refusing reading requests: far more than one process holds. */
export const FOLLOW_READING_REFUSALS_SIZE = 10_000;

/** The asks made per send, so a duplicate reply asks nothing again. */
export interface FollowReadingLedger {
  /** True when `ask` (1 or 2) is the next ask of the key, at most `FOLLOW_READING_ASKS_PER_SEND`. */
  claim: (key: string, ask: number) => boolean;
}

/** A ledger of the newest `size` send keys (a command id is unique per send). */
export function createFollowReadingLedger(size = FOLLOW_READING_LEDGER_SIZE): FollowReadingLedger {
  const asks = new Map<string, number>();
  return {
    claim(key: string, ask: number): boolean {
      const made = asks.get(key) ?? 0;
      if (ask !== made + 1 || ask > FOLLOW_READING_ASKS_PER_SEND) return false;
      if (!asks.has(key) && asks.size >= size) {
        const oldest = asks.keys().next().value;
        if (oldest != null) asks.delete(oldest);
      }
      asks.set(key, ask);
      return true;
    },
  };
}

/**
 * The stations that refused a reading request or never answered one: they are
 * asked nothing more until they reconnect.
 */
export interface FollowReadingRefusals {
  mark: (stationOcppId: string) => void;
  has: (stationOcppId: string) => boolean;
  clear: (stationOcppId: string) => void;
}

/** The refusals of the newest `size` stations marked, oldest dropped first. */
export function createFollowReadingRefusals(
  size = FOLLOW_READING_REFUSALS_SIZE,
): FollowReadingRefusals {
  const stations = new Set<string>();
  return {
    mark(stationOcppId) {
      stations.delete(stationOcppId);
      if (stations.size >= size) {
        const oldest = stations.values().next().value;
        if (oldest != null) stations.delete(oldest);
      }
      stations.add(stationOcppId);
    },
    has: (stationOcppId) => stations.has(stationOcppId),
    clear(stationOcppId) {
      stations.delete(stationOcppId);
    },
  };
}

/**
 * How the station answered a reading request, from its result on
 * `ocpp_command_results`: `refused` for any status but Accepted or a CALLERROR,
 * `unanswered` for a response timeout, `failed` when it never reached the
 * station or no result came.
 */
export type FollowReadingOutcome = 'accepted' | 'refused' | 'unanswered' | 'failed';

export function followReadingOutcome(result: unknown): FollowReadingOutcome {
  if (result == null || typeof result !== 'object') return 'failed';
  const fields = result as Record<string, unknown>;
  const response = fields['response'];
  if (response != null && typeof response === 'object') {
    return (response as Record<string, unknown>)['status'] === 'Accepted' ? 'accepted' : 'refused';
  }
  if (fields['timedOut'] === true) return 'unanswered';
  const error = fields['error'];
  return typeof error === 'string' && error.startsWith('CALLERROR ') ? 'refused' : 'failed';
}

/** The second asks waiting in this OCPP process, per station. */
export interface FollowReadingRetries {
  /** Schedules `run` once per key after the retry wait; false past the station's bound. */
  schedule: (stationOcppId: string, key: string, run: () => Promise<void>) => boolean;
  /** Cancels every second ask of a station (it disconnected). */
  cancelStation: (stationOcppId: string) => void;
  pending: (stationOcppId: string) => number;
}

export function createFollowReadingRetries(
  delayMs = FOLLOW_READING_RETRY_MS,
  perStation = FOLLOW_READING_RETRIES_PER_STATION,
): FollowReadingRetries {
  const timers = new Map<string, Map<string, ReturnType<typeof setTimeout>>>();
  return {
    schedule(stationOcppId, key, run) {
      const station = timers.get(stationOcppId) ?? new Map<string, ReturnType<typeof setTimeout>>();
      if (station.has(key) || station.size >= perStation) return false;
      const timer = setTimeout(() => {
        station.delete(key);
        if (station.size === 0 && timers.get(stationOcppId) === station) {
          timers.delete(stationOcppId);
        }
        void run();
      }, delayMs);
      // A pending second ask never holds a stopping process.
      timer.unref();
      station.set(key, timer);
      timers.set(stationOcppId, station);
      return true;
    },
    cancelStation(stationOcppId) {
      const station = timers.get(stationOcppId);
      if (station == null) return;
      for (const timer of station.values()) clearTimeout(timer);
      timers.delete(stationOcppId);
    },
    pending(stationOcppId) {
      return timers.get(stationOcppId)?.size ?? 0;
    },
  };
}

/**
 * The TriggerMessage that asks a station for a fresh reading of one EVSE, in the
 * station's own protocol: OCPP 1.6 MeterValues by connector; OCPP 2.x a
 * TransactionEvent of the EVSE, which carries the sampled power and current
 * (F06.FR.07; a triggered MeterValues carries the aligned measurands only, F06.FR.06).
 */
export function meterValuesTrigger(
  protocol: string,
  evseNumber: number,
): { action: string; payload: Record<string, unknown>; version: string } {
  return isOcpp2x(protocol)
    ? {
        action: 'TriggerMessage',
        payload: { requestedMessage: 'TransactionEvent', evse: { id: evseNumber } },
        version: protocol,
      }
    : {
        action: 'TriggerMessage',
        payload: { requestedMessage: 'MeterValues', connectorId: evseNumber },
        version: 'ocpp1.6',
      };
}

export interface FollowReadingDeps {
  sql: postgres.Sql;
  pubsub: PubSubClient;
  logger: Logger;
  ledger: FollowReadingLedger;
  retries: FollowReadingRetries;
  refusals: FollowReadingRefusals;
}

/** A station that disconnected or connected again: no second ask, and it may be asked again. */
export function forgetFollowReadingStation(deps: FollowReadingDeps, stationOcppId: string): void {
  deps.retries.cancelStation(stationOcppId);
  deps.refusals.clear(stationOcppId);
}

interface StationRef {
  stationUuid: string;
  stationOcppId: string;
}

type ManagedRow = {
  ocpp_protocol: string | null;
  applied_allocations: unknown;
  now_ms: number | string;
};

async function managedStation(sql: postgres.Sql, stationUuid: string): Promise<ManagedRow | null> {
  const [row] = await sql<ManagedRow[]>`
    SELECT cs.ocpp_protocol, slm.applied_allocations,
      (extract(epoch FROM now()) * 1000)::float8 AS now_ms
    FROM charging_stations cs
    JOIN site_load_management slm ON slm.site_id = cs.site_id
    WHERE cs.id = ${stationUuid} AND cs.circuit_id IS NOT NULL
      AND slm.is_enabled = true
  `;
  return row ?? null;
}

/** The EVSE's latest power and phase current, timed by receipt as the cycle reads them. */
async function latestReading(
  sql: postgres.Sql,
  stationUuid: string,
  evseNumber: number,
): Promise<EvseFollowReading> {
  const rows = await sql<
    Array<{
      measurand: string;
      phase: string | null;
      value: string;
      unit: string | null;
      at_ms: number | string;
    }>
  >`
    SELECT mv.measurand, mv.phase, mv.value::text AS value, mv.unit,
      (extract(epoch FROM mv.created_at) * 1000)::float8 AS at_ms
    FROM meter_values mv
    JOIN evses e ON e.id = mv.evse_id
    WHERE mv.station_id = ${stationUuid} AND e.evse_id = ${evseNumber}
      AND mv.measurand IN ('Power.Active.Import', 'Current.Import')
      AND mv.created_at >= now() - make_interval(secs => ${READING_WINDOW_SECONDS})
      AND mv.timestamp >= now() - make_interval(secs => ${READING_STATION_CLOCK_BOUND_SECONDS})
    ORDER BY mv.created_at DESC, mv.timestamp DESC
  `;
  const power = rows.find((r) => r.measurand === 'Power.Active.Import' && r.phase == null);
  const raw = power == null ? null : Number(power.value);
  const drawKw =
    raw == null || !Number.isFinite(raw)
      ? null
      : power?.unit == null || power.unit === 'W'
        ? raw / 1000
        : raw;
  const current = rows
    .filter((r) => r.measurand === 'Current.Import')
    .map((r) => ({
      evseDbId: 'evse',
      value: r.value,
      phase: r.phase,
      timestamp: new Date(Number(r.at_ms)),
    }));
  return {
    drawKw,
    drawAtMs: drawKw == null || power == null ? null : Number(power.at_ms),
    drawA: latestEvsePhaseCurrentA(current).get('evse') ?? null,
    drawAAtMs: latestEvsePhaseCurrentAtMs(current).get('evse') ?? null,
  };
}

interface SentRequest {
  /** True once the request was published, false when it could not be. */
  sent: Promise<boolean>;
  /** The station's answer; never rejects. */
  answer: Promise<FollowReadingOutcome>;
}

/**
 * Publishes a reading request and follows its result: a station that refuses it
 * or does not answer it is asked nothing more until it reconnects. Fail-open.
 */
function sendRequest(
  deps: FollowReadingDeps,
  station: StationRef,
  protocol: string | null,
  evseNumber: number,
): SentRequest {
  const { pubsub, logger, refusals } = deps;
  const commandId = crypto.randomUUID();
  let markSent: (sent: boolean) => void = () => {};
  const sent = new Promise<boolean>((resolve) => {
    markSent = resolve;
  });
  const answer = awaitPubSubReply<{ commandId: string }>(pubsub, {
    replyChannel: OCPP_COMMAND_RESULTS_CHANNEL,
    commandId,
    timeoutMs: FOLLOW_READING_REPLY_WAIT_MS,
    send: async () => {
      await publishOcppCommand(pubsub, {
        stationId: station.stationOcppId,
        ...meterValuesTrigger(protocol ?? 'ocpp1.6', evseNumber),
        commandId,
        noQueue: true,
      });
      markSent(true);
    },
  }).then(
    (result) => {
      markSent(false);
      const outcome = followReadingOutcome(result);
      if (outcome === 'refused' || outcome === 'unanswered') {
        refusals.mark(station.stationOcppId);
        logger.info(
          { stationId: station.stationOcppId, evseNumber, outcome },
          'Station refused or did not answer a reading request; it is asked again after it reconnects',
        );
      }
      return outcome;
    },
    (err: unknown) => {
      markSent(false);
      logger.warn(
        { err, stationId: station.stationOcppId, evseNumber },
        'Asking the station for a reading after its limit was accepted failed; it comes at its meter interval',
      );
      return 'failed' as const;
    },
  );
  return { sent, answer };
}

/**
 * The second ask: once more after the retry wait, only when no reading since the
 * acceptance proves the car follows the limit sent as `commandId`. Fail-open.
 */
async function askAgain(
  deps: FollowReadingDeps,
  station: StationRef,
  target: EvseLimitTarget,
  commandId: string,
  evseNumber: number,
  key: string,
  firstAnswer: () => FollowReadingOutcome | null,
): Promise<void> {
  const { sql, logger, ledger, refusals } = deps;
  // Only a station that answered the first request Accepted is asked again.
  if (firstAnswer() !== 'accepted' || refusals.has(station.stationOcppId)) return;
  try {
    const row = await managedStation(sql, station.stationUuid);
    if (row == null) return;
    const reading = await latestReading(sql, station.stationUuid, evseNumber);
    const due = evseLimitAwaitsReading(
      row.applied_allocations,
      station.stationUuid,
      target,
      commandId,
      { reading, nowMs: Number(row.now_ms) },
    );
    if (due == null || !ledger.claim(key, 2)) return;
    await sendRequest(deps, station, row.ocpp_protocol, due.evseNumber).sent;
  } catch (err: unknown) {
    logger.warn(
      { err, stationId: station.stationOcppId, evseNumber },
      'Asking the station again for a reading after its limit was accepted failed; it comes at its meter interval',
    );
  }
}

/**
 * Asks for a reading of an EVSE once the station accepted the load management
 * limit (EVSE default or TxProfile) sent as `commandId` and that send waits for
 * one: a session with no bound yet (D6) or a cut not yet followed (D9). Only that
 * reading proves the car follows the limit (R6, D5), and the station would
 * otherwise send it only at its meter interval. A second ask follows after
 * `FOLLOW_READING_RETRY_MS` when the station answered the first Accepted and no
 * reading proved it by then. Only for a station under load management that has
 * not refused a request since it connected, at most two asks per EVSE and send.
 * Fail-open.
 */
export async function requestFollowReading(
  deps: FollowReadingDeps,
  station: StationRef,
  target: EvseLimitTarget,
  commandId: string,
): Promise<boolean> {
  const { sql, logger, ledger, retries, refusals } = deps;
  if (refusals.has(station.stationOcppId)) return false;
  let evseNumber: number | null = 'evseNumber' in target ? target.evseNumber : null;
  try {
    const row = await managedStation(sql, station.stationUuid);
    if (row == null) return false;
    const due = evseLimitAwaitsReading(
      row.applied_allocations,
      station.stationUuid,
      target,
      commandId,
    );
    if (due == null) return false;
    evseNumber = due.evseNumber;
    const key = `${station.stationUuid}:${String(due.evseNumber)}:${commandId}`;
    if (!ledger.claim(key, 1)) return false;
    const first = sendRequest(deps, station, row.ocpp_protocol, due.evseNumber);
    let firstAnswer: FollowReadingOutcome | null = null;
    void first.answer.then((outcome) => {
      firstAnswer = outcome;
    });
    if (!(await first.sent)) return false;
    const scheduled = retries.schedule(station.stationOcppId, key, () =>
      askAgain(deps, station, target, commandId, due.evseNumber, key, () => firstAnswer),
    );
    if (!scheduled) {
      logger.debug(
        { stationId: station.stationOcppId, evseNumber: due.evseNumber },
        'Second reading request not scheduled: too many pending for the station',
      );
    }
    return true;
  } catch (err: unknown) {
    logger.warn(
      { err, stationId: station.stationOcppId, evseNumber },
      'Asking the station for a reading after its limit was accepted failed; it comes at its meter interval',
    );
    return false;
  }
}
