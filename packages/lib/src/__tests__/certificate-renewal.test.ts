// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// When the CSMS renews the certificate of a charger by itself, and a simulation of three years: a
// charger that is reachable now and then always keeps a valid certificate.

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CHARGER_CERTIFICATE_DAYS,
  MAX_AUTOMATIC_RENEWALS,
  renewalStart,
  renewalTryAt,
} from '../certificate-renewal.js';
import type { RenewalFacts } from '../certificate-renewal.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const MADE = new Date('2026-01-01T09:00:00Z');
const after = (from: Date, days: number): Date => new Date(from.getTime() + days * DAY);
const END = after(MADE, CHARGER_CERTIFICATE_DAYS);

describe('the first day of a renewal', () => {
  it('lies between 90 and 60 days before the end, the same for a charger each time', () => {
    for (let i = 0; i < 2000; i++) {
      const id = `sta_${randomUUID().slice(0, 12)}`;
      const start = renewalStart(id, MADE, END).getTime();
      expect(start).toBeGreaterThanOrEqual(after(END, -90).getTime());
      expect(start).toBeLessThanOrEqual(after(END, -60).getTime());
      expect(renewalStart(id, MADE, END).getTime()).toBe(start);
    }
  });

  // Property: whatever the ids look like, chargers installed on one day do not renew on one day.
  it.each([
    ['random ids', () => `sta_${randomUUID().slice(0, 12)}`],
    ['ids in a row', (i: number) => `sta_${String(i).padStart(12, '0')}`],
    ['ids that differ in the first letter', (i: number) => `${i.toString(36)}_sta_same_rest`],
  ])('spreads 5,000 certificates of one day over a month: %s', (_name, idOf) => {
    for (let round = 0; round < 5; round++) {
      const days = new Map<string, number>();
      for (let i = 0; i < 5000; i++) {
        // Signed within one working day, as a batch does it.
        const made = new Date(MADE.getTime() + ((i * 7919) % (8 * HOUR)));
        const day = renewalStart(idOf(i + round * 5000), made, after(made, 365))
          .toISOString()
          .slice(0, 10);
        days.set(day, (days.get(day) ?? 0) + 1);
      }
      expect(days.size).toBeGreaterThanOrEqual(30);
      // 167 a day on average: no day gets half as many again.
      expect(Math.max(...days.values())).toBeLessThan(250);
    }
  });

  it('starts in time for a short certificate too, whose authority ends soon', () => {
    const start = renewalStart('sta_1', MADE, after(MADE, 60));
    expect(start.getTime()).toBeGreaterThanOrEqual(after(MADE, 30).getTime());
    expect(start.getTime()).toBeLessThanOrEqual(after(MADE, 40).getTime());
  });
});

describe('the next try', () => {
  const facts = (over: Partial<RenewalFacts> = {}): RenewalFacts => ({
    stationId: 'sta_1',
    validFrom: MADE,
    validTo: END,
    renewAfter: after(END, -80),
    failed: 0,
    lastEndedAt: null,
    authorityEnds: after(MADE, 3650),
    ...over,
  });
  const at = (over: Partial<RenewalFacts>, now: Date) => renewalTryAt(facts(over), now);

  it('is the stored day, or the day of the hash for a certificate stored before', () => {
    expect(at({}, after(END, -85))).toEqual(after(END, -80));
    expect(at({ renewAfter: null }, after(END, -85))).toEqual(renewalStart('sta_1', MADE, END));
  });

  it.each([
    ['one day after the first failure', 1, -70, 1],
    ['three days after each later one', 2, -60, 3],
    ['three days after each later one', 5, -40, 3],
    ['every day in the last 14 days', 5, -14, 1],
    // An operator cancelled it: not a failure, and not started again in the same minute.
    ['one day after a cancelled one', 0, -70, 1],
  ])('comes %s', (_name, failed, daysLeft, wait) => {
    const lastEndedAt = after(END, daysLeft);
    expect(at({ failed, lastEndedAt }, lastEndedAt)).toEqual(after(lastEndedAt, wait));
  });

  it('does not come while a new certificate would end no later', () => {
    const now = after(END, -70);
    // The authority signs nothing past its own end.
    expect(at({ authorityEnds: END }, now)).toBeNull();
    expect(at({ authorityEnds: after(END, 30) }, now)).not.toBeNull();
    // A certificate of today is not made again.
    expect(at({ renewAfter: MADE }, MADE)).toBeNull();
  });
});

/** Small and fast (mulberry32): the same seed gives the same three years. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('three years of 400 chargers', () => {
  it.each([1, 2, 3])('keep every one that is reachable now and then valid (seed %i)', (seed) => {
    const rand = random(seed);
    let now = MADE.getTime();
    let authorityEnds = after(MADE, 700);
    const chargers = Array.from({ length: 400 }, (_, i) => {
      const validFrom = new Date(now);
      const validTo = after(validFrom, 365);
      const stationId = `sta_${String(i)}`;
      return {
        stationId,
        validFrom,
        validTo,
        renewAfter: renewalStart(stationId, validFrom, validTo),
        failed: 0,
        lastEndedAt: null as Date | null,
        /** Reachable one hour in so many: always, a few hours a day, once in five days. */
        rare: [1, 6, 24, 120][i % 4] ?? 1,
        /** How often a try works. */
        works: i % 5 === 0 ? 0.4 : 0.9,
        renewals: 0,
      };
    });
    let most = 0;
    for (let hour = 0; hour < 3 * 365 * 24; hour++, now += HOUR) {
      // The operator replaces the authority a year before it ends.
      if (hour === 340 * 24) authorityEnds = after(new Date(now), 3650);
      let started = 0;
      for (const c of chargers) {
        if (c.validTo.getTime() <= now) {
          throw new Error(
            `${c.stationId} has no valid certificate after ${String(hour / 24)} days`,
          );
        }
        // A few minutes each: twenty at a time is far from the limit of an hour.
        if (started >= MAX_AUTOMATIC_RENEWALS || rand() >= 1 / c.rare) continue;
        const at = renewalTryAt({ ...c, authorityEnds }, new Date(now));
        if (at == null || at.getTime() > now) continue;
        started += 1;
        if (rand() < c.works) {
          c.validFrom = new Date(now);
          c.validTo = new Date(
            Math.min(after(c.validFrom, 365).getTime(), authorityEnds.getTime()),
          );
          c.renewAfter = renewalStart(c.stationId, c.validFrom, c.validTo);
          c.failed = 0;
          c.lastEndedAt = null;
          c.renewals += 1;
        } else {
          c.failed += 1;
          c.lastEndedAt = new Date(now);
        }
      }
      most = Math.max(most, started);
    }
    expect(most).toBeGreaterThan(0);
    // About every 290 days: not one renewal more than the rule asks for.
    for (const c of chargers) {
      expect(c.renewals).toBeGreaterThanOrEqual(3);
      expect(c.renewals).toBeLessThanOrEqual(5);
    }
  });
});
