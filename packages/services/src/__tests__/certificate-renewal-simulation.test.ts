// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The automatic renewal of a fleet that was installed on one day, while nobody ever looks. Two
// dangers: a fault that takes out one charger after the other, and a few lost chargers, cars or a
// stopped worker that hold everybody back until the certificates have ended. The last hundred days,
// minute by minute, driven by the functions the worker decides with; the chargers are a model.

import { alertStep } from '../certificate-alerts.js';
import {
  CHARGER_CERTIFICATE_DAYS,
  renewalStart,
  renewalTryAt,
} from '@evtivity/lib/certificate-renewal';
import { describe, expect, it } from 'vitest';
import {
  LAST_DAYS,
  MAX_CHANGING,
  MISSING_AFTER_MS,
  SHORTER_WAIT_DAYS,
  freeRenewals,
  outageGate,
  renewalStep,
} from '../certificate-gate.js';
import type { AllChanging } from '../certificate-gate.js';
import { NOT_BACK_AFTER_MS } from '../certificate-install-step.js';
import { renewalsToOpen } from '../certificate-renewal.js';
import { random } from './helpers/charger-model.js';
import {
  comeBack,
  isLost,
  look,
  newCharger,
  newRun,
  runEnded,
  takesPlace,
} from './helpers/certificate-fleet.js';
import type { FleetCharger, FleetContext } from './helpers/certificate-fleet.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MADE = Date.parse('2027-01-01T08:00:00Z');
/** The first certificate ends. */
const END = MADE + CHARGER_CERTIFICATE_DAYS * DAY;
const START = END - 92 * DAY;

interface Charger extends FleetCharger {
  id: string;
  validFrom: Date;
  validTo: Date;
  renewAfter: Date;
  renewed: boolean;
  failed: number;
  lastEndedAt: Date | null;
  /** A car plugs in right after it was told to change. */
  carInChange: boolean;
  /** The worker saw the car; nothing changes before it leaves (`wake`). */
  carSeen: boolean;
}

interface Fleet {
  chargers: number;
  /** Never come back from their change. */
  lost: number;
  /** Do not connect again by themselves with a new certificate. */
  passive?: number;
  /** Have a car for 10 hours of each day. */
  dayCars?: number;
  /** Have one car for 20 days: half of them from some day on, half from the middle of their change. */
  longCars?: number;
  /** Are online for 30 minutes a day only. */
  rare?: number;
  /** The worker stands still from the first to the second day before the end. */
  workerDown?: [number, number];
  /** Until this day before the end the authority ends with the certificates; then a new one signs. */
  replacedAt?: number;
}

interface Result {
  renewed: number;
  lost: number;
  /** Certificates that ended on a charger that was not lost. */
  ended: number;
  /** Of these, how many no email had named before. */
  untold: number;
  /** The most at the same time above what the step allowed, when one took its place after a loss. */
  above: number;
}

