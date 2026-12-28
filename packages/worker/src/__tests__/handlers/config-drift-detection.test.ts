// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import type { Logger } from 'pino';

// Drizzle chain mock: each builder call returns the chain; awaiting it pulls the
// next preset result off the queue. The handler issues queries in this order
// per template: templates SELECT (once at top), then per-template
// [targetStations SELECT, stationConfigurations SELECT].
let dbResults: unknown[][] = [];
let dbCallIndex = 0;
function setupDbResults(...results: unknown[][]): void {
  dbResults = results;
  dbCallIndex = 0;
}
function makeChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  const methods = ['select', 'from', 'where', 'innerJoin', 'leftJoin'];
  for (const m of methods) chain[m] = vi.fn(() => chain);
  let awaited = false;
  chain['then'] = (
    onFulfilled?: (v: unknown) => unknown,
    onRejected?: (r: unknown) => unknown,
  ): Promise<unknown> => {
    if (!awaited) {
      awaited = true;
      const result = dbResults[dbCallIndex] ?? [];
      dbCallIndex++;
      return Promise.resolve(result).then(onFulfilled, onRejected);
    }
    return Promise.resolve([]).then(onFulfilled, onRejected);
  };
  return chain;
}

vi.mock('@evtivity/database', () => ({
  db: {
    select: vi.fn(() => makeChain()),
  },
  chargingStations: {
    id: 'chargingStations.id',
    isOnline: 'chargingStations.isOnline',
    siteId: 'chargingStations.siteId',
    vendorId: 'chargingStations.vendorId',
    model: 'chargingStations.model',
  },
  configTemplates: {},
  configTemplateInForce: () => 'IN_FORCE',
  effectiveDataPlanSql: 'EFFECTIVE_DATA_PLAN',
  isOperatorStation: () => 'OPERATOR_STATION',
  stationConfigurations: {
    stationId: 'stationConfigurations.stationId',
  },
}));

const mockEq = vi.fn((col: unknown, val: unknown) => ({ eq: [col, val] }));
const mockAnd = vi.fn((...c: unknown[]) => ({ and: c }));
const mockInArray = vi.fn((col: unknown, vals: unknown) => ({ inArray: [col, vals] }));
vi.mock('drizzle-orm', () => ({
  eq: (...a: unknown[]) => mockEq(a[0], a[1]),
  and: (...a: unknown[]) => mockAnd(...a),
  inArray: (...a: unknown[]) => mockInArray(a[0], a[1]),
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({
    sql: [strings.join('?'), values],
  }),
}));

const mockPublish = vi.fn().mockResolvedValue(undefined);
vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: () => ({ publish: mockPublish }),
}));

// Identity columns of a reported value with no instance, EVSE, or connector
// (the row a template variable targets).
const TOP_LEVEL = {
  instance: null,
  evseId: null,
  connectorId: null,
  variableInstance: null,
  attributeType: 'Actual',
};

const log = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

// The module is imported after the mocks above are initialized. The first import loads the
// whole module graph, which under coverage on a busy machine took longer than one test's
// 5 s timeout, so it happens once here with its own timeout instead of inside the first test.
let mod: typeof import('../../handlers/config-drift-detection.js');
beforeAll(async () => {
  mod = await import('../../handlers/config-drift-detection.js');
}, 30_000);

