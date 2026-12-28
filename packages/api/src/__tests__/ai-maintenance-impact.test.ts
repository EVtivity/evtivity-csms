// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { proposedMaintenanceImpact } from '../services/ai/engine/maintenance-impact.js';

const HOUR = 3_600_000;
const inHours = (h: number) => new Date(Date.now() + h * HOUR).toISOString();

describe('what a maintenance write of the assistant meets', () => {
  let app: FastifyInstance;
  let reads: { url: string; authorization: string | undefined }[] = [];
  let event: Record<string, unknown> = {};
  let status = 200;

  beforeEach(async () => {
    reads = [];
    status = 200;
    event = {
      status: 'active',
      plannedStartAt: inHours(-1),
      plannedEndAt: inHours(1),
      affectedStationIds: ['sta_a'],
      activeSessionPolicy: 'stop_graceful',
    };
    app = Fastify();
    app.addHook('onRequest', (request, _reply, done) => {
      reads.push({ url: request.url, authorization: request.headers.authorization });
      done();
    });
    app.get('/v1/sites/:siteId/maintenance/events/:id', () => event);
    app.get('/v1/sites/:siteId/maintenance/station-preview', (_request, reply) =>
      reply.status(status).send([
        { id: 'sta_a', activeSessionCount: 2, upcomingReservationCount: 1 },
        { id: 'sta_b', activeSessionCount: 1, upcomingReservationCount: 4 },
      ]),
    );
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
  });

  const impact = (operationId: string, args: Record<string, unknown>) =>
    proposedMaintenanceImpact(app, 'Bearer t', operationId, { siteId: 'sit_a', ...args });
  const now = {
    eventType: 'immediate',
    plannedStartAt: inHours(0),
    plannedEndAt: inHours(2),
    activeSessionPolicy: 'stop_graceful',
  };

  it('counts every station when none is named, read as the caller', async () => {
    expect(await impact('createSiteMaintenanceEvent', now)).toEqual({
      sessions: 3,
      reservations: 5,
    });
    expect(reads.map((r) => r.authorization)).toEqual(['Bearer t']);
    expect(
      await impact('createSiteMaintenanceEvent', { ...now, affectedStationIds: null }),
    ).toEqual({ sessions: 3, reservations: 5 });
    expect(
      await impact('createSiteMaintenanceEvent', { ...now, affectedStationIds: ['sta_a'] }),
    ).toEqual({ sessions: 2, reservations: 1 });
  });

  it.each([
    ['a planned window', { eventType: 'one_off', plannedStartAt: inHours(1) }, 0],
    [
      'a planned window whose start has passed',
      { eventType: 'one_off', plannedStartAt: inHours(-1) },
      3,
    ],
    ['a window that lets sessions go on', { activeSessionPolicy: 'ignore' }, 0],
  ])('counts the sessions %s stops', async (_name, change, sessions) => {
    expect(await impact('createSiteMaintenanceEvent', { ...now, ...change })).toEqual({
      sessions,
      reservations: 5,
    });
  });

  it('counts new times and stations of a window, and only the stations that are new', async () => {
    const end = inHours(5);
    expect(await impact('updateSiteMaintenanceEvent', { id: 'mne_a', plannedEndAt: end })).toEqual({
      sessions: 0,
      reservations: 1,
    });
    const url = new URL(reads.at(-1)?.url ?? '', 'http://x');
    expect(url.searchParams.get('startAt')).toBe(event['plannedStartAt']);
    expect(url.searchParams.get('endAt')).toBe(end);
    const add = { id: 'mne_a', stationIds: ['sta_a', 'sta_b'] };
    expect(await impact('addMaintenanceStations', add)).toEqual({ sessions: 1, reservations: 4 });
    // A window of the whole site has every station already.
    event['affectedStationIds'] = null;
    expect(await impact('addMaintenanceStations', add)).toEqual({ sessions: 0, reservations: 0 });
  });

  it('counts nothing it cannot read, so that the write refuses, and leaves other writes alone', async () => {
    status = 404;
    expect(await impact('createSiteMaintenanceEvent', now)).toEqual({
      sessions: 0,
      reservations: 0,
    });
    reads = [];
    expect(await impact('cancelSiteMaintenanceEvent', { id: 'mne_a' })).toBeNull();
    expect(reads).toEqual([]);
  });
});
