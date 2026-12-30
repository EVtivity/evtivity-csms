// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What a station's times and energy registers are worth for a session. A session is billed as the
// station says unless the data prove a value wrong. Pure: the one writer
// (`@evtivity/database` session-measurement.ts) reads the state, calls these
// functions and stores the result. No other code compares station times or registers.

export const CLOCK_TOLERANCE_MS = 10 * 60_000;
/** A clock is wrong, not late, once its distance to the arrivals stayed the same this long. */
export const EVEN_CLOCK_MS = 10 * 60_000;
/** How long a station may repeat a refused message when it reported no longer values. */
export const DEFAULT_RETRY_WINDOW_MS = 60 * 60_000;
/** A start this long before the station was added is still believed. */
export const UNKNOWN_QUEUE_WINDOW_MS = 30 * 24 * 60 * 60_000;

const near = (a: number, b: number): boolean => Math.abs(a - b) <= CLOCK_TOLERANCE_MS;

/** When a message of the station arrived, and how old its content may be. */
export interface Arrival {
  receivedAt: Date;
  /** The message may come from the station's queue: it says when it happened, its arrival does not. */
  queued: boolean;
  /** The earliest a start that arrives now can have happened. */
  floorAt: Date;
  /** The message that showed the empty queue: it may have waited itself, up to CLOCK_TOLERANCE_MS. */
  first?: boolean;
  /** The station or its Local Controller says that the message waited. */
  waited?: boolean;
}

/** The clock of a session. */
export interface ClockState {
  startedAt: Date;
  /** What must be added to the station's times: 0 unless the start was replaced. */
  offsetMs: number;
  /** When the start arrived; null once a live message settled the start, which then never moves. */
  startReceivedAt: Date | null;
  /** The earliest a replaced start can lie; null for a start that is known. */
  floorAt: Date | null;
  /** The latest judged time. */
  judgedAt: Date;
  /** When the start arrived, if it arrived as it happened; null for one that may have waited. */
  liveStartAt: Date | null;
}

export interface JudgedTime {
  at: Date;
  clock: ClockState;
  /** The station's time was proven wrong and not used. */
  doubt: boolean;
  /** How far the start moved: every time judged before moves with it. */
  movedMs: number;
  /** When the message arrived, if it arrived as it happened; null for one that may have waited. */
  liveAt: Date | null;
  /**
   * Set by the message that settles a start whose own time was believed although it arrived
   * long after: when it arrived. It waited, or its clock was behind and is right now.
   */
  lateStartAt: Date | null;
}

/** The start of a session: believed when it can be true, else replaced by its arrival. */
export function judgeStart(stationAt: Date, arrival: Arrival): ClockState {
  const { receivedAt, floorAt } = arrival;
  const station = stationAt.getTime();
  const believed =
    station >= floorAt.getTime() - CLOCK_TOLERANCE_MS &&
    station <= receivedAt.getTime() + CLOCK_TOLERANCE_MS;
  const startedAt = believed ? stationAt : receivedAt;
  return {
    startedAt,
    offsetMs: startedAt.getTime() - station,
    // One that says it waited is settled: its own time explains the late arrival.
    startReceivedAt: believed && arrival.waited === true ? null : receivedAt,
    floorAt: believed ? null : floorAt,
    judgedAt: startedAt,
    liveStartAt: arrival.queued || arrival.first === true ? null : receivedAt,
  };
}

/**
 * The time of a later message of the session. One wrong time never changes the offset.
 * `last`: no later message orders by it (the end, a status), so a time in the future
 * counts as the arrival. A reading from the queue stays at the last good time.
 */
