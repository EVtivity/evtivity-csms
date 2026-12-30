// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A batch of 200 chargers that all go out of service when they change to their certificate.
// Whatever happens around it (cars that leave at any time, an OCPP server that starts again, a
// power cut), never more chargers are out than one group holds. Driven by the functions the worker
// decides with: `advanceInstall`, `nextGroup` and `outageGate`; only the database and the chargers
// are a model.

import { describe, expect, it } from 'vitest';
import { nextGroup } from '../certificate-batch-step.js';
import type { BatchRunFacts } from '../certificate-batch-step.js';
import { outageGate } from '../certificate-gate.js';
import {
  comeBack,
  isLost,
  look,
  newCharger,
  newRun,
  reconnect,
  runEnded,
  takesPlace,
} from './helpers/certificate-fleet.js';
import type { FleetCharger, FleetContext } from './helpers/certificate-fleet.js';
import { random } from './helpers/charger-model.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-12-24T08:00:00Z');
const LOOK = 30 * SECOND;

interface Charger extends FleetCharger {
  group: number;
}

interface Situation {
  chargers: number;
  groupSize: number;
  kind: 'install' | 'renewal';
  protocol: 'ocpp1.6' | 'ocpp2.1';
  /** How many cannot use their certificate, of all. */
  bad: number;
  /** Minutes until the car of a charger leaves; 0 without one. */
  car: (rand: () => number) => number;
  /** What happens at a minute: chargers disconnect and come back after some minutes. */
  /** They connect again by themselves with a new certificate; false: the CSMS has to close it. */
  reconnects?: boolean;
  drops: { minute: number; share: number; minutes: number; restarts: boolean }[];
  hours: number;
}

function simulate(seed: number, s: Situation): { out: number; done: number; status: string } {
  const rand = random(seed);
  let now = START;
  const profile = s.kind === 'renewal' ? 3 : 2;
  const chargers: Charger[] = Array.from({ length: s.chargers }, (_, i) => ({
    ...newCharger(now, profile),
    group: Math.floor(i / s.groupSize) + 1,
    run: newRun(now, profile),
    carUntil: now + s.car(rand) * MINUTE,
    reconnects: s.reconnects !== false,
    bad: rand() < s.bad,
  }));
  const batch = { status: 'running', currentGroup: 1 };
  const final = runEnded;
  const changing = takesPlace;
  const gone = (c: Charger): boolean => isLost(c, now);
  const restart = (c: Charger, minutes: number): void => {
    reconnect(c, now, minutes);
  };
  /** Counted again whenever a charger may have changed it. */
  let counted: { changing: number; lost: number } | null = null;
  const closed = () => {
    counted ??= {
      changing: chargers.filter(changing).length,
      lost: chargers.filter(gone).length,
    };
    const { changing: inChange, lost } = counted;
    return outageGate(
      {
        batch: { running: batch.status === 'running', groupSize: s.groupSize, ...counted },
        certificateEnds: null,
        all: {
          ...counted,
          moving: inChange - lost,
          missing: 0,
          lostSince: null,
          returned: 0,
          endingSoon: 0,
          largestGroup: s.groupSize,
        },
      },
      new Date(now),
    );
  };

  const context = (): FleetContext => ({
    protocol: s.protocol,
    now,
    mayStart: (c) => batch.status === 'running' && (c as Charger).group <= batch.currentGroup,
    gate: closed,
    onChange: () => {
      counted = null;
    },
  });

  const runFacts = (c: Charger): BatchRunFacts => {
    const dropped = c.disconnectedAt >= START;
    if (final(c)) return { result: c.run?.state as 'done' | 'failed', offline: null };
    if (gone(c)) return { result: 'not_back', offline: null };
    if (!c.online && !changing(c)) {
      const recent = now - c.disconnectedAt < 5 * MINUTE;
      return { result: 'offline', offline: recent ? 'recent' : dropped ? 'dropped' : 'before' };
    }
    if (c.online && c.carUntil > now && !takesPlace(c)) {
      return { result: 'waiting_for_car', offline: null };
    }
    return { result: c.run?.state === 'queued' ? 'not_started' : 'installing', offline: null };
  };

  const drops = [...s.drops];
  let stoppedAt = Infinity;
  // Hours after a stop too: nobody may follow then.
  for (; now < Math.min(START + s.hours * HOUR, stoppedAt + 6 * HOUR); now += LOOK) {
    counted = null;
    while (drops[0] != null && now >= START + drops[0].minute * MINUTE) {
      const drop = drops.shift();
      if (drop == null) break;
      for (const c of chargers) {
        if (!c.online || rand() >= drop.share) continue;
        if (drop.restarts) {
          restart(c, drop.minutes);
          // Nobody charges through a power cut.
          c.carUntil = now;
        } else {
          c.online = false;
          c.disconnectedAt = now;
          c.backAt = now + (drop.minutes + rand()) * MINUTE;
        }
      }
    }
    for (const c of chargers) if (c.backAt != null && c.backAt <= now) comeBack(c, now);
    for (const c of chargers) {
      const waits = c.run?.state === 'queued' && (c.group > batch.currentGroup || !c.online);
      if (!final(c) && !waits && c.nextLook <= now) look(c, context());
    }
    if (batch.status === 'running') {
      const decision = nextGroup({
        currentGroup: batch.currentGroup,
        firstAlone: false,
        lastGroup: chargers.at(-1)?.group ?? 0,
        group: chargers.filter((c) => c.group === batch.currentGroup).map(runFacts),
        lostStationId: chargers.some(gone) ? 'sta_1' : null,
        open: chargers.filter((c) => !final(c)).length,
      });
      if (decision.action === 'start') batch.currentGroup = decision.group;
      else if (decision.action === 'pause') {
        // The operator looks and goes on.
        batch.currentGroup = decision.group;
      } else if (decision.action === 'stop') {
        batch.status = 'stopped';
        stoppedAt = now;
      } else if (decision.action === 'complete') batch.status = 'completed';
    }
  }
  return {
    out: chargers.filter((c) => c.out).length,
    done: chargers.filter((c) => c.run?.state === 'done').length,
    status: batch.status,
  };
}

