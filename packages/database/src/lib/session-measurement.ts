// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one writer of what a session measured: its start and end, its energy, the
// clock and register state behind them, and the mark for the operator. It reads the state under the
// session row lock, asks the judge (`@evtivity/lib/session-judge`) and stores
// the answer. The session row therefore holds judged values only, and every
// reader of it (running and final cost, limits, invoices, CDR, reports) bills
// the same. The raw values stay in transaction_events and meter_values.

import type postgres from 'postgres';
import {
  capacityWh,
  isPlugUnknown,
  CLOCK_TOLERANCE_MS,
  judgeRegister,
  judgeStart,
  judgeTime,
  wrongTime,
  plugLimitW,
  registerEnergyWh,
  sessionRun,
  takeBegin,
  unconfirmedFallWh,
  endsBelowEnergy,
} from '@evtivity/lib/session-judge';
import type {
  Arrival,
  ClockState,
  JudgedTime,
  RegisterReadingKind,
  RegisterState,
} from '@evtivity/lib/session-judge';

export type Implausible = 'time' | 'energy' | 'both' | 'rating';

/** What was not used, for the sentence the operator reads. */
export interface ImplausibleDetails {
  /** The register reading that did not count, in Wh. */
  readingWh?: number;
  /** The time the station named and the time that counts instead. */
  stationAt?: string;
  countedAt?: string;
  /** The start arrived long after its own time, nothing shows whether it waited, and the time was billed: when. */
  startArrivedAt?: string;
  /** The rating the connector exceeded, and the average it delivered, in kW. */
  ratedKw?: number;
  deliveredKw?: number;
  /** The readings sent with the end failed: their idle time and tariff changes are missing. */
  endReadingsFailed?: boolean;
  /** At one point the meter had counted more than the plug can deliver in the station's time until then, which a wrong clock explains: billed. */
  clockTooShort?: boolean;
  /** The same, more than a usual fast charger delivers, on a connector without a plug type and rating: billed. */
  plugUnknown?: boolean;
  /** The reading that did not count arrived live after a live start: no clock explains it. */
  refusedLive?: boolean;
  /** From the start to the stop the meter counted less than the readings between: not explained. */
  stopEnergyWh?: number;
}

/** An energy register value (Wh) at the time the station gave it. */
export interface RegisterSample {
  stationAt: Date;
  registerWh: number;
  /** The register at the start or at the end of the transaction, else a reading. */
  context?: 'begin' | 'end' | undefined;
}

/** A message of the station about a session: its time, how it came, and its registers. */
export interface SessionMessage {
  stationAt: Date;
  arrival: Arrival;
  samples: readonly RegisterSample[];
}

export interface MeasurementRow {
  id: string;
  status: string;
  clock: ClockState;
  register: RegisterState;
  /** The stored energy (energy_delivered_wh). */
  energyWh: number | null;
  idleStartedAt: Date | null;
  /** When the energy last rose, else the start. */
  lastRiseAt: Date;
  limitW: number;
  ratedW: number | null;
  plugUnknown: boolean;
  /** A price of its tariffs depends on time (per minute, idle, holding), or none is known. */
  timeCosts: boolean;
  stationAddedAt: Date;
  implausible: Implausible | null;
  details: ImplausibleDetails;
}

const date = (v: unknown): Date | null =>
  v == null ? null : v instanceof Date ? v : new Date(v as string);
const num = (v: unknown): number | null => (v == null ? null : Number(v));