export function judgeTime(
  clock: ClockState,
  stationAt: Date,
  arrival: Arrival,
  last = false,
): JudgedTime {
  const station = stationAt.getTime();
  const received = arrival.receivedAt.getTime();
  let { offsetMs, startReceivedAt, floorAt } = clock;
  let started = clock.startedAt.getTime();
  let movedMs = 0;
  let lateStartAt: Date | null = null;
  const move = (ms: number): void => {
    movedMs = ms;
    started += ms;
    offsetMs += ms;
  };
  const result = (ms: number, doubt: boolean, isLive = false): JudgedTime => ({
    at: new Date(ms),
    clock: {
      ...clock,
      startedAt: new Date(started),
      offsetMs,
      startReceivedAt,
      floorAt,
      judgedAt: new Date(Math.max(clock.judgedAt.getTime() + movedMs, ms)),
    },
    doubt,
    movedMs,
    liveAt: isLive ? arrival.receivedAt : null,
    lateStartAt,
  });

  if (!arrival.queued) {
    if (startReceivedAt != null) {
      // The clock is as wrong now as it was at a start that was believed: the
      // start came when it arrived.
      const lagAtStart = startReceivedAt.getTime() - (started - offsetMs);
      if (offsetMs === 0 && !near(station, received) && near(received - station, lagAtStart)) {
        move(lagAtStart);
      } else if (offsetMs === 0 && near(station, received) && lagAtStart > CLOCK_TOLERANCE_MS) {
        lateStartAt = startReceivedAt;
      }
      startReceivedAt = null;
    }
    const at = station + offsetMs;
    if (near(at, received)) {
      // The clock runs as at the start: how long the session has run is known.
      floorAt = null;
      return result(Math.max(at, started), false, true);
    }
    // Sent late on a working connection: after the last good time it can be true.
    const late = at < received && at >= clock.judgedAt.getTime() - CLOCK_TOLERANCE_MS;
    // Not later than the start: it names no time at all, so only its arrival tells one.
    return result(late ? Math.max(at, started) : received, !late, !late || at <= started);
  }

  // From before the start arrived, and the station's time went on faster than the messages
  // arrived: a queue is sent, so the start waited. A clock that is only wrong keeps the pace.
  if (
    offsetMs === 0 &&
    startReceivedAt != null &&
    station < startReceivedAt.getTime() - CLOCK_TOLERANCE_MS &&
    station - started - (received - startReceivedAt.getTime()) > CLOCK_TOLERANCE_MS
  ) {
    startReceivedAt = null;
  }
  const replaced = offsetMs !== 0 && startReceivedAt != null && clock.floorAt != null;
  const floor = clock.floorAt?.getTime() ?? started;
  if (replaced && station >= floor && station <= received + CLOCK_TOLERANCE_MS) {
    // The station's own time can be true again: its clock was set after the start.
    if (!near(station + offsetMs, received)) {
      movedMs = Math.min(0, station - started);
      started += movedMs;
      offsetMs = 0;
      return result(station, true);
    }
  }
  const late = station + offsetMs - received;
  if (replaced && late > CLOCK_TOLERANCE_MS && started - late >= floor) {
    // Still the same wrong clock: the start was sent late and lies earlier.
    move(-late);
  }
  const at = station + offsetMs;
  if (at >= started - CLOCK_TOLERANCE_MS && at <= received + CLOCK_TOLERANCE_MS) {
    return result(Math.max(at, started), false);
  }
  return result(last && at > received ? received : clock.judgedAt.getTime(), true);
}

/**
 * What the station said wrongly when `stationAt` was refused: a time that can be true is refused
 * only because the start named another clock, so the start is the wrong one.
 */
export function wrongTime(clock: ClockState, stationAt: Date, receivedAt: Date): Date {
  const station = stationAt.getTime();
  const canBeTrue =
    station >= clock.startedAt.getTime() - CLOCK_TOLERANCE_MS &&
    station <= receivedAt.getTime() + CLOCK_TOLERANCE_MS;
  return clock.offsetMs !== 0 && canBeTrue
    ? new Date(clock.startedAt.getTime() - clock.offsetMs)
    : stationAt;
}

/**
 * How long the session can have run at `at`. The judge accepts a clock that is wrong by
 * CLOCK_TOLERANCE_MS, so its times alone prove no shorter one. When the start and this
 * message (`liveAt`) both arrived as they happened, their arrivals tell it. Else either
 * may have waited, and `longestMs` is that much longer; `namedMs` is what the station said.
 */
export function sessionRun(
  clock: ClockState,
  at: Date,
  liveAt: Date | null,
): { namedMs: number; longestMs: number } {
  const namedMs = at.getTime() - clock.startedAt.getTime();
  if (liveAt == null || clock.liveStartAt == null) {
    return { namedMs, longestMs: namedMs + CLOCK_TOLERANCE_MS };
  }
  const ms = Math.max(namedMs, liveAt.getTime() - clock.liveStartAt.getTime());
  return { namedMs: ms, longestMs: ms };
}

