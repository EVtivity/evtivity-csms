// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The demo charging history, planned so the Dashboard chart Top Utilization by
// Site (charging hours over the port-hours of a site, `GET /v1/dashboard/utilization`)
// comes out even across the demo sites for every range it offers. A site's
// sessions and charging hours scale with its ports (EVSEs), times a modest
// per-site factor so the chart still looks real. Start times are spread evenly
// over the history window and durations come in pairs that average to the
// site's mean, so any range of a week or more holds the site's share.

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/**
 * The base demo history: 10000 sessions over 90 days at the 20 base sites.
 * `portHoursPerDay` is the charging hours per port per day every demo site
 * gets (about 0.27% utilization): with the base sites' roughly 3570 ports it
 * gives sessions of about two hours on average, as the earlier 5 to 240 minute
 * draw did. `siteVariation` is the largest share a site sits above or below it.
 */
export const DEMO_SESSION_HISTORY = {
  sessions: 10000,
  days: 90,
  portHoursPerDay: 0.064,
  siteVariation: 0.12,
  /** How far a base session's duration strays from the site mean (5 to 240 minutes at 122). */
  durationSpread: 0.96,
} as const;

export interface DemoSitePorts {
  key: string;
  ports: number;
}

export interface DemoPortSession {
  /** Index into the site's ports, 0 to ports - 1. */
  portIndex: number;
  startedAt: Date;
  endedAt: Date;
}

export interface DemoSiteSession extends DemoPortSession {
  siteKey: string;
}

export interface SiteSessionInput {
  ports: number;
  count: number;
  days: number;
  now: Date;
  /** Charging hours per port per day, before `factor`. */
  portHoursPerDay: number;
  /** The site's share of the target (1 = the target). */
  factor?: number;
  /** How far a duration strays from the mean, as a share of it (0 to 1). */
  durationSpread: number;
  rand: () => number;
}

/** Splits `total` into whole numbers in proportion to `weights` (largest remainder). */
export function apportion(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, w) => a + Math.max(w, 0), 0);
  if (sum <= 0 || total <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (Math.max(w, 0) / sum) * total);
  const counts = exact.map((x) => Math.floor(x));
  let left = total - counts.reduce((a, c) => a + c, 0);
  const order = exact
    .map((x, i) => ({ i, rest: x - Math.floor(x) }))
    .sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    counts[i] = (counts[i] ?? 0) + 1;
    left--;
  }
  return counts;
}

/**
 * One site's sessions: `count` sessions whose charging hours add up to
 * portHoursPerDay x factor x ports x days, one per time slot of the window
 * (the last slot ends before `now`), durations in pairs around the mean,
 * spread round robin over the site's ports.
 */
export function planSiteSessions(input: SiteSessionInput): DemoPortSession[] {
  const { ports, count, days, now, rand } = input;
  if (ports <= 0 || count <= 0 || days <= 0) return [];
  const factor = input.factor ?? 1;
  const spread = Math.min(Math.max(input.durationSpread, 0), 1);
  const meanMinutes = (input.portHoursPerDay * factor * ports * days * 60) / count;
  const durations: number[] = [];
  for (let j = 0; j < count; j += 2) {
    const u = 2 * rand() - 1;
    durations.push(meanMinutes * (1 + spread * u));
    if (j + 1 < count) durations.push(meanMinutes * (1 - spread * u));
  }
  // An odd count ends on a single draw: set it to the mean so the sum holds.
  if (count % 2 === 1) durations[count - 1] = meanMinutes;
  const longest = meanMinutes * (1 + spread) * MINUTE_MS;
  const windowStart = now.getTime() - days * DAY_MS;
  const slot = Math.max(days * DAY_MS - longest, 0) / count;
  const portOffset = Math.floor(rand() * ports);
  return durations.map((minutes, j) => {
    const startedAt = new Date(windowStart + (j + rand()) * slot);
    return {
      portIndex: (j + portOffset) % ports,
      startedAt,
      endedAt: new Date(startedAt.getTime() + minutes * MINUTE_MS),
    };
  });
}