async function readRow(
  sql: postgres.Sql,
  sessionId: string,
  lock: boolean,
): Promise<MeasurementRow | null> {
  const [row] = await sql`
    SELECT cs.id, cs.status, cs.started_at, cs.start_received_at, cs.start_floor_at,
           cs.start_live_at,
           cs.clock_offset_ms, cs.judged_at, cs.meter_start, cs.meter_register_offset_wh,
           cs.meter_last_register_wh, cs.meter_last_register_at, cs.meter_prev_wh,
           cs.meter_prev_offset_wh, cs.energy_delivered_wh, cs.energy_rose_at,
           cs.idle_started_at, cs.implausible, cs.implausible_details,
           (SELECT st.created_at FROM charging_stations st WHERE st.id = cs.station_id) AS added_at,
           -- Wide on purpose: any price that depends on time, whether or not it was charged, in
           -- the session or in a segment (its prices as loadSegments reads them). An unknown
           -- tariff counts.
           (NOT cs.free_vend AND (cs.tariff_id IS NULL
             OR GREATEST(cs.tariff_price_per_minute, cs.tariff_idle_fee_price_per_minute,
                  cs.tariff_reservation_fee_per_minute,
                  (SELECT r.fee_per_minute FROM reservations r WHERE r.id = cs.reservation_id)) > 0
             OR EXISTS (
               SELECT 1 FROM session_tariff_segments sts JOIN tariffs t ON t.id = sts.tariff_id
               WHERE sts.session_id = cs.id AND CASE WHEN sts.price_snapshot
                 THEN GREATEST(sts.price_per_minute, sts.idle_fee_price_per_minute,
                   sts.reservation_fee_per_minute)
                 ELSE GREATEST(t.price_per_minute, t.idle_fee_price_per_minute,
                   t.reservation_fee_per_minute) END > 0)
           )) IS TRUE AS time_costs,
           (SELECT json_agg(json_build_object('type', c.connector_type,
                                              'kw', c.max_power_kw::text))
            FROM connectors c
            WHERE c.evse_id = cs.evse_id AND c.retired_at IS NULL
              AND (cs.connector_id IS NULL OR c.id = cs.connector_id)) AS connectors
    FROM charging_sessions cs
    WHERE cs.id = ${sessionId}
    ${lock ? sql`FOR UPDATE OF cs` : sql``}
  `;
  const startedAt = date(row?.started_at);
  if (row == null || startedAt == null) return null;
  const connectors = (row.connectors as { type: string | null; kw: string | null }[] | null) ?? [];
  const ratedW = Math.max(0, ...connectors.map((c) => Number(c.kw ?? 0) || 0)) * 1000 || null;
  return {
    id: row.id as string,
    status: row.status as string,
    clock: {
      startedAt,
      startReceivedAt: date(row.start_received_at),
      floorAt: date(row.start_floor_at),
      offsetMs: num(row.clock_offset_ms) ?? 0,
      judgedAt: date(row.judged_at) ?? startedAt,
      liveStartAt: date(row.start_live_at),
    },
    register: {
      startWh: num(row.meter_start),
      offsetWh: num(row.meter_register_offset_wh) ?? 0,
      lastWh: num(row.meter_last_register_wh),
      lastAt: date(row.meter_last_register_at),
      prevWh: num(row.meter_prev_wh),
      prevOffsetWh: num(row.meter_prev_offset_wh) ?? 0,
    },
    energyWh: num(row.energy_delivered_wh),
    idleStartedAt: date(row.idle_started_at),
    lastRiseAt: date(row.energy_rose_at) ?? startedAt,
    limitW: plugLimitW(
      connectors.map((c) => c.type),
      ratedW,
    ),
    ratedW,
    plugUnknown: ratedW == null && isPlugUnknown(connectors.map((c) => c.type)),
    timeCosts: row.time_costs === true,
    stationAddedAt: date(row.added_at) ?? startedAt,
    implausible: (row.implausible as Implausible | null) ?? null,
    details: (row.implausible_details as ImplausibleDetails | null) ?? {},
  };
}

function mark(row: MeasurementRow, what: 'time' | 'energy', details: ImplausibleDetails): void {
  const other = what === 'time' ? 'energy' : 'time';
  row.implausible = row.implausible === other || row.implausible === 'both' ? 'both' : what;
  row.details = { ...row.details, ...details };
}