/** The energy register of a session. The energy is `lastWh + offsetWh - startWh`. */
export interface RegisterState {
  /** The register at the start, null until it is known (2.x). */
  startWh: number | null;
  /** The sum of the steps that were no energy (another meter). */
  offsetWh: number;
  lastWh: number | null;
  lastAt: Date | null;
  /** The register before the last one and its offset, to take the last one back. */
  prevWh: number | null;
  prevOffsetWh: number;
}

/** What a sample did: `corrected` took a step up back, `jump` was a step that is no energy. */
export type RegisterReadingKind = 'first' | 'stale' | 'advance' | 'jump' | 'corrected';

export interface JudgedRegister {
  kind: RegisterReadingKind;
  register: RegisterState;
  /** The value that was proven wrong and not used, else null. */
  wrongWh: number | null;
  /** The stop counts a step that was refused before. */
  forgiven?: boolean;
}

/** Registers may count in whole kWh: a difference up to this proves nothing. */
const RESOLUTION_WH = 1000;

/** Plugs and sockets that only carry AC (CSMS and OCPP ConnectorEnumType names). */
const AC_ONLY_PLUG = /^(c?type[12]|s(309|bs|cee|type).*|other[13]ph.*)$/i;
/** Plugs with a known DC limit. Heavy vehicle couplers are not here. */
const DC_PLUG = /^(c?ccs[12].*|chademo|cg105.*|c?gbt.*|c?tesla|c?nacs.*)$/i;

/**
 * The most the plugs of an EVSE can carry at all, in W, or a higher rating with a
 * margin of 10 %. AC: the Type 2 coupler at 600 V and 160 A (SAE J3068, 166 kW). DC:
 * GB/T 20234.3 up to 1500 V, sold up to 1000 A. Any other or unknown plug: the
 * Megawatt Charging System, 1250 V and 3000 A (SAE J3271).
 */
export function plugLimitW(types: readonly (string | null)[], ratedW: number | null): number {
  const all = (...plugs: RegExp[]): boolean =>
    types.length > 0 && types.every((t) => t != null && plugs.some((plug) => plug.test(t)));
  const carriesW = all(AC_ONLY_PLUG) ? 170_000 : all(AC_ONLY_PLUG, DC_PLUG) ? 1_500_000 : 3_750_000;
  return Math.max(carriesW, (ratedW ?? 0) * 1.1);
}

/** No or an unknown plug type on one of the connectors: nothing tells what they carry. */
export function isPlugUnknown(types: readonly (string | null)[]): boolean {
  return types.length === 0 || types.some((t) => t == null || /^(unknown|undetermined)?$/i.test(t));
}

/** Energy at `powerW` over `ms`, with the resolution of a register. */
export function capacityWh(powerW: number, ms: number): number {
  return (powerW * Math.max(0, ms)) / 3_600_000 + RESOLUTION_WH;
}

/** The energy of a register state, null while the start is not known. */
export function registerEnergyWh(state: RegisterState): number | null {
  if (state.startWh == null) return null;
  return Math.max(0, (state.lastWh ?? state.startWh) + state.offsetWh - state.startWh);
}

/** The last register when it fell and no reading followed: not used, and nothing says why. */
export function unconfirmedFallWh({ lastWh, prevWh }: RegisterState): number | null {
  return lastWh != null && prevWh != null && prevWh - lastWh > RESOLUTION_WH ? lastWh : null;
}

/** Counts more than from the start to the last register, which is not below the start: not explained. */
export function endsBelowEnergy({ startWh, lastWh, offsetWh }: RegisterState): boolean {
  return startWh != null && lastWh != null && lastWh >= startWh && offsetWh > RESOLUTION_WH;
}

/** The register at the start (context Transaction.Begin), whenever it arrives. */
export function takeBegin(state: RegisterState, beginWh: number, mostWh: number): RegisterState {
  const startWh = Math.round(beginWh);
  if (state.startWh == null) return { ...state, startWh };
  // The start was the first reading so far: the energy before it counts too.
  const before = state.startWh - startWh;
  return before > RESOLUTION_WH && before <= mostWh ? { ...state, startWh } : state;
}

/**
 * One register sample (Wh) at its judged time. `mostWh` is the most the connector
 * can have delivered since the start. `stop` is the register at the end of the
 * session, the last one whatever its time. `final`: a step that was refused is proven
 * wrong, not only too early by a clock that can be wrong: the stop does not forgive it.
 */