export interface DemoSessionSpan {
  startedAt: Date;
  endedAt: Date;
}

interface SiteOthers {
  /** When the first of the other sessions starts, epoch ms. */
  from: number;
  /** The charging hours of the base budget after `from` the other sessions take. */
  hours: number;
}

/** Where the other sessions at a site start and how many base hours they take. */
function othersAtSite(
  others: readonly DemoSessionSpan[],
  budgetAfter: (from: number) => number,
): SiteOthers | null {
  if (others.length === 0) return null;
  const from = Math.min(...others.map((o) => o.startedAt.getTime()));
  const hours = others.reduce(
    (a, o) => a + (o.endedAt.getTime() - o.startedAt.getTime()) / HOUR_MS,
    0,
  );
  return { from, hours: Math.min(hours, budgetAfter(from)) };
}

/**
 * The base demo history over `sites`: `total` sessions split by ports times
 * a per-site factor within 1 +- `siteVariation`, each site planned by
 * planSiteSessions. A site where another demo seed adds sessions (`others`,
 * such as the fleet's account history) gets that many fewer base hours from
 * the first of them on, and the sessions it frees go to the other sites.
 * Oldest first.
 */
export function planDemoSessionHistory(
  sites: readonly DemoSitePorts[],
  options: {
    total: number;
    days: number;
    now: Date;
    portHoursPerDay: number;
    siteVariation: number;
    durationSpread: number;
    rand: () => number;
    others?: ReadonlyMap<string, readonly DemoSessionSpan[]>;
  },
): DemoSiteSession[] {
  const { rand, now, days, portHoursPerDay } = options;
  const windowStart = now.getTime() - days * DAY_MS;
  const factors = sites.map(() => 1 + options.siteVariation * (2 * rand() - 1));
  const budgetOf = (i: number, fromMs: number, toMs: number) =>
    (portHoursPerDay * (factors[i] ?? 1) * (sites[i]?.ports ?? 0) * Math.max(toMs - fromMs, 0)) /
    DAY_MS;
  const siteOthers = sites.map((site, i) =>
    othersAtSite(options.others?.get(site.key) ?? [], (from) =>
      budgetOf(i, Math.max(from, windowStart), now.getTime()),
    ),
  );
  const counts = apportion(
    options.total,
    sites.map((_, i) => budgetOf(i, windowStart, now.getTime()) - (siteOthers[i]?.hours ?? 0)),
  );
  const plans: DemoSiteSession[] = [];
  const add = (siteKey: string, sessions: DemoPortSession[]) => {
    for (const p of sessions) plans.push({ siteKey, ...p });
  };
  sites.forEach((site, i) => {
    const count = counts[i] ?? 0;
    const factor = factors[i] ?? 1;
    const base = {
      ports: site.ports,
      portHoursPerDay,
      durationSpread: options.durationSpread,
      rand,
    };
    const o = siteOthers[i];
    if (o == null || o.from <= windowStart) {
      const share = o == null ? 1 : 1 - o.hours / budgetOf(i, windowStart, now.getTime());
      add(site.key, planSiteSessions({ ...base, count, days, now, factor: factor * share }));
      return;
    }
    // Before the other sessions start: the full budget. After: what they leave.
    const before = budgetOf(i, windowStart, o.from);
    const after = budgetOf(i, o.from, now.getTime());
    const kept = before + after - o.hours;
    const countBefore = kept > 0 ? Math.round((count * before) / kept) : 0;
    add(
      site.key,
      planSiteSessions({
        ...base,
        count: countBefore,
        days: (o.from - windowStart) / DAY_MS,
        now: new Date(o.from),
        factor,
      }),
    );
    add(
      site.key,
      planSiteSessions({
        ...base,
        count: count - countBefore,
        days: (now.getTime() - o.from) / DAY_MS,
        now,
        factor: after > 0 ? (factor * (after - o.hours)) / after : 0,
      }),
    );
  });
  return plans.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
}