/** The energy that was marked as billed is not billed after all: another reason follows. */
function forgetBilled(row: MeasurementRow): void {
  delete row.details.clockTooShort;
  delete row.details.plugUnknown;
}

/** Judges the time of a message and moves the row's clock. A start that moves takes every earlier time along. */
function takeTime(
  row: MeasurementRow,
  stationAt: Date,
  arrival: Arrival,
  end: boolean,
): JudgedTime {
  const judged = judgeTime(row.clock, stationAt, arrival, end);
  const wrong = wrongTime(row.clock, stationAt, arrival.receivedAt);
  row.clock = judged.clock;
  if (judged.doubt) {
    mark(row, 'time', {
      stationAt: wrong.toISOString(),
      countedAt: judged.at.toISOString(),
    });
  }
  if (judged.movedMs !== 0) {
    const move = (at: Date | null): Date | null =>
      at == null ? null : new Date(at.getTime() + judged.movedMs);
    row.idleStartedAt = move(row.idleStartedAt);
    row.lastRiseAt = move(row.lastRiseAt) ?? row.lastRiseAt;
    row.register.lastAt = move(row.register.lastAt);
  }
  return judged;
}

/**
 * What energy only the 10 minutes for a wrong clock allow says nothing about a connector
 * without a rating: 60 kW in 10 minutes. A larger one is marked at once.
 */
const UNRATED_SLACK_WH = 10_000;
/** A usual fast charger, for a connector that tells neither its plug type nor its rating. */
const USUAL_FAST_CHARGER_W = 400_000;

/**
 * The most the connector can have delivered from the start until `at` (`mostWh`), by the
 * times the station gave (`namedWh`), and what needs no mark while the session runs
 * (`expectedWh`): that, or what its rating delivers in the longest time. `usualWh` is what
 * a usual fast charger delivers in it.
 */
function deliverable(
  row: MeasurementRow,
  at: Date,
  arrival: Arrival,
  liveAt: Date | null,
): { namedWh: number; mostWh: number; expectedWh: number; usualWh: number } {
  const { floorAt } = row.clock;
  // Only a start that was replaced can lie earlier, and not before the station was added.
  const waited =
    floorAt == null
      ? 0
      : arrival.receivedAt.getTime() - Math.max(floorAt.getTime(), row.stationAddedAt.getTime());
  const { namedMs, longestMs } = sessionRun(row.clock, at, liveAt);
  const namedWh = capacityWh(row.limitW, Math.max(namedMs, waited));
  return {
    namedWh,
    mostWh: capacityWh(row.limitW, Math.max(longestMs, waited)),
    expectedWh:
      row.ratedW == null
        ? namedWh + UNRATED_SLACK_WH
        : Math.max(namedWh, capacityWh(row.ratedW * 1.1, longestMs)),
    usualWh: capacityWh(USUAL_FAST_CHARGER_W * 1.1, Math.max(longestMs, waited)),
  };
}

/** The largest value `meter_start` holds (an integer column). */
const METER_START_MAX = 2_147_483_647;
/** More than any meter counts, and still exact as a number. */
const REGISTER_MAX_WH = 1e12;

/**
 * Whether a register can be judged and stored at all. One that cannot (no number,
 * more than any meter counts, or a first one the column of the start does not hold) is marked and dropped:
 * it never stops a reading or an end from being stored.
 */
function usable(row: MeasurementRow, registerWh: number): boolean {
  const max = row.register.startWh == null ? METER_START_MAX : REGISTER_MAX_WH;
  const ok = Math.abs(registerWh) <= max;
  if (!ok) mark(row, 'energy', Number.isFinite(registerWh) ? { readingWh: registerWh } : {});
  return ok;
}

/** The begin first, then by time, the register at the end last. */
const ORDER = { begin: 0, reading: 1, end: 2 } as const;
const inOrder = (a: RegisterSample, b: RegisterSample): number =>
  ORDER[a.context ?? 'reading'] - ORDER[b.context ?? 'reading'] ||
  a.stationAt.getTime() - b.stationAt.getTime();

