// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// GET /v1/dashboard/load-management against a mocked database: permission,
// site scope, the empty scope and the health card reply built from the stored
// snapshots. The site scope with a real database runs in integration 99
// ("lists only the user sites with load management on").

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type {
  SiteLimitHealthStation,
  StationLimitIssue,
} from '@evtivity/load-rules/station-limit-status';

const state = vi.hoisted(() => ({
  permissions: new Set<string>(['loadManagement:read']),
  siteIds: null as string[] | null,
  rows: [] as Array<Record<string, unknown>>,
  selects: 0,
  scope: [] as unknown[][],
}));

vi.mock('drizzle-orm', () => ({
  and: (...parts: unknown[]) => ({ and: parts }),
  eq: (a: unknown, b: unknown) => ({ eq: [a, b] }),
  sql: (strings: TemplateStringsArray) => ({ mapWith: () => ({ sql: strings.join('?') }) }),
  asc: (a: unknown) => ({ asc: a }),
  inArray: (column: unknown, values: unknown[]) => {
    state.scope.push(values);
    return { inArray: [column, values] };
  },
}));

vi.mock('@evtivity/database', () => {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    where: () => chain,
    orderBy: () => Promise.resolve(state.rows),
  };
  return {
    db: {
      select: () => {
        state.selects += 1;
        return chain;
      },
    },
    sites: { id: 'sites.id', name: 'sites.name' },
    siteLoadManagement: {
      siteId: 'slm.site_id',
      isEnabled: 'slm.is_enabled',
      limitHealth: 'slm.limit_health',
    },
  };
});

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn(() => Promise.resolve(state.siteIds)),
}));

vi.mock('../middleware/rbac.js', () => ({
  authorize:
    (...required: string[]) =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized' });
        return;
      }
      if (required.some((p) => !state.permissions.has(p))) {
        await reply.status(403).send({ code: 'INSUFFICIENT_PERMISSIONS' });
      }
    },
}));

import { registerAuth } from '../plugins/auth.js';
import {
  DASHBOARD_HEALTH_MAX_AGE_MS,
  DASHBOARD_MAX_NEEDS_ACTION,
  dashboardLoadManagementReply,
  dashboardLoadManagementRoutes,
} from '../routes/dashboard-load-management.js';

const issue = (state: StationLimitIssue['state']): StationLimitIssue => {
  const severity: Record<string, StationLimitIssue['severity']> = {
    over_limit: 'error',
    above_limit: 'error',
    refused_retrying: 'warning',
    offline_power_kept: 'warning',
    no_reply_retrying: 'warning',
    may_exceed_limit: 'warning',
    waiting_for_reply: 'neutral',
    waiting_for_reading: 'neutral',
  };
  return { state, severity: severity[state] ?? 'neutral' };
};

const st = (id: string, ...states: Array<StationLimitIssue['state']>): SiteLimitHealthStation => ({
  id: `sta_${id}`,
  stationId: id,
  limitStatus: states.map(issue),
});

const row = (
  siteName: string,
  stations: SiteLimitHealthStation[],
  extra: { drawKw?: number; capacityKw?: number; overCapacity?: boolean; at?: string } = {},
) => ({
  siteId: `sit_${siteName.toLowerCase()}`,
  siteName,
  limitHealth: {
    version: 1,
    at: extra.at ?? new Date().toISOString(),
    drawKw: extra.drawKw ?? 10,
    capacityKw: extra.capacityKw ?? 100,
    overCapacity: extra.overCapacity ?? false,
    stations,
  },
});