function simulate(seed: number, fleet: Fleet): Result {
  const rand = random(seed);
  let now = START;
  const chargers: Charger[] = Array.from({ length: fleet.chargers }, (_, i) => {
    const id = `sta_${String(i)}`;
    // Signed within one working day.
    const made = MADE + ((i * 7919) % (8 * HOUR));
    const validFrom = new Date(made);
    const validTo = new Date(made + CHARGER_CERTIFICATE_DAYS * DAY);
    return {
      ...newCharger(now, 3),
      id,
      validFrom,
      validTo,
      renewAfter: renewalStart(id, validFrom, validTo),
      renewed: false,
      failed: 0,
      lastEndedAt: null,
      carInChange: false,
      carSeen: false,
      bad: rand() < fleet.lost,
      reconnects: rand() >= (fleet.passive ?? 0),
    };
  });

  // What happens to a charger, by the minute.
  const events = new Map<number, (() => void)[]>();
  const at = (time: number, event: () => void): void => {
    const minute = Math.max(0, Math.ceil((time - START) / MINUTE));
    const list = events.get(minute);
    if (list == null) events.set(minute, [event]);
    else list.push(event);
  };
  const daily = (first: number, event: (time: number) => void): void => {
    const again = (time: number): void => {
      event(time);
      if (time + DAY < END + DAY) at(time + DAY, () => again(time + DAY));
    };
    at(first, () => again(first));
  };
  /** A car leaves or a connection opens: the next look may decide something else. */
  const wake = (c: Charger): void => {
    c.nextLook = now;
  };
  const plugIn = (c: Charger, ms: number): void => {
    c.carUntil = Math.max(c.carUntil, now + ms);
    c.carSeen = false;
    wake(c);
    at(c.carUntil, () => {
      wake(c);
    });
  };
  for (const c of chargers) {
    const kind = rand();
    if (kind < (fleet.rare ?? 0)) {
      c.online = false;
      daily(START + rand() * DAY, (time) => {
        if (c.backAt == null) comeBack(c, now);
        wake(c);
        at(time + 30 * MINUTE, () => {
          // Not in the middle of its own reconnection.
          if (!c.online) return;
          c.online = false;
          c.disconnectedAt = now;
        });
      });
    } else if (kind < (fleet.rare ?? 0) + (fleet.dayCars ?? 0)) {
      daily(START + rand() * DAY, () => {
        plugIn(c, 10 * HOUR);
      });
    }
    const long = rand();
    if (long < (fleet.longCars ?? 0) / 2) {
      c.carInChange = true;
    } else if (long < (fleet.longCars ?? 0)) {
      at(START + rand() * 60 * DAY, () => {
        plugIn(c, 20 * DAY);
      });
    }
    at(c.renewAfter.getTime(), () => due.push(c));
  }

  /** Their time has come, and they have no new certificate yet. */
  let due: Charger[] = [];
  const open = new Set<Charger>();
  const lost = new Set<Charger>();
  let lostSince: Date | null = null;
  let returnedAt: { began: number }[] = [];
  let counted: AllChanging | null = null;
  const all = (): AllChanging => {
    if (counted != null) return counted;
    const inChange = [...open].filter(takesPlace);
    const moving = inChange.filter((c) => !lost.has(c)).length;
    counted = {
      changing: moving + lost.size,
      moving,
      missing: inChange.filter(
        (c) => !lost.has(c) && !c.online && now - c.disconnectedAt >= MISSING_AFTER_MS,
      ).length,
      lost: lost.size,
      lostSince,
      returned: returnedAt.length,
      endingSoon: END - now < SHORTER_WAIT_DAYS * DAY ? notRenewed : 0,
      largestGroup: 0,
    };
    return counted;
  };
  let notRenewed = fleet.chargers;
  const result: Result = { renewed: 0, lost: 0, ended: 0, untold: 0, above: 0 };
  const context: FleetContext = {
    protocol: 'ocpp2.1',
    now,
    mayStart: () => true,
    gate: (c) =>
      outageGate(
        { batch: null, certificateEnds: (c as Charger).validTo, all: all() },
        new Date(now),
      ),
    onChange: () => {
      counted = null;
    },
    onPlace: (charger) => {
      const c = charger as Charger;
      if (c.carInChange) {
        c.carInChange = false;
        plugIn(c, 20 * DAY);
      }
      const { moving, lost: gone, returned } = all();
      const last = c.validTo.getTime() - now < LAST_DAYS * DAY;
      const allowed = gone === 0 || last ? MAX_CHANGING : renewalStep(returned);
      result.above = Math.max(result.above, moving - allowed);
    },
  };
  const authorityEnds = (): Date =>
    fleet.replacedAt != null && now < END - fleet.replacedAt * DAY
      ? new Date(END + DAY)
      : new Date(END + 3650 * DAY);

  const afterLook = (c: Charger): void => {
    if (!runEnded(c)) return;
    open.delete(c);
    counted = null;
    if (c.run?.state === 'done') {
      const began = Date.parse(c.run.progress.changing ?? '');
      if (lostSince != null && began > lostSince.getTime() + NOT_BACK_AFTER_MS) {
        returnedAt.push({ began });
      }
      c.renewed = true;
      notRenewed -= 1;
      result.renewed += 1;
      due = due.filter((other) => other !== c);
    } else {
      c.failed += 1;
      c.lastEndedAt = new Date(now);
      c.run = null;
      c.certificate = null;
      c.told = false;
    }
  };

  const down = fleet.workerDown;
  let told = false;
  for (let minute = 0; now <= END + DAY; minute++, now += MINUTE) {
    context.now = now;
    for (const event of events.get(minute) ?? []) event();
    events.delete(minute);
    const works = down == null || now < END - down[0] * DAY || now >= END - down[1] * DAY;
    // 07:00, the daily email: everybody without a new certificate, once a step is reached.
    if (works && minute % (24 * 60) === 0 && alertStep(END - now, [30]) != null) told = true;

    // Who is missing changes with the clock.
    if (open.size > 0) counted = null;
    for (const c of open) {
      if (c.backAt != null && c.backAt <= now) {
        comeBack(c, now);
        wake(c);
        counted = null;
      }
      // Its run goes on with its state; what counts is the connection.
      if (isLost(c, now) && !lost.has(c)) {
        lost.add(c);
        result.lost += 1;
        notRenewed -= 1;
        lostSince = new Date(c.disconnectedAt);
        returnedAt = [];
        counted = null;
        open.delete(c);
        due = due.filter((other) => other !== c);
      }
    }
    if (!works) continue;
    // Nobody could start while the gate is closed for all of them, or the authority ends too early.
    const useful = fleet.replacedAt == null || now >= END - fleet.replacedAt * DAY;
    if (useful && due.length > open.size && freeRenewals(all(), new Date(END), new Date(now)) > 0) {
      const candidates: Charger[] = [];
      for (const c of due) {
        if (candidates.length >= MAX_CHANGING) break;
        if (!c.online || open.has(c)) continue;
        const next = renewalTryAt(
          { ...c, stationId: c.id, authorityEnds: authorityEnds() },
          new Date(now),
        );
        if (next != null && next.getTime() <= now) candidates.push(c);
      }
      const atWork = [...open]
        .filter((c) => c.online && c.carUntil <= now)
        .map(({ validTo }) => validTo);
      for (const c of renewalsToOpen(candidates, (x) => x.validTo, atWork, all(), new Date(now))) {
        c.run = newRun(now, 3);
        c.nextLook = now;
        open.add(c);
      }
    }
    // Nothing else can change for one that waits for its car or its connection: `wake` does.
    for (const c of open) {
      if (c.nextLook > now || !c.online || (c.carUntil > now && c.carSeen)) continue;
      look(c, context);
      c.carSeen = c.carUntil > now && c.run?.progress.waitingSince?.waiting_for_car != null;
      afterLook(c);
    }
  }
  for (const c of chargers) {
    if (c.renewed || lost.has(c)) continue;
    result.ended += 1;
    if (!told) result.untold += 1;
  }
  return result;
}

