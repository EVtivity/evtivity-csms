// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const h = vi.hoisted(() => {
  const state = { results: [] as unknown[][], index: 0, sets: [] as unknown[] };
  function chain(): Record<string, unknown> {
    const c: Record<string, unknown> = {};
    for (const m of ['select', 'from', 'where', 'orderBy', 'innerJoin', 'leftJoin', 'returning']) {
      c[m] = () => c;
    }
    c['set'] = (v: unknown) => {
      state.sets.push(v);
      return c;
    };
    let result: unknown[] | undefined;
    c['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
      if (result === undefined) {
        result = state.results[state.index] ?? [];
        state.index++;
      }
      return Promise.resolve(result).then(resolve, reject);
    };
    return c;
  }
  return {
    state,
    chain,
    createCircuit: vi.fn(),
    updateCircuit: vi.fn(),
    deleteCircuit: vi.fn(),
    assignStationCircuit: vi.fn(
      async (input: {
        stationDbId: string;
        circuitId: string | null;
      }): Promise<{
        id: string;
        stationId: string;
        before: string | null;
        after: string | null;
      } | null> => ({
        id: input.stationDbId,
        stationId: 'CS-1',
        before: null,
        after: input.circuitId,
      }),
    ),
    writeAudit: vi.fn(),
    markSitePlanStale: vi.fn(),
    getUserSiteIds: vi.fn(),
    readUnitLoadBudgets: vi.fn(),
  };
});

vi.mock('@evtivity/database', async () => ({
  readSiteCountry: vi.fn(async () => 'US'),
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  db: { select: vi.fn(() => h.chain()), update: vi.fn(() => h.chain()) },
  panels: {},
  circuits: {},
  chargingStations: {},
  connectors: {},
  evses: {},
  createCircuit: h.createCircuit,
  updateCircuit: h.updateCircuit,
  deleteCircuit: h.deleteCircuit,
  assignStationCircuit: h.assignStationCircuit,
  readUnitLoadBudgets: h.readUnitLoadBudgets,
  markSitePlanStale: h.markSitePlanStale,
  writeAudit: h.writeAudit,
  siteAuditLog: { name: 'site_audit_log' },
  stationAuditLog: { name: 'station_audit_log' },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  inArray: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn() }),
}));

vi.mock('../lib/site-access.js', () => ({ getUserSiteIds: h.getUserSiteIds }));
vi.mock('../middleware/rbac.js', () => ({
  authorize: () => async (request: { jwtVerify: () => Promise<void> }) => {
    await request.jwtVerify();
  },
}));

import { AppError } from '@evtivity/lib';
import { registerAuth } from '../plugins/auth.js';
import { frameworkClientError } from '../lib/framework-error.js';
import { circuitRoutes } from '../routes/circuits.js';

const SITE = 'sit_a';
const T = '2026-01-01T00:00:00.000Z';
const panel = { id: 'pnl_a', siteId: SITE, voltageV: 240, phases: 1 };
const circuitRow = {
  id: 'cir_a',
  panelId: 'pnl_a',
  name: 'Bay 1',
  breakerRatingAmps: 40,
  maxContinuousKw: '7.68',
  phaseConnections: null as string | null,
  voltageV: null as number | null,
  phaseRotation: null as string | null,
  sortOrder: 0,
  createdAt: T,
  updatedAt: T,
};

let app: FastifyInstance;
let auth: Record<string, string>;

beforeAll(async () => {
  app = Fastify();
  // The app's reply for a framework 4xx, so a refused request runs through the 400 schema.
  app.setErrorHandler((error: unknown, _request, reply) => {
    if (error instanceof AppError) {
      void reply.status(error.statusCode).send({ error: error.message, code: error.code });
      return;
    }
    const client = frameworkClientError(error);
    if (client != null) {
      void reply.status(client.status).send(client.body);
      return;
    }
    void reply.status(500).send({ error: 'Internal server error', code: 'INTERNAL_ERROR' });
  });
  await registerAuth(app);
  app.register(async (instance) => {
    circuitRoutes(instance);
  });
  await app.ready();
  auth = { authorization: `Bearer ${app.jwt.sign({ userId: 'usr_1', roleId: 'rol_1' })}` };
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  h.state.results = [];
  h.state.index = 0;
  h.state.sets = [];
  h.getUserSiteIds.mockResolvedValue(null);
  h.markSitePlanStale.mockResolvedValue(undefined);
  h.writeAudit.mockResolvedValue(undefined);
  h.readUnitLoadBudgets.mockResolvedValue([]);
});