/**
 * The arrival of a start that no message settled, when the session goes on after it (`at`) and
 * the start names a time long before it. Until then its clock may only be behind evenly.
 */
function undecidedStart({ clock }: MeasurementRow, at: Date): Date | null {
  const { startReceivedAt, startedAt, offsetMs } = clock;
  if (startReceivedAt == null || offsetMs !== 0 || at <= startReceivedAt) return null;
  const lateMs = startReceivedAt.getTime() - startedAt.getTime();
  return lateMs > CLOCK_TOLERANCE_MS ? startReceivedAt : null;
}

/** More energy than the connector can deliver since `arrivedAt`: some of it came before. */
function cameBefore(row: MeasurementRow, arrivedAt: Date, at: Date): boolean {
  const powerW = row.ratedW == null ? row.limitW : row.ratedW * 1.1;
  const sinceWh = capacityWh(powerW, at.getTime() - arrivedAt.getTime());
  return (registerEnergyWh(row.register) ?? 0) > sinceWh;
}

/**
 * At the end: marks a session that costs time when nothing shows that its start, which arrived
 * late (`arrivedAt`), waited.
 */
function decideLateStart(row: MeasurementRow, arrivedAt: Date | null, at: Date): void {
  if (arrivedAt == null || !row.timeCosts || cameBefore(row, arrivedAt, at)) return;
  mark(row, 'time', { startArrivedAt: arrivedAt.toISOString() });
}

/**
 * Decides about the start of a session that is given up at `at` without being measured: an
 * operator may bill it later, and is told before.
 */
export async function decideStartAtGiveUp(
  sql: postgres.Sql,
  sessionId: string,
  at: Date,
): Promise<void> {
  await sql.begin(async (tx) => {
    const txSql = tx as unknown as postgres.Sql;
    const row = await readRow(txSql, sessionId, true);
    const arrivedAt = row == null ? null : undecidedStart(row, at);
    if (row == null || arrivedAt == null) return;
    decideLateStart(row, arrivedAt, at);
    if (row.implausible != null) await writeRow(txSql, row, row.energyWh, 0, at);
  });
}

/**
 * Takes a message on `row`: its time, then its registers at their distance to it.
 * `end`: the message is the end of the session, `last` with the register it stopped at.
 * Exported for the simulation test only.
 */