const base: Situation = {
  chargers: 200,
  groupSize: 10,
  kind: 'install',
  protocol: 'ocpp2.1',
  bad: 1,
  car: () => 0,
  drops: [],
  hours: 14,
};
/** The OCPP server starts again: everybody is back within minutes. */
const serverRestart = { share: 1, minutes: 2, restarts: false };
const powerCut = { share: 1, minutes: 30, restarts: true };
const leavesWithin = (hours: number) => (rand: () => number) => rand() * hours * 60;

const SITUATIONS: [string, Partial<Situation>][] = [
  ['nothing else happens', {}],
  ['cars that leave over 10 hours', { car: leavesWithin(10) }],
  ['half of them with a car', { car: (rand) => (rand() < 0.5 ? rand() * 600 : 0) }],
  ['every car leaves at the same moment', { car: () => 240 }],
  [
    'chargers that do not connect again by themselves, with cars',
    { car: leavesWithin(10), reconnects: false },
  ],
  [
    'an OCPP server that starts again in the first group',
    { drops: [{ minute: 1, ...serverRestart }] },
  ],
  [
    'an OCPP server that starts again every hour, with cars',
    {
      car: leavesWithin(10),
      drops: Array.from({ length: 10 }, (_, i) => ({ minute: 60 * i + 1, ...serverRestart })),
    },
  ],
  ['a power cut in the first group', { drops: [{ minute: 1, ...powerCut }] }],
  ['a power cut later, with cars', { car: leavesWithin(10), drops: [{ minute: 90, ...powerCut }] }],
  [
    'some that drop out all the time',
    {
      car: leavesWithin(6),
      drops: Array.from({ length: 100 }, (_, i) => ({
        minute: 5 * i,
        share: 0.1,
        minutes: 12,
        restarts: i % 2 === 0,
      })),
    },
  ],
];

// One simulation per case, so none comes near the time limit of a test on a slow machine.
describe('a batch of 200 chargers that cannot use their certificate', () => {
  for (const protocol of ['ocpp2.1', 'ocpp1.6'] as const) {
    for (const kind of ['install', 'renewal'] as const) {
      for (const groupSize of [1, 10, 50]) {
        for (const seed of [1, 2]) {
          it.each(SITUATIONS)(
            `never takes more than one group out (${protocol}, ${kind}, groups of ${String(groupSize)}, seed ${String(seed)}): %s`,
            (_name, situation) => {
              const { out, status } = simulate(seed, {
                ...base,
                protocol,
                kind,
                ...situation,
                groupSize,
              });
              expect(out).toBeLessThanOrEqual(groupSize);
              expect(status).toBe('stopped');
            },
          );
        }
      }
    }
  }

  it.each(SITUATIONS)('stops as well when one in ten is bad: %s', (_name, situation) => {
    const { out } = simulate(3, { ...base, bad: 0.1, ...situation });
    expect(out).toBeLessThanOrEqual(10);
  });
});

describe('a batch of 200 good chargers', () => {
  for (const kind of ['install', 'renewal'] as const) {
    it.each(SITUATIONS)(`gets through (${kind}): %s`, (_name, situation) => {
      const { out, done, status } = simulate(4, { ...base, kind, bad: 0, hours: 40, ...situation });
      expect({ out, done, status }).toEqual({ out: 0, done: 200, status: 'completed' });
    });
  }
});