function results(...r: unknown[][]): void {
  h.state.results = r;
  h.state.index = 0;
}

function send(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    headers: auth,
    ...(payload != null ? { payload: payload as Record<string, unknown> } : {}),
  });
}

const base = `/sites/${SITE}/panels/pnl_a/circuits`;

describe('POST circuits', () => {
  it('answers 404 outside the scope and for a panel of another site', async () => {
    h.getUserSiteIds.mockResolvedValue(['sit_other']);
    expect((await send('POST', base, { name: 'C', breakerRatingAmps: 20 })).statusCode).toBe(404);
    h.getUserSiteIds.mockResolvedValue(null);
    results([]);
    const res = await send('POST', base, { name: 'C', breakerRatingAmps: 20 });
    expect(res.statusCode).toBe(404);
    expect(res.json<{ code: string }>().code).toBe('PANEL_NOT_FOUND');
    expect(h.createCircuit).not.toHaveBeenCalled();
  });

  it('refuses a circuit voltage above the panel voltage', async () => {
    results([{ ...panel, voltageV: 120 }]);
    const res = await send('POST', base, { name: 'C', breakerRatingAmps: 20, voltageV: 240 });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: string }>().error).toContain('circuit voltage is allowed only');
  });

  it('creates a 120 V branch with its computed capacity', async () => {
    results([panel]);
    h.createCircuit.mockResolvedValue({ ...circuitRow, voltageV: 120, maxContinuousKw: '1.92' });
    const res = await send('POST', base, {
      name: 'C',
      breakerRatingAmps: 20,
      voltageV: 120,
      phaseConnections: 'L1',
      sortOrder: 2,
    });
    expect(res.statusCode).toBe(201);
    expect(h.createCircuit).toHaveBeenCalledWith(
      SITE,
      expect.objectContaining({
        panelId: 'pnl_a',
        voltageV: 120,
        phaseConnections: 'L1',
        sortOrder: 2,
        continuousLoadPercent: null,
      }),
      expect.anything(),
    );
    expect(res.json()).toMatchObject({ maxContinuousKw: 1.92, stationCount: 0 });
  });

  it('answers 500 CREATE_FAILED when the writer returns no row', async () => {
    results([panel]);
    h.createCircuit.mockResolvedValue(undefined);
    const res = await send('POST', base, { name: 'C', breakerRatingAmps: 20 });
    expect(res.statusCode).toBe(500);
    expect(res.json<{ code: string }>().code).toBe('CREATE_FAILED');
  });
});