export function takeMessage(
  row: MeasurementRow,
  message: SessionMessage,
  options: { end?: 'reading' | 'last' | undefined; byCsms?: boolean } = {},
): { at: Date; movedMs: number; kind: RegisterReadingKind | null; liveAt: Date | null } {
  const { stationAt, arrival } = message;
  const waited = row.clock.floorAt != null;
  // The CSMS ends a session at a time of its own clock: nothing to judge.
  const { at, movedMs, doubt, liveAt, lateStartAt } =
    options.byCsms === true
      ? { at: stationAt, movedMs: 0, doubt: false, liveAt: null, lateStartAt: null }
      : takeTime(row, stationAt, arrival, options.end != null);
  let kind: RegisterReadingKind | null = null;
  const samples = [...message.samples].sort(inOrder);
  for (const [i, sample] of samples.entries()) {
    if (!usable(row, sample.registerWh)) continue;
    const ago = Math.max(0, stationAt.getTime() - sample.stationAt.getTime());
    const sampleAt = new Date(at.getTime() - ago);
    if (sample.context === 'begin') {
      const { mostWh } = deliverable(row, at, arrival, liveAt);
      row.register = takeBegin(row.register, sample.registerWh, mostWh);
      continue;
    }
    const last = options.end === 'last' && i === samples.length - 1;
    const stop =
      last && (sample.context === 'end' || sample.registerWh >= (row.register.lastWh ?? 0));
    // A sample from before the start says nothing about the session.
    if (!stop && sampleAt.getTime() < row.clock.startedAt.getTime() - CLOCK_TOLERANCE_MS) {
      kind = 'stale';
      continue;
    }
    // When a reading without a right time was taken is not known, only that it arrived.
    const { mostWh, expectedWh, usualWh } =
      stop || doubt
        ? deliverable(row, stop ? at : arrival.receivedAt, arrival, liveAt)
        : deliverable(row, sampleAt, arrival, liveAt && new Date(liveAt.getTime() - ago));
    const reading = { registerWh: sample.registerWh, at: stop ? at : sampleAt };
    const final = row.details.refusedLive === true;
    const judged = judgeRegister(row.register, reading, mostWh, stop, final);
    if (judged.wrongWh != null) {
      if (judged.kind === 'corrected') forgetBilled(row);
      mark(row, 'energy', { readingWh: judged.wrongWh });
      const live = liveAt != null && row.clock.liveStartAt != null;
      const refused = judged.kind === 'jump' && judged.wrongWh === sample.registerWh;
      if (refused && live) row.details.refusedLive = true;
      else if (judged.kind === 'corrected') delete row.details.refusedLive;
    }
    if (judged.forgiven === true) {
      delete row.details.readingWh;
      mark(row, 'energy', { clockTooShort: true });
    }
    row.register = judged.register;
    kind = judged.kind;
    // Now, not at the end: a longer session would explain it.
    const counted = kind === 'advance' || kind === 'corrected';
    const countedWh = counted ? (registerEnergyWh(row.register) ?? 0) : 0;
    if (countedWh > expectedWh) mark(row, 'energy', { clockTooShort: true });
    else if (row.plugUnknown && countedWh > usualWh) mark(row, 'energy', { plugUnknown: true });
  }
  if (options.end === 'last') {
    const readingWh = unconfirmedFallWh(row.register);
    if (readingWh != null) mark(row, 'energy', { readingWh });
  }
  const measuredWh = registerEnergyWh(row.register);
  if (options.end === 'last') decideLateStart(row, lateStartAt ?? undecidedStart(row, at), at);
  // Open until the end, which knows what the time costs, unless the energy shows that it waited.
  else if (lateStartAt != null && !cameBefore(row, lateStartAt, at)) {
    row.clock = { ...row.clock, startReceivedAt: lateStartAt };
  }
  if (options.end === 'last' && endsBelowEnergy(row.register)) {
    const { startWh, lastWh } = row.register;
    mark(row, 'energy', { stopEnergyWh: (lastWh ?? 0) - (startWh ?? 0) });
  }
  if (measuredWh != null) {
    const until = options.end != null ? at : row.clock.judgedAt;
    const { namedWh, mostWh } = deliverable(row, until, arrival, liveAt);
    const byCsms = options.byCsms === true;
    // The end by the CSMS says nothing about the clock: it adds no energy. What was
    // possible once stays so, unless it was only because the start may have waited and
    // this message shows that it did not.
    const possible = waited && row.clock.floorAt == null ? 0 : (row.energyWh ?? 0);
    const most = Math.max(byCsms ? namedWh : mostWh, possible);
    // An end by the CSMS has no arrival to compare a live start with.
    const known = !byCsms || row.clock.liveStartAt == null;
    if (options.end === 'last' && measuredWh > most) {
      // Not all of it is billed: that is what the operator has to read.
      forgetBilled(row);
      mark(row, 'energy', {});
    } else if (options.end === 'last' && measuredWh > namedWh && known) {
      mark(row, 'energy', { clockTooShort: true });
    }
    // The register goes on above the limit: energy that was only early is not lost.
    row.energyWh = Math.min(measuredWh, Math.round(most));
  }
  return { at, movedMs, kind, liveAt };
}