export function judgeRegister(
  state: RegisterState,
  sample: { registerWh: number; at: Date },
  mostWh: number,
  stop = false,
  final = false,
): JudgedRegister {
  const { registerWh: wh, at } = sample;
  if (state.startWh == null) {
    const register = { ...state, startWh: Math.round(wh), lastWh: wh, lastAt: at };
    return { kind: 'first', register, wrongWh: null };
  }
  const { lastAt, prevWh } = state;
  const lastWh = state.lastWh ?? state.startWh;
  const late = lastAt == null ? 1 : at.getTime() - lastAt.getTime();
  if ((late < 0 && !stop) || (late === 0 && wh === lastWh)) {
    return { kind: 'stale', register: state, wrongWh: null };
  }
  // The same value again says nothing new: the next other one still decides about it.
  if (wh === state.lastWh) {
    return { kind: 'advance', register: { ...state, lastAt: at }, wrongWh: null };
  }

  // The register goes on from the one before the last: the last one was wrong.
  const wrong = prevWh != null && wh >= prevWh && (lastWh < prevWh || wh < lastWh - RESOLUTION_WH);
  const baseWh = wrong ? prevWh : lastWh;
  const baseOffsetWh = wrong ? state.prevOffsetWh : state.offsetWh;
  const step = wh - baseWh;
  const jump = step < 0 || step > mostWh;
  const register: RegisterState = {
    startWh: state.startWh,
    offsetWh: jump ? baseOffsetWh - step : baseOffsetWh,
    lastWh: wh,
    lastAt: at,
    prevWh: baseWh,
    prevOffsetWh: baseOffsetWh,
  };
  // Readings of another counter beside the one of the start and stop, or a refused step
  // that was only too early. A final refusal stays when the stop goes on from the readings:
  // it is their counter. Stops are whole numbers, so a small fall goes on too.
  const direct = wh - state.startWh;
  const before = registerEnergyWh(state) ?? 0;
  const goesOn = step >= -RESOLUTION_WH && step <= mostWh;
  const another = register.offsetWh > 0 || (register.offsetWh < 0 && !(final && goesOn));
  if (stop && another && direct >= before && direct <= mostWh) {
    const forgiven = register.offsetWh < 0 && goesOn;
    return { kind: 'advance', register: { ...register, offsetWh: 0 }, wrongWh: null, forgiven };
  }
  const wrongWh =
    wrong && Math.abs(lastWh - prevWh) > RESOLUTION_WH ? lastWh : step > mostWh ? wh : null;
  return {
    kind: jump ? 'jump' : wrong && lastWh > prevWh ? 'corrected' : 'advance',
    register,
    wrongWh,
  };
}

/** What a session knows about the queue of its station on one connection. */
export interface QueueWatch {
  /** Nothing older than the messages that arrive now is waiting. */
  empty: boolean;
  /** How far the station's times were behind the arrivals, and since when. */
  lagMs: number | null;
  since: Date;
}

/**
 * Whether a message can come from the station's queue, and the watch after it.
 * `ordered`: a start, stop or event, which a station sends in order: with the
 * right time it shows that nothing older is waiting. In a replay the station's
 * times catch up; a clock that is only wrong keeps its distance.
 */
export function watchQueue(
  watch: QueueWatch,
  message: { stationAt: Date; receivedAt: Date; ordered: boolean },
  retryWindowMs: number,
): { watch: QueueWatch; queued: boolean } {
  const { receivedAt, ordered } = message;
  const lagMs = receivedAt.getTime() - message.stationAt.getTime();
  if (near(lagMs, 0)) {
    return ordered
      ? { watch: { empty: true, lagMs, since: receivedAt }, queued: false }
      : { watch, queued: !watch.empty };
  }
  if (watch.lagMs != null && near(lagMs, watch.lagMs)) {
    const even = receivedAt.getTime() - watch.since.getTime() >= EVEN_CLOCK_MS;
    const empty = watch.empty || even;
    return { watch: { ...watch, empty }, queued: !empty };
  }
  // After an empty queue only a repeated attempt is late, and not by more than this.
  const empty = watch.empty && (lagMs < 0 || lagMs > retryWindowMs);
  return { watch: { empty, lagMs, since: receivedAt }, queued: !empty };
}