describe('GET /dashboard/load-management', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    dashboardLoadManagementRoutes(app);
    await app.ready();
    token = app.jwt.sign({ userId: 'usr_000000000001', roleId: 'rol_000000000001' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    state.permissions = new Set(['loadManagement:read']);
    state.siteIds = null;
    state.rows = [];
    state.selects = 0;
    state.scope = [];
  });

  const get = () =>
    app.inject({
      method: 'GET',
      url: '/dashboard/load-management',
      headers: { authorization: `Bearer ${token}` },
    });

  it('answers 403 without loadManagement:read and reads nothing', async () => {
    state.permissions = new Set(['dashboard:read']);
    const res = await get();
    expect(res.statusCode).toBe(403);
    expect(state.selects).toBe(0);
  });

  it('answers an empty card for a user without sites, and reads nothing', async () => {
    state.siteIds = [];
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ sites: [], needsAction: [], needsActionCount: 0 });
    expect(res.json().totals).toMatchObject({ sites: 0, stations: 0 });
    expect(state.selects).toBe(0);
  });

  it('reads only the sites of a site-restricted user, every site for an all-site user', async () => {
    state.siteIds = ['sit_a'];
    await get();
    expect(state.scope).toEqual([['sit_a']]);
    state.scope = [];
    state.siteIds = null;
    await get();
    expect(state.scope).toEqual([]);
  });

  it('takes the age of a health from the database clock, never its own', async () => {
    // The database is an hour ahead of this process, and it stamped the healths.
    const dbNow = Date.now() + 60 * 60 * 1000;
    const at = (ageMs: number): string => new Date(dbNow - ageMs).toISOString();
    state.rows = [
      { ...row('Fresh', [st('CS-1')], { at: at(1000) }), nowMs: dbNow },
      { ...row('Old', [st('CS-2')], { at: at(DASHBOARD_HEALTH_MAX_AGE_MS + 1) }), nowMs: dbNow },
    ];
    const res = await get();
    const outdated = (res.json().sites as Array<{ siteName: string; outdated: boolean }>).map(
      (s) => [s.siteName, s.outdated],
    );
    expect(outdated).toEqual([
      ['Old', true],
      ['Fresh', false],
    ]);
  });

  it('answers the reply the stored snapshots make, through the response schema', async () => {
    state.rows = [
      { ...row('Alpha', [st('CS-1'), st('CS-2', 'refused_retrying')]), nowMs: Date.now() },
    ];
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.json().sites[0]).toMatchObject({
      siteName: 'Alpha',
      counts: { in_force: 1, waiting: 0, wrong: 1 },
      tones: ['wrong', 'in_force'],
      issueStationCount: 1,
    });
  });
});