async function writeRow(
  sql: postgres.Sql,
  row: MeasurementRow,
  previousEnergyWh: number | null,
  movedMs: number,
  at: Date,
): Promise<void> {
  const { clock, register } = row;
  const details = row.implausible == null ? null : sql.json(row.details);
  const sameMark = sql`
    (implausible IS NOT DISTINCT FROM ${row.implausible}::varchar
      AND implausible_details IS NOT DISTINCT FROM ${details}::jsonb)
  `;
  const roseWh = (row.energyWh ?? 0) - (previousEnergyWh ?? 0);
  const roseAt = roseWh >= 1 ? at.toISOString() : null;
  await sql`
    UPDATE charging_sessions
    SET started_at = CASE WHEN ${movedMs} <> 0 THEN ${clock.startedAt.toISOString()}::timestamptz
                     ELSE started_at END,
        start_received_at = ${clock.startReceivedAt?.toISOString() ?? null},
        start_floor_at = ${clock.floorAt?.toISOString() ?? null},
        clock_offset_ms = ${clock.offsetMs},
        judged_at = ${clock.judgedAt.toISOString()},
        meter_start = ${register.startWh},
        meter_register_offset_wh = ${register.offsetWh},
        meter_last_register_wh = ${register.lastWh},
        meter_last_register_at = ${register.lastAt?.toISOString() ?? null},
        meter_prev_wh = ${register.prevWh},
        meter_prev_offset_wh = ${register.prevOffsetWh},
        energy_delivered_wh = ${row.energyWh},
        energy_rose_at = CASE WHEN ${roseAt}::timestamptz IS NULL THEN energy_rose_at
                         ELSE GREATEST(energy_rose_at, ${roseAt}::timestamptz) END,
        idle_started_at = CASE WHEN ${movedMs} <> 0
          THEN ${row.idleStartedAt?.toISOString() ?? null}::timestamptz ELSE idle_started_at END,
        -- A check covers what was wrong when it was made: another value takes it back.
        implausible_checked_at = CASE WHEN ${sameMark} THEN implausible_checked_at END,
        implausible_checked_by = CASE WHEN ${sameMark} THEN implausible_checked_by END,
        implausible = ${row.implausible},
        implausible_details = ${details},
        updated_at = now()
    WHERE id = ${row.id}
  `;
  // The tariff segments follow a start that moved and energy that was taken back.
  if (movedMs !== 0 || roseWh <= -1) {
    await sql`
      UPDATE session_tariff_segments
      SET started_at = started_at + make_interval(secs => ${movedMs / 1000}),
          ended_at = ended_at + make_interval(secs => ${movedMs / 1000}),
          energy_wh_start = LEAST(energy_wh_start, ${row.energyWh ?? 0}),
          energy_wh_end = LEAST(energy_wh_end, ${row.energyWh ?? 0})
      WHERE session_id = ${row.id}
    `;
  }
}

/**
 * The clock of a session the CSMS started (a remote start), at the station's start
 * event: right when its time lies between the request and the arrival. The start
 * itself is a time of the CSMS and never moves.
 */
export async function setRemoteStartClock(
  sql: postgres.Sql,
  sessionId: string,
  stationAt: Date,
  arrival: Arrival,
): Promise<void> {
  const row = await readRow(sql, sessionId, false);
  if (row == null) return;
  const { offsetMs, liveStartAt } = judgeStart(stationAt, {
    ...arrival,
    floorAt: row.clock.startedAt,
  });
  await sql`
    UPDATE charging_sessions
    SET clock_offset_ms = ${offsetMs}, start_live_at = ${liveStartAt?.toISOString() ?? null}
    WHERE id = ${sessionId}
  `;
}

export interface MeasuredReading {
  /** When the reading or event happened. */
  at: Date;
  kind: RegisterReadingKind | null;
  energyWh: number | null;
  /** The energy before the reading (null when it was unset). */
  previousEnergyWh: number | null;
  /** When the energy last rose before the reading, else the session start. */
  lastRiseAt: Date;
}

/**
 * An event or meter reading of an active session: judges its time and its energy
 * registers and stores both. `readingAt` is the station time of one reading of a
 * message that holds several, `end` a reading of the end of the session. Null when
 * the session is not active.
 */