/** Everything at once that a real fleet has. */
const REAL = { passive: 0.3, dayCars: 0.3, longCars: 0.01, rare: 0.1 };

describe('the renewal of a fleet that nobody looks after', { timeout: 60_000 }, () => {
  for (const chargers of [500, 5000]) {
    it.each<[string, Omit<Fleet, 'chargers'>]>([
      ['nothing goes wrong', { lost: 0 }],
      // One with a car for weeks must not hold a place that others need.
      [
        '1 in 100 has a car for 20 days and none connects again by itself',
        { lost: 0.01, passive: 1, longCars: 0.01 },
      ],
      ['1 in 50 is lost, with cars, rare and passive chargers', { lost: 0.02, ...REAL }],
      ['1 in 4 is lost, with cars, rare and passive chargers', { lost: 0.25, ...REAL }],
      ['the authority is replaced 45 days before the end', { lost: 0.02, ...REAL, replacedAt: 45 }],
      [
        'the worker is down from 17 to 3 days before the end',
        { lost: 0.25, ...REAL, workerDown: [17, 3] },
      ],
    ])(
      `of ${String(chargers)}: ends no certificate of a reachable charger when %s`,
      (_name, fleet) => {
        const result = simulate(1, { chargers, ...fleet });
        expect(result).toMatchObject({ ended: 0, above: 0 });
        expect(result.renewed + result.lost).toBe(chargers);
      },
    );
  }

  // Only 6 days to work in: 3 after a late replacement, 3 after the worker is back. All places are
  // used in the last ones, so only chargers whose car stays until then are left.
  it('of 5,000 renews all but a handful in 6 days when 1 in 4 is lost, and an email named them', () => {
    const result = simulate(1, {
      chargers: 5000,
      lost: 0.25,
      ...REAL,
      replacedAt: 20,
      workerDown: [17, 3],
    });
    expect(result).toMatchObject({ untold: 0, above: 0 });
    expect(result.ended).toBeLessThanOrEqual(5);
  });
});
