// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  apportion,
  DEMO_SESSION_HISTORY,
  planDemoSessionHistory,
  planSiteSessions,
} from '../seed-demo-session-plan.js';
import type { DemoPortSession } from '../seed-demo-session-plan.js';
import { FREE_VEND_DEMO, freeVendSessionPlan } from '../seed-demo-features.js';
import { fleetHistoryCandidates, selectFleetHistory } from '../seed-fleet-history-plan.js';
import { demoRandom } from '../lib/demo-random.js';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const LOOKBACK_DAYS = 7;
/** The ranges the Dashboard chart offers (presets 7 to 60 days, custom up to 90). */
const CHART_DAYS = [7, 14, 21, 30, 60, 89];

/**
 * Utilization the way GET /v1/dashboard/utilization computes it (UTC calendar
 * days): sessions started in the range or up to 7 days before it, clipped to
 * the range, over ports times the hours of the range so far.
 */
function utilization(sessions: readonly DemoPortSession[], ports: number, now: Date, days: number) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const since = today - days * DAY_MS;
  const end = now.getTime();
  let hours = 0;
  for (const s of sessions) {
    const start = s.startedAt.getTime();
    const stop = s.endedAt.getTime();
    if (start >= end || start < since - LOOKBACK_DAYS * DAY_MS || stop <= since) continue;
    hours += (Math.min(stop, end) - Math.max(start, since)) / HOUR_MS;
  }
  return hours / (ports * ((end - since) / HOUR_MS));
}

/** 20 sites of 40 to 220 ports: a site four times the size of another. */
function demoSites(seed: number) {
  const rand = demoRandom(seed);
  return Array.from({ length: 20 }, (_, i) => ({
    key: `site-${String(i)}`,
    ports: 40 + Math.floor(rand() * 181),
  }));
}

describe('apportion', () => {
  it('splits the total by weight and keeps the sum', () => {
    expect(apportion(10, [1, 1, 2])).toEqual([3, 2, 5]);
    expect(apportion(7, [0, 3])).toEqual([0, 7]);
    expect(apportion(5, [0, 0])).toEqual([0, 0]);
  });
});

describe('planSiteSessions', () => {
  it('ends every session before now, inside the window, with the port hours of the site', () => {
    const now = new Date('2026-12-17T15:30:00Z');
    const sessions = planSiteSessions({
      ports: 5,
      count: 101,
      days: 90,
      now,
      portHoursPerDay: 0.064,
      durationSpread: 0.96,
      rand: demoRandom(7),
    });
    expect(sessions).toHaveLength(101);
    const hours = sessions.reduce(
      (a, s) => a + (s.endedAt.getTime() - s.startedAt.getTime()) / HOUR_MS,
      0,
    );
    expect(hours).toBeCloseTo(0.064 * 5 * 90, 3);
    for (const s of sessions) {
      expect(s.endedAt.getTime()).toBeLessThanOrEqual(now.getTime());
      expect(s.startedAt.getTime()).toBeGreaterThanOrEqual(now.getTime() - 90 * DAY_MS);
      expect(s.portIndex).toBeGreaterThanOrEqual(0);
      expect(s.portIndex).toBeLessThan(5);
    }
  });
});

describe('demo session history', () => {
  it('keeps the total and gives the base sessions about two hours on average', () => {
    const sites = demoSites(11).map((s) => ({ ...s, ports: s.ports + 80 }));
    const plans = planDemoSessionHistory(sites, {
      total: DEMO_SESSION_HISTORY.sessions,
      days: DEMO_SESSION_HISTORY.days,
      now: new Date('2026-12-17T12:00:00Z'),
      portHoursPerDay: DEMO_SESSION_HISTORY.portHoursPerDay,
      siteVariation: DEMO_SESSION_HISTORY.siteVariation,
      durationSpread: DEMO_SESSION_HISTORY.durationSpread,
      rand: demoRandom(3),
    });
    expect(plans).toHaveLength(DEMO_SESSION_HISTORY.sessions);
    const perPort = sites.map(
      (site) => plans.filter((p) => p.siteKey === site.key).length / site.ports,
    );
    const meanPerPort = DEMO_SESSION_HISTORY.sessions / sites.reduce((a, s) => a + s.ports, 0);
    for (const n of perPort) {
      // Sessions per port differ between sites only by the site factor (within 12%).
      expect(n / meanPerPort).toBeGreaterThan(0.85);
      expect(n / meanPerPort).toBeLessThan(1.15);
    }
    for (let i = 1; i < plans.length; i++) {
      expect(plans[i]!.startedAt.getTime()).toBeGreaterThanOrEqual(
        plans[i - 1]!.startedAt.getTime(),
      );
    }
  });

  it.each([1, 2, 3, 4, 5])(
    'gives every site, the fleet site and the small free vend site too, an even utilization in every chart range (seed %i)',
    (seed) => {
      const now = new Date(Date.UTC(2026, 11, 17, seed * 4, seed * 7));
      // The fleet's account history charges on a one-EVSE 6.66 kW station at a base
      // site of 150 ports, the low end of the base demo sites.
      const sites = demoSites(seed * 101).map((s, i) => (i === 0 ? { ...s, ports: 150 } : s));
      const fleetSite = sites[0]!.key;
      const fleetSessions = selectFleetHistory({
        candidates: fleetHistoryCandidates(now, 6.66),
        existingIds: new Set(),
        evseIds: ['evse-1'],
        busy: [],
        budgetCents: null,
      }).sessions.map((c) => ({ portIndex: 0, startedAt: c.startedAt, endedAt: c.endedAt }));
      const plans = planDemoSessionHistory(sites, {
        others: new Map([[fleetSite, fleetSessions]]),
        total: DEMO_SESSION_HISTORY.sessions,
        days: DEMO_SESSION_HISTORY.days,
        now,
        portHoursPerDay: DEMO_SESSION_HISTORY.portHoursPerDay,
        siteVariation: DEMO_SESSION_HISTORY.siteVariation,
        durationSpread: DEMO_SESSION_HISTORY.durationSpread,
        rand: demoRandom(seed),
      });
      const freeVendPorts = FREE_VEND_DEMO.stations.length;
      const freeVend = freeVendSessionPlan(now, freeVendPorts).map((s) => ({
        portIndex: s.stationIndex,
        startedAt: s.startedAt,
        endedAt: s.endedAt,
      }));
      const target = DEMO_SESSION_HISTORY.portHoursPerDay / 24;
      for (const days of CHART_DAYS) {
        for (const site of sites) {
          const fleet = site.key === fleetSite ? fleetSessions : [];
          const u = utilization(
            [...plans.filter((p) => p.siteKey === site.key), ...fleet],
            site.ports,
            now,
            days,
          );
          // The site factor (within 12%) plus the edges of the range.
          expect(u / target, `${site.key} over ${String(days)} days`).toBeGreaterThan(0.8);
          expect(u / target, `${site.key} over ${String(days)} days`).toBeLessThan(1.2);
        }
        // Two ports hold a session every few days, so a week holds two or three.
        const u = utilization(freeVend, freeVendPorts, now, days);
        expect(u / target, `free vend over ${String(days)} days`).toBeGreaterThan(0.5);
        expect(u / target, `free vend over ${String(days)} days`).toBeLessThan(1.6);
      }
    },
  );
});