export async function measureSession(
  sql: postgres.Sql,
  params: SessionMessage & {
    sessionId: string;
    readingAt?: Date | undefined;
    end?: 'reading' | 'last' | undefined;
  },
): Promise<MeasuredReading | null> {
  return sql.begin(async (tx) => {
    const txSql = tx as unknown as postgres.Sql;
    const row = await readRow(txSql, params.sessionId, true);
    if (row == null || row.status !== 'active') return null;
    const { clock, lastRiseAt, energyWh: previousEnergyWh, implausible } = row;
    const { startWh } = row.register;
    const { at: messageAt, kind, movedMs } = takeMessage(row, params, { end: params.end });
    const ago = params.stationAt.getTime() - (params.readingAt ?? params.stationAt).getTime();
    const at = new Date(messageAt.getTime() - Math.max(0, ago));
    // The newest judged time is stored with every message: a session that never
    // ends is billed until it (session-rebill.ts).
    const changed =
      (kind != null && kind !== 'stale') ||
      row.register.startWh !== startWh ||
      row.clock.judgedAt.getTime() !== clock.judgedAt.getTime() ||
      row.clock.startReceivedAt?.getTime() !== clock.startReceivedAt?.getTime() ||
      row.clock.floorAt?.getTime() !== clock.floorAt?.getTime() ||
      movedMs !== 0 ||
      row.implausible !== implausible;
    if (changed) await writeRow(txSql, row, previousEnergyWh, movedMs, at);
    return { at, kind, energyWh: row.energyWh, previousEnergyWh, lastRiseAt };
  });
}

/** The time an event of the session happened, judged but not stored (a status report). */
export async function judgeSessionTime(
  sql: postgres.Sql,
  sessionId: string,
  stationAt: Date,
  arrival: Arrival,
): Promise<Date> {
  const row = await readRow(sql, sessionId, false);
  return row == null ? stationAt : judgeTime(row.clock, stationAt, arrival, true).at;
}

/**
 * The end of a session: judges the end time and the stop registers and stores
 * the energy, the clock and the mark. The caller writes the status with the
 * returned end time. A session above the rating of its connector is billed as
 * reported and marked once per rating. Runs in any status: a session the CSMS
 * faulted keeps its status, and its measured energy is still recorded. `byCsms`:
 * `stationAt` is a time of the CSMS clock. `readingsFailed`: the readings of the end
 * were not projected, which marks the session. Null when the session does not exist.
 */
export async function measureSessionEnd(
  sql: postgres.Sql,
  params: SessionMessage & { sessionId: string; byCsms?: boolean; readingsFailed?: boolean },
): Promise<{ at: Date; energyWh: number } | null> {
  return sql.begin(async (tx) => {
    const txSql = tx as unknown as postgres.Sql;
    const row = await readRow(txSql, params.sessionId, true);
    if (row == null) return null;
    const previousEnergyWh = row.energyWh;
    if (params.readingsFailed === true) mark(row, 'energy', { endReadingsFailed: true });
    const { at, movedMs, liveAt } = takeMessage(row, params, {
      end: 'last',
      byCsms: params.byCsms === true,
    });
    const energyWh = row.energyWh ?? 0;
    const { namedMs, longestMs } = sessionRun(row.clock, at, liveAt);
    if (
      row.implausible == null &&
      row.ratedW != null &&
      energyWh > capacityWh(row.ratedW * 1.1, longestMs)
    ) {
      await markRating(txSql, row, energyWh, namedMs);
    }
    await writeRow(txSql, row, previousEnergyWh, movedMs, at);
    return { at, energyWh };
  });
}