describe('circuit phase rotation', () => {
  const threePhase = { ...panel, phases: 3, voltageV: 230 };
  const url = `${base}/cir_a`;

  it('stores a rotation on a circuit with three conductor phases', async () => {
    results([threePhase]);
    h.createCircuit.mockResolvedValue({ ...circuitRow, phaseRotation: 'TRS' });
    const res = await send('POST', base, {
      name: 'C',
      breakerRatingAmps: 32,
      phaseRotation: 'TRS',
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<{ phaseRotation: string }>().phaseRotation).toBe('TRS');
    expect(h.createCircuit).toHaveBeenCalledWith(
      SITE,
      expect.objectContaining({ phaseRotation: 'TRS' }),
      expect.anything(),
    );
  });

  it('refuses a rotation on a circuit with fewer than three phases', async () => {
    results([threePhase]);
    const create = await send('POST', base, {
      name: 'C',
      breakerRatingAmps: 32,
      phaseConnections: 'L1L2',
      phaseRotation: 'RST',
    });
    expect(create.statusCode).toBe(400);
    expect(create.json()).toMatchObject({ code: 'VALIDATION_ERROR', field: 'phaseRotation' });
    results([panel]);
    const single = await send('POST', base, {
      name: 'C',
      breakerRatingAmps: 32,
      phaseRotation: 'RST',
    });
    expect(single.statusCode).toBe(400);
    results([threePhase], [circuitRow]);
    const patch = await send('PATCH', url, { phaseConnections: 'L1', phaseRotation: 'RTS' });
    expect(patch.statusCode).toBe(400);
    expect(patch.json()).toMatchObject({ field: 'phaseRotation' });
    expect(h.createCircuit).not.toHaveBeenCalled();
    expect(h.updateCircuit).not.toHaveBeenCalled();
  });

  it('refuses a rotation the enum does not hold', async () => {
    results([threePhase]);
    const res = await send('POST', base, {
      name: 'C',
      breakerRatingAmps: 32,
      phaseRotation: 'RRR',
    });
    expect(res.statusCode).toBe(400);
    expect(h.createCircuit).not.toHaveBeenCalled();
  });

  it('clears a stored rotation on null and leaves the drop on fewer phases to the writer', async () => {
    const rotated = { ...circuitRow, phaseRotation: 'SRT' };
    results([threePhase], [rotated], [{ count: 0 }]);
    h.updateCircuit.mockResolvedValue({ ...circuitRow, phaseConnections: 'L2' });
    expect((await send('PATCH', url, { phaseConnections: 'L2' })).statusCode).toBe(200);
    const moved = h.updateCircuit.mock.calls[0]?.[0] as { set: Record<string, unknown> };
    expect(moved.set).toMatchObject({ phaseConnections: 'L2' });
    expect(moved.set).not.toHaveProperty('phaseRotation');

    results([threePhase], [rotated], [{ count: 0 }]);
    h.updateCircuit.mockResolvedValue(circuitRow);
    expect((await send('PATCH', url, { phaseRotation: null })).statusCode).toBe(200);
    const cleared = h.updateCircuit.mock.calls[1]?.[0] as { set: Record<string, unknown> };
    expect(cleared.set).toMatchObject({ phaseRotation: null });

    results([threePhase], [rotated], [{ count: 0 }]);
    h.updateCircuit.mockResolvedValue(rotated);
    expect((await send('PATCH', url, { name: 'Renamed' })).statusCode).toBe(200);
    const kept = h.updateCircuit.mock.calls[2]?.[0] as { set: Record<string, unknown> };
    expect(kept.set).not.toHaveProperty('phaseRotation');
  });
});

describe('GET circuits', () => {
  it('answers 404 outside the scope', async () => {
    h.getUserSiteIds.mockResolvedValue([]);
    const res = await send('GET', base);
    expect(res.statusCode).toBe(404);
    expect(res.json<{ code: string }>().code).toBe('SITE_NOT_FOUND');
  });

  it('answers 404 for a panel that is not at the site', async () => {
    results([]);
    const res = await send('GET', base);
    expect(res.statusCode).toBe(404);
    expect(res.json<{ code: string }>().code).toBe('PANEL_NOT_FOUND');
  });

  it('lists the circuits with numeric capacities', async () => {
    results([{ id: 'pnl_a' }], [{ ...circuitRow, stationCount: 3 }]);
    const res = await send('GET', base);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([
      expect.objectContaining({ id: 'cir_a', maxContinuousKw: 7.68, stationCount: 3 }),
    ]);
  });
});

describe('PATCH circuits', () => {
  const url = `${base}/cir_a`;

  it('answers 404 outside the scope, for an unknown panel and an unknown circuit', async () => {
    h.getUserSiteIds.mockResolvedValue(['sit_other']);
    expect((await send('PATCH', url, { name: 'X' })).statusCode).toBe(404);
    h.getUserSiteIds.mockResolvedValue(null);
    results([]);
    expect((await send('PATCH', url, { name: 'X' })).json<{ code: string }>().code).toBe(
      'CIRCUIT_NOT_FOUND',
    );
    results([panel], []);
    expect((await send('PATCH', url, { name: 'X' })).statusCode).toBe(404);
    expect(h.updateCircuit).not.toHaveBeenCalled();
  });

  it('refuses a circuit voltage on a three-phase panel', async () => {
    results([{ ...panel, phases: 3, voltageV: 277 }], [circuitRow]);
    const res = await send('PATCH', url, { voltageV: 120 });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ code: string }>().code).toBe('VALIDATION_ERROR');
  });

  it('recomputes the capacity from the stored values the body leaves out', async () => {
    results([panel], [{ ...circuitRow, voltageV: 120, phaseConnections: 'L1' }], [{ count: 2 }]);
    h.updateCircuit.mockResolvedValue({
      ...circuitRow,
      breakerRatingAmps: 30,
      maxContinuousKw: '2.88',
    });
    const res = await send('PATCH', url, { breakerRatingAmps: 30, name: 'New', sortOrder: 1 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ maxContinuousKw: 2.88, stationCount: 2 });
    const arg = h.updateCircuit.mock.calls[0]?.[0] as { set: Record<string, unknown> };
    // The tree writer computes the capacity from the stored row and the change.
    expect(arg.set).toMatchObject({ name: 'New', breakerRatingAmps: 30, sortOrder: 1 });
    expect(arg.set).not.toHaveProperty('maxContinuousKw');
    expect(arg.set).not.toHaveProperty('voltageV');
    expect(arg.set).not.toHaveProperty('phaseConnections');
  });

  it('puts the circuit back on the panel voltage and phases', async () => {
    results([panel], [{ ...circuitRow, voltageV: 120, phaseConnections: 'L1' }], []);
    h.updateCircuit.mockResolvedValue(circuitRow);
    const res = await send('PATCH', url, { voltageV: null, phaseConnections: null });
    expect(res.statusCode).toBe(200);
    // No count row: 0 stations.
    expect(res.json<{ stationCount: number }>().stationCount).toBe(0);
    const arg = h.updateCircuit.mock.calls[0]?.[0] as { set: Record<string, unknown> };
    expect(arg.set).toMatchObject({
      voltageV: null,
      phaseConnections: null,
    });
    expect(arg.set).not.toHaveProperty('maxContinuousKw');
  });

  it('writes no capacity for a rename and answers 404 when no row changed', async () => {
    results([panel], [circuitRow]);
    h.updateCircuit.mockResolvedValue(undefined);
    const res = await send('PATCH', url, { name: 'X' });
    expect(res.statusCode).toBe(404);
    const arg = h.updateCircuit.mock.calls[0]?.[0] as { set: Record<string, unknown> };
    expect(arg.set).not.toHaveProperty('maxContinuousKw');
  });
});