describe('configDriftDetectionHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupDbResults();
    mockPublish.mockReset();
    mockPublish.mockResolvedValue(undefined);
  });

  it('does nothing when there are no templates', async () => {
    setupDbResults([]); // templates

    const { configDriftDetectionHandler } = mod;
    await configDriftDetectionHandler(log);

    expect(mockPublish).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
  });

  it('skips templates with no variables', async () => {
    setupDbResults([{ id: 'tpl_empty', variables: [], targetFilter: null }]);

    const { configDriftDetectionHandler } = mod;
    await configDriftDetectionHandler(log);

    // No target-station query issued for an empty-variable template.
    expect(mockPublish).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
  });

  it('skips a template whose filter matches no stations', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_1',
          variables: [{ component: 'AuthCtrlr', variable: 'Enabled', value: 'true' }],
          targetFilter: { siteId: 'site_x' },
        },
      ],
      [], // targetStations empty
    );

    const { configDriftDetectionHandler } = mod;
    await configDriftDetectionHandler(log);

    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('never targets conformance test stations unless the template is bound to one station', async () => {
    const variables = [{ component: 'AuthCtrlr', variable: 'Enabled', value: 'true' }];
    const { configDriftDetectionHandler } = mod;

    setupDbResults(
      [{ id: 'tpl_1', variables, stationId: null, targetFilter: { siteId: 'site_x' } }],
      [],
    );
    mockAnd.mockClear();
    await configDriftDetectionHandler(log);
    expect(mockAnd.mock.calls[0]).toContain('OPERATOR_STATION');

    setupDbResults([{ id: 'tpl_2', variables, stationId: 'sta_1', targetFilter: null }], []);
    mockAnd.mockClear();
    await configDriftDetectionHandler(log);
    expect(mockAnd.mock.calls[0]).not.toContain('OPERATOR_STATION');
  });

  it('emits config.driftDetected when a station value differs from the template', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_1',
          variables: [{ component: 'AuthCtrlr', variable: 'Enabled', value: 'true' }],
          targetFilter: null,
        },
      ],
      [{ id: 'sta_drift', siteId: 'sit_1' }], // targetStations
      [
        {
          stationId: 'sta_drift',
          ...TOP_LEVEL,
          component: 'AuthCtrlr',
          variable: 'Enabled',
          value: 'false',
        },
      ],
    );

    const { configDriftDetectionHandler } = mod;
    await configDriftDetectionHandler(log);

    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(mockPublish).toHaveBeenCalledWith(
      'csms_events',
      JSON.stringify({
        eventType: 'config.driftDetected',
        stationId: 'sta_drift',
        sessionId: null,
        siteId: 'sit_1',
      }),
    );
    expect(log.info).toHaveBeenCalledWith({ driftCount: 1 }, 'Configuration drift detected');
  });

  it('emits drift when the expected variable is entirely missing on the station', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_1',
          variables: [{ component: 'TxCtrlr', variable: 'TxStartPoint', value: 'EVConnected' }],
          targetFilter: null,
        },
      ],
      [{ id: 'sta_missing' }],
      [], // station has no configurations at all -> find() returns undefined
    );

    const { configDriftDetectionHandler } = mod;
    await configDriftDetectionHandler(log);

    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(mockPublish).toHaveBeenCalledWith(
      'csms_events',
      expect.stringContaining('"stationId":"sta_missing"'),
    );
  });

  it('does not count a 2.1-only variable an OCPP 2.0.1 station never reported as drift', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_1',
          variables: [{ component: 'TxCtrlr', variable: 'ResumptionTimeout', value: '60' }],
          targetFilter: null,
        },
      ],
      [{ id: 'sta_201', ocppProtocol: 'ocpp2.0.1' }],
      [],
    );

    const { configDriftDetectionHandler } = mod;
    await configDriftDetectionHandler(log);

    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('counts an OCPP 2.0.1 variable a 2.0.1 station never reported as drift', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_1',
          variables: [{ component: 'TxCtrlr', variable: 'TxStartPoint', value: 'EVConnected' }],
          targetFilter: null,
        },
      ],
      [{ id: 'sta_201', ocppProtocol: 'ocpp2.0.1' }],
      [],
    );

    const { configDriftDetectionHandler } = mod;
    await configDriftDetectionHandler(log);

    expect(mockPublish).toHaveBeenCalledTimes(1);
  });

  it('does not emit drift when all station values match', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_1',
          variables: [
            { component: 'AuthCtrlr', variable: 'Enabled', value: 'true' },
            { component: 'TxCtrlr', variable: 'TxStartPoint', value: 'EVConnected' },
          ],
          targetFilter: null,
        },
      ],
      [{ id: 'sta_ok' }],
      [
        {
          stationId: 'sta_ok',
          ...TOP_LEVEL,
          component: 'AuthCtrlr',
          variable: 'Enabled',
          value: 'true',
        },
        {
          stationId: 'sta_ok',
          ...TOP_LEVEL,
          component: 'TxCtrlr',
          variable: 'TxStartPoint',
          value: 'EVConnected',
        },
      ],
    );

    const { configDriftDetectionHandler } = mod;
    await configDriftDetectionHandler(log);

    expect(mockPublish).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalled();
  });

  it('emits at most one drift event per station even with multiple mismatches (break)', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_1',
          variables: [
            { component: 'AuthCtrlr', variable: 'Enabled', value: 'true' },
            { component: 'TxCtrlr', variable: 'TxStartPoint', value: 'EVConnected' },
          ],
          targetFilter: null,
        },
      ],
      [{ id: 'sta_two_drift' }],
      [
        {
          stationId: 'sta_two_drift',
          ...TOP_LEVEL,
          component: 'AuthCtrlr',
          variable: 'Enabled',
          value: 'false',
        },
        {
          stationId: 'sta_two_drift',
          ...TOP_LEVEL,
          component: 'TxCtrlr',
          variable: 'TxStartPoint',
          value: 'Authorized',
        },
      ],
    );

    const { configDriftDetectionHandler } = mod;
    await configDriftDetectionHandler(log);

    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith({ driftCount: 1 }, 'Configuration drift detected');
  });

  it('groups configurations by station and emits drift only for the drifting station', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_1',
          variables: [{ component: 'AuthCtrlr', variable: 'Enabled', value: 'true' }],
          targetFilter: null,
        },
      ],
      [{ id: 'sta_ok' }, { id: 'sta_bad' }],
      [
        {
          stationId: 'sta_ok',
          ...TOP_LEVEL,
          component: 'AuthCtrlr',
          variable: 'Enabled',
          value: 'true',
        },
        {
          stationId: 'sta_bad',
          ...TOP_LEVEL,
          component: 'AuthCtrlr',
          variable: 'Enabled',
          value: 'false',
        },
      ],
    );

    const { configDriftDetectionHandler } = mod;
    await configDriftDetectionHandler(log);

    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(mockPublish).toHaveBeenCalledWith(
      'csms_events',
      expect.stringContaining('"stationId":"sta_bad"'),
    );
  });

  it('applies siteId, vendorId, and model filter conditions when present', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_filtered',
          variables: [{ component: 'AuthCtrlr', variable: 'Enabled', value: 'true' }],
          targetFilter: { siteId: 'site_1', vendorId: 'ven_1', model: 'ModelX' },
        },
      ],
      [], // no stations -> short-circuit, we only care about the filter build
    );

    const { configDriftDetectionHandler } = mod;
    await configDriftDetectionHandler(log);

    // isOnline + siteId + vendorId + model = 4 eq conditions for this template.
    expect(mockEq).toHaveBeenCalledWith('chargingStations.isOnline', true);
    expect(mockEq).toHaveBeenCalledWith('chargingStations.siteId', 'site_1');
    expect(mockEq).toHaveBeenCalledWith('chargingStations.vendorId', 'ven_1');
    expect(mockEq).toHaveBeenCalledWith('chargingStations.model', 'ModelX');
    expect(mockInArray).not.toHaveBeenCalled();
  });

  it('matches the data plan filter on the effective plan', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_plan',
          variables: [{ component: 'AuthCtrlr', variable: 'Enabled', value: 'true' }],
          targetFilter: { dataPlan: 'cellular' },
        },
      ],
      [],
    );
    await mod.configDriftDetectionHandler(log);
    const conditions = mockAnd.mock.calls[0] ?? [];
    expect(conditions).toContainEqual({ sql: ['? = ?', ['EFFECTIVE_DATA_PLAN', 'cellular']] });
  });

  it('never counts a boot-owned template variable as drift', async () => {
    setupDbResults([
      {
        id: 'tpl_old',
        ocppVersion: '1.6',
        variables: [{ component: '', variable: 'HeartbeatInterval', value: '300' }],
        targetFilter: null,
      },
    ]);
    await mod.configDriftDetectionHandler(log);
    // Only the templates query ran: the template has nothing left to compare.
    expect(dbCallIndex).toBe(1);
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it('applies the stationId filter condition', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_station_filter',
          variables: [{ component: 'AuthCtrlr', variable: 'Enabled', value: 'true' }],
          stationId: null,
          targetFilter: { stationId: 'st_7' },
        },
      ],
      [],
    );

    await mod.configDriftDetectionHandler(log);

    expect(mockEq).toHaveBeenCalledWith('chargingStations.id', 'st_7');
  });

  it('matches a template bound to a station only against that station', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_bound',
          variables: [{ component: 'AuthCtrlr', variable: 'Enabled', value: 'true' }],
          stationId: 'st_bound',
          // A bound template's filter never widens its reach.
          targetFilter: null,
        },
      ],
      [],
    );

    await mod.configDriftDetectionHandler(log);

    expect(mockEq).toHaveBeenCalledWith('chargingStations.id', 'st_bound');
    expect(mockEq).not.toHaveBeenCalledWith('chargingStations.siteId', expect.anything());
  });

  it('continues to the next template when SSE publish fails (best-effort)', async () => {
    mockPublish.mockRejectedValueOnce(new Error('redis down'));
    setupDbResults(
      [
        {
          id: 'tpl_1',
          variables: [{ component: 'AuthCtrlr', variable: 'Enabled', value: 'true' }],
          targetFilter: null,
        },
      ],
      [{ id: 'sta_drift' }],
      [
        {
          stationId: 'sta_drift',
          ...TOP_LEVEL,
          component: 'AuthCtrlr',
          variable: 'Enabled',
          value: 'false',
        },
      ],
    );

    const { configDriftDetectionHandler } = mod;
    await expect(configDriftDetectionHandler(log)).resolves.toBeUndefined();

    // driftCount still incremented despite the publish failure.
    expect(log.info).toHaveBeenCalledWith({ driftCount: 1 }, 'Configuration drift detected');
  });

  it('compares only the row the template sets, not other instances or EVSEs', async () => {
    setupDbResults(
      [
        {
          id: 'tpl_1',
          variables: [{ component: 'TxCtrlr', variable: 'EVConnectionTimeOut', value: '60' }],
          targetFilter: null,
        },
      ],
      [{ id: 'sta_other_rows' }],
      [
        // Same component and variable, but an EVSE-level row, a variable
        // instance, and a MaxSet attribute: none is the value the template sets.
        {
          stationId: 'sta_other_rows',
          ...TOP_LEVEL,
          evseId: 1,
          component: 'TxCtrlr',
          variable: 'EVConnectionTimeOut',
          value: '60',
        },
        {
          stationId: 'sta_other_rows',
          ...TOP_LEVEL,
          variableInstance: 'Other',
          component: 'TxCtrlr',
          variable: 'EVConnectionTimeOut',
          value: '60',
        },
        {
          stationId: 'sta_other_rows',
          ...TOP_LEVEL,
          attributeType: 'MaxSet',
          component: 'TxCtrlr',
          variable: 'EVConnectionTimeOut',
          value: '60',
        },
      ],
    );

    const { configDriftDetectionHandler } = mod;
    await configDriftDetectionHandler(log);

    expect(log.info).toHaveBeenCalledWith({ driftCount: 1 }, 'Configuration drift detected');
  });
});