/** Marks the first session above a rating of the connector, and each one of twice the rating. */
async function markRating(
  sql: postgres.Sql,
  row: MeasurementRow,
  energyWh: number,
  ms: number,
): Promise<void> {
  if (row.ratedW == null || ms <= 0) return;
  const ratedKw = row.ratedW / 1000;
  const first = await sql`
    UPDATE connectors c SET rating_exceeded_kw = ${ratedKw}
    FROM charging_sessions cs
    WHERE cs.id = ${row.id} AND c.evse_id = cs.evse_id
      AND (cs.connector_id IS NULL OR c.id = cs.connector_id)
      AND c.max_power_kw = ${ratedKw}
      AND c.rating_exceeded_kw IS DISTINCT FROM ${ratedKw}
    RETURNING c.id
  `;
  const deliveredKw = energyWh / (ms / 3_600_000) / 1000;
  // Twice the rating is no setting that is a little low: every such session is marked.
  if (first.length === 0 && deliveredKw < 2 * ratedKw) return;
  row.implausible = 'rating';
  row.details = { ratedKw, deliveredKw: Math.round(deliveredKw * 10) / 10 };
}

/**
 * What the measured session is at an event the station waits for an answer to,
 * before its projection: the same function on the same state, stored by the
 * projection. The time is on the stored start: a start that moves takes every time
 * of the session along, so the cost is the same.
 */
export async function previewSession(
  sql: postgres.Sql,
  params: SessionMessage & { sessionId: string },
): Promise<{ at: Date; energyWh: number } | null> {
  const row = await readRow(sql, params.sessionId, false);
  if (row == null) return null;
  const { at, movedMs } = takeMessage(row, params);
  return { at: new Date(at.getTime() - movedMs), energyWh: row.energyWh ?? 0 };
}

/**
 * The session's energy over time: the stored register readings (until `until`)
 * through the same judge, each with the energy delivered by then.
 */
async function judgedEnergy(
  sql: postgres.Sql,
  row: MeasurementRow,
  until: Date | null,
): Promise<{ at: Date; energyWh: number }[]> {
  if (row.register.startWh == null) return [];
  const { offsetMs, startedAt } = row.clock;
  const readings = await sql`
    SELECT mv.timestamp, (CASE WHEN mv.unit = 'kWh' THEN mv.value * 1000 ELSE mv.value END)::text AS wh
    FROM meter_values mv
    WHERE mv.session_id = ${row.id}
      AND (mv.measurand IS NULL OR mv.measurand = 'Energy.Active.Import.Register')
      AND (mv.location IS NULL OR mv.location = 'Outlet')
      AND mv.phase IS NULL
      AND mv.context IS DISTINCT FROM 'Transaction.Begin'
      ${until == null ? sql`` : sql`AND mv.timestamp <= ${new Date(until.getTime() - offsetMs).toISOString()}`}
    ORDER BY mv.timestamp, mv.id
  `;
  let register: RegisterState = {
    startWh: row.register.startWh,
    offsetWh: 0,
    lastWh: null,
    lastAt: null,
    prevWh: null,
    prevOffsetWh: 0,
  };
  return readings.map((reading) => {
    const at = new Date((date(reading.timestamp) ?? startedAt).getTime() + offsetMs);
    const most = capacityWh(row.limitW, sessionRun(row.clock, at, null).longestMs);
    ({ register } = judgeRegister(register, { registerWh: Number(reading.wh), at }, most));
    return { at, energyWh: registerEnergyWh(register) ?? 0 };
  });
}

/**
 * The session energy at a past moment, for a tariff that changed there: at
 * most the energy now.
 */
export async function sessionEnergyWhAt(
  sql: postgres.Sql,
  sessionId: string,
  at: Date,
): Promise<number> {
  const row = await readRow(sql, sessionId, false);
  if (row == null) return 0;
  const energy = await judgedEnergy(sql, row, at);
  return Math.min(energy.at(-1)?.energyWh ?? 0, row.energyWh ?? 0);
}

/** The energy of a session at each of its register readings, in time order. */
export async function sessionEnergyReadings(
  sql: postgres.Sql,
  sessionId: string,
): Promise<{ at: Date; energyWh: number }[]> {
  const row = await readRow(sql, sessionId, false);
  return row == null ? [] : judgedEnergy(sql, row, null);
}