describe('DELETE circuits', () => {
  const url = `${base}/cir_a`;

  it('answers 404 outside the scope and for an unknown circuit', async () => {
    h.getUserSiteIds.mockResolvedValue(['sit_other']);
    expect((await send('DELETE', url)).statusCode).toBe(404);
    h.getUserSiteIds.mockResolvedValue(null);
    results([]);
    const res = await send('DELETE', url);
    expect(res.json<{ code: string }>().code).toBe('CIRCUIT_NOT_FOUND');
    expect(h.deleteCircuit).not.toHaveBeenCalled();
  });

  it('deletes the circuit through the writer', async () => {
    results([circuitRow]);
    const res = await send('DELETE', url);
    expect(res.statusCode).toBe(200);
    expect(h.deleteCircuit).toHaveBeenCalledWith(
      { siteId: SITE, circuit: circuitRow },
      expect.anything(),
    );
  });
});

describe('PATCH station circuit', () => {
  const url = `/sites/${SITE}/stations/sta_1/circuit`;
  const station = { id: 'sta_1', stationId: 'CS-1', siteId: SITE, circuitId: null };

  it('answers 404 outside the scope, for an unknown station and one of another site', async () => {
    h.getUserSiteIds.mockResolvedValue(['sit_other']);
    expect((await send('PATCH', url, { circuitId: 'cir_a' })).statusCode).toBe(404);
    h.getUserSiteIds.mockResolvedValue(null);
    results([]);
    expect((await send('PATCH', url, { circuitId: 'cir_a' })).statusCode).toBe(404);
    results([{ ...station, siteId: 'sit_other' }]);
    const res = await send('PATCH', url, { circuitId: 'cir_a' });
    expect(res.json<{ code: string }>().code).toBe('STATION_NOT_FOUND');
  });

  it('answers 400 VALIDATION_ERROR with the field details for an invalid body, not 500', async () => {
    const res = await send('PATCH', url, { circuitId: { id: 'cir_a' } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { circuitId: expect.any(String) as unknown },
    });
    expect(h.state.sets).toHaveLength(0);
  });

  it('answers 400 INVALID_CIRCUIT for a circuit outside the site', async () => {
    results([station], []);
    const res = await send('PATCH', url, { circuitId: 'cir_x' });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ code: string }>().code).toBe('INVALID_CIRCUIT');
    expect(h.state.sets).toHaveLength(0);
  });

  it('refuses an assignment past the panel effective capacity', async () => {
    results(
      [station],
      [
        {
          id: 'cir_a',
          panelId: 'pnl_a',
          panelMaxKw: '10',
          panelOversubRatio: '1.5',
          panelSiteId: SITE,
        },
      ],
      [{ id: 'cir_a' }],
      [{ id: 'sta_2' }],
      [
        { stationId: 'sta_1', evseDbId: 'evs_1', maxPowerKw: '11' },
        { stationId: 'sta_2', evseDbId: 'evs_2', maxPowerKw: '7' },
        { stationId: 'sta_2', evseDbId: 'evs_2', maxPowerKw: null },
      ],
    );
    const res = await send('PATCH', url, { circuitId: 'cir_a' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'Total connected capacity (18.0 kW) exceeds panel effective capacity (15.0 kW)',
      code: 'OVERSUBSCRIPTION_EXCEEDED',
      details: { connectedKw: 18, allowedKw: 15 },
    });
    expect(h.state.sets).toHaveLength(0);
  });

  it('counts the highest connector of each EVSE once, as the allocation does', async () => {
    // Two DC EVSEs with CCS and CHAdeMO each: 2 x 50 kW, not 4 x 50 kW.
    results(
      [station],
      [
        {
          id: 'cir_a',
          panelId: 'pnl_a',
          panelMaxKw: '100',
          panelOversubRatio: '1',
          panelSiteId: SITE,
        },
      ],
      [],
      [],
      [
        { stationId: 'sta_1', evseDbId: 'evs_1', maxPowerKw: '50' },
        { stationId: 'sta_1', evseDbId: 'evs_1', maxPowerKw: '50' },
        { stationId: 'sta_1', evseDbId: 'evs_2', maxPowerKw: '50' },
        { stationId: 'sta_1', evseDbId: 'evs_2', maxPowerKw: '25' },
      ],
      [{ id: 'sta_1', stationId: 'CS-1', circuitId: 'cir_a' }],
    );
    const res = await send('PATCH', url, { circuitId: 'cir_a' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-oversubscription-warning']).toBeUndefined();
    expect(h.assignStationCircuit).toHaveBeenCalledWith({
      siteId: SITE,
      stationDbId: 'sta_1',
      circuitId: 'cir_a',
    });
  });

  it('refuses when the per-EVSE sum passes the effective capacity', async () => {
    results(
      [station],
      [
        {
          id: 'cir_a',
          panelId: 'pnl_a',
          panelMaxKw: '40',
          panelOversubRatio: '1.2',
          panelSiteId: SITE,
        },
      ],
      [],
      [],
      [
        { stationId: 'sta_1', evseDbId: 'evs_1', maxPowerKw: '50' },
        { stationId: 'sta_1', evseDbId: 'evs_1', maxPowerKw: '22' },
      ],
    );
    const res = await send('PATCH', url, { circuitId: 'cir_a' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: 'Total connected capacity (50.0 kW) exceeds panel effective capacity (48.0 kW)',
      code: 'OVERSUBSCRIPTION_EXCEEDED',
      details: { connectedKw: 50, allowedKw: 48 },
    });
  });

  it('holds each Station Unit to its budget (issue 72)', async () => {
    const em4Rows = Array.from({ length: 16 }, (_, i) => ({
      stationId: 'sta_1',
      evseDbId: `evs_${String(i + 1)}`,
      unitId: `unt_${String(Math.floor(i / 2) + 1)}`,
      maxPowerKw: '22',
    }));
    const circuitRows = [
      {
        id: 'cir_a',
        panelId: 'pnl_a',
        panelMaxKw: '220.8',
        panelOversubRatio: '1',
        panelSiteId: SITE,
        panelVoltageV: 230,
        panelPhases: 3,
      },
    ];
    const panelCircuits = [{ id: 'cir_a', voltageV: null, phaseConnections: null }];

    results([station], circuitRows, panelCircuits, [], em4Rows);
    const refused = await send('PATCH', url, { circuitId: 'cir_a' });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({
      code: 'OVERSUBSCRIPTION_EXCEEDED',
      details: { connectedKw: 352, allowedKw: 220.8 },
    });

    h.readUnitLoadBudgets.mockResolvedValue(
      Array.from({ length: 8 }, (_, i) => ({
        unitId: `unt_${String(i + 1)}`,
        stationId: 'sta_1',
        kind: 'ac',
        maxCurrentA: 32,
        phases: 3,
        maxPowerKw: null,
      })),
    );
    results([station], circuitRows, panelCircuits, [], em4Rows, [
      { id: 'sta_1', stationId: 'CS-1', circuitId: 'cir_a' },
    ]);
    const res = await send('PATCH', url, { circuitId: 'cir_a' });
    expect(res.statusCode).toBe(200);
    expect(h.readUnitLoadBudgets).toHaveBeenCalledWith(['sta_1']);
  });

  it('assigns within the oversubscription with a warning header and audits the change', async () => {
    results(
      [station],
      [
        {
          id: 'cir_a',
          panelId: 'pnl_a',
          panelMaxKw: '10',
          panelOversubRatio: '2',
          panelSiteId: SITE,
        },
      ],
      [],
      [],
      [{ stationId: 'sta_1', evseDbId: 'evs_1', maxPowerKw: '12' }],
      [{ id: 'sta_1', stationId: 'CS-1', circuitId: 'cir_a' }],
    );
    const res = await send('PATCH', url, { circuitId: 'cir_a' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-oversubscription-warning']).toBe('true');
    expect(res.json()).toEqual({ id: 'sta_1', stationId: 'CS-1', circuitId: 'cir_a' });
    expect(h.assignStationCircuit).toHaveBeenCalledWith({
      siteId: SITE,
      stationDbId: 'sta_1',
      circuitId: 'cir_a',
    });
    expect(h.writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ idColumn: 'station_id' }),
      expect.objectContaining({
        entityId: 'sta_1',
        action: 'updated',
        before: { circuitId: null },
        after: { circuitId: 'cir_a' },
        notes: 'assigned to circuit',
      }),
      expect.anything(),
      expect.anything(),
    );
    expect(h.markSitePlanStale).toHaveBeenCalledWith(
      SITE,
      'station_circuit_changed',
      expect.anything(),
      { departureAwareOnly: true },
    );
  });

  it('answers 404 when the station moved before the write', async () => {
    results([station], []);
    h.assignStationCircuit.mockResolvedValueOnce(null);
    const res = await send('PATCH', url, { circuitId: null });
    expect(res.statusCode).toBe(404);
    expect(h.writeAudit).not.toHaveBeenCalled();
  });

  it('answers 409 when the tree writer refuses a Local Controller placement', async () => {
    results([station], []);
    h.assignStationCircuit.mockRejectedValueOnce(
      new AppError('Station CS-1 is not a member', 409, 'LOCAL_CONTROLLER_CIRCUIT_INVALID'),
    );
    const res = await send('PATCH', url, { circuitId: null });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'LOCAL_CONTROLLER_CIRCUIT_INVALID' });
    expect(h.writeAudit).not.toHaveBeenCalled();
  });
});