describe('dashboardLoadManagementReply', () => {
  const replyNow = (rows: Parameters<typeof dashboardLoadManagementReply>[0]) =>
    dashboardLoadManagementReply(rows, Date.now());

  it('orders the sites worst first: over limit or capacity, red, yellow, green, by name', () => {
    const reply = replyNow([
      row('Green', [st('G-1')]),
      row('Yellow', [st('Y-1', 'waiting_for_reading')]),
      row('Bravo Red', [st('R-1', 'refused_retrying')]),
      row('Alpha Red', [st('R-2', 'offline_power_kept')]),
      row('Over', [st('O-1', 'over_limit')]),
      row('Capacity', [st('C-1')], { overCapacity: true }),
      row('Above', [st('A-1', 'above_limit')]),
    ]);
    expect(reply.sites.map((s) => s.siteName)).toEqual([
      'Above',
      'Capacity',
      'Over',
      'Alpha Red',
      'Bravo Red',
      'Yellow',
      'Green',
    ]);
    expect(reply.totals).toMatchObject({
      in_force: 2,
      waiting: 1,
      wrong: 4,
      stations: 7,
      sites: 7,
      sitesNeedingAttention: 5,
    });
  });

  it('counts a station with a waiting cause and a possible overload as red', () => {
    const reply = replyNow([row('Alpha', [st('A-1', 'waiting_for_reply', 'may_exceed_limit')])]);
    expect(reply.sites[0]?.counts).toEqual({
      in_force: 0,
      waiting: 0,
      wrong: 1,
      unchecked: 0,
    });
    expect(reply.needsAction.map((s) => s.stationId)).toEqual(['A-1']);
  });

  it('lists three issues per site, red first, and counts every one', () => {
    const reply = replyNow([
      row('Alpha', [
        st('CS-1', 'waiting_for_reading'),
        st('CS-2', 'waiting_for_reply'),
        st('CS-3', 'refused_retrying'),
        st('CS-4', 'waiting_for_reading'),
        st('CS-5'),
      ]),
    ]);
    const site = reply.sites[0];
    expect(site?.issues.map((s) => s.stationId)).toEqual(['CS-3', 'CS-2', 'CS-1']);
    expect(site?.issueStationCount).toBe(4);
    expect(site?.tones).toEqual(['wrong', 'waiting', 'waiting', 'waiting', 'in_force']);
  });

  it('lists the red stations most severe first, then by site and station, and caps them', () => {
    const reply = replyNow([
      row('Bravo', [st('CS-9', 'refused_retrying'), st('CS-10', 'refused_retrying')]),
      row('Alpha', [
        st('CS-5', 'offline_power_kept'),
        st('CS-7', 'over_limit'),
        st('CS-8', 'waiting_for_reply'),
      ]),
    ]);
    expect(reply.needsAction.map((s) => `${s.siteName} ${s.stationId}`)).toEqual([
      'Alpha CS-7',
      'Bravo CS-9',
      'Bravo CS-10',
      'Alpha CS-5',
    ]);
    const many = replyNow([
      row(
        'Big',
        Array.from({ length: DASHBOARD_MAX_NEEDS_ACTION + 5 }, (_, i) =>
          st(`CS-${String(i)}`, 'refused_retrying'),
        ),
      ),
    ]);
    expect(many.needsAction).toHaveLength(DASHBOARD_MAX_NEEDS_ACTION);
    expect(many.needsActionCount).toBe(DASHBOARD_MAX_NEEDS_ACTION + 5);
  });

  it('shows a site without a stored snapshot as having no stations yet', () => {
    const reply = replyNow([{ siteId: 'sit_new', siteName: 'New', limitHealth: null }]);
    expect(reply.sites[0]).toMatchObject({ at: null, stationCount: 0, drawKw: 0 });
    expect(reply.totals.sitesNotChecked).toBe(1);
  });

  it('marks a health load management stopped renewing as outdated, before the green sites', () => {
    const now = new Date('2026-12-11T12:00:00.000Z');
    const ago = (ms: number): string => new Date(now.getTime() - ms).toISOString();
    const reply = dashboardLoadManagementReply(
      [
        row('Alpha', [st('A-1')], { at: ago(DASHBOARD_HEALTH_MAX_AGE_MS) }),
        row('Bravo', [st('B-1')], { at: ago(DASHBOARD_HEALTH_MAX_AGE_MS + 1) }),
      ],
      now.getTime(),
    );
    expect(reply.sites.map((s) => [s.siteName, s.outdated])).toEqual([
      ['Bravo', true],
      ['Alpha', false],
    ]);
    expect(reply.totals.sitesNotChecked).toBe(1);
  });

  it('counts a station that held at a check too old by now as gray, never as green', () => {
    const now = Date.parse('2026-12-11T12:00:00.000Z');
    const old = new Date(now - DASHBOARD_HEALTH_MAX_AGE_MS - 1).toISOString();
    const reply = dashboardLoadManagementReply(
      [
        row('Old', [st('O-1'), st('O-2', 'waiting_for_reply'), st('O-3', 'refused_retrying')], {
          at: old,
        }),
        row('Fresh', [st('F-1')], { at: new Date(now).toISOString() }),
      ],
      now,
    );
    expect(reply.totals).toMatchObject({ in_force: 1, waiting: 1, wrong: 1, unchecked: 1 });
    const site = reply.sites.find((c) => c.siteName === 'Old');
    expect(site?.tones).toEqual(['wrong', 'waiting', 'unchecked']);
  });
});
