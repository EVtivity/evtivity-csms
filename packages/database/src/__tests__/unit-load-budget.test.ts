// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { state, writeAuditMock } = vi.hoisted(() => ({
  state: {
    results: [] as unknown[][],
    index: 0,
    /** The connector values of the EVSEs of the unit, one row per connector. */
    ratings: [] as Array<Record<string, unknown>>,
    ops: [] as Array<{ op: string; table: unknown; calls: Array<[string, unknown[]]> }>,
  },
  writeAuditMock: vi.fn(),
}));

function chainFor(op: string, table: unknown): Record<string, unknown> {
  const entry = { op, table, calls: [] as Array<[string, unknown[]]> };
  state.ops.push(entry);
  const chain: Record<string, unknown> = {};
  for (const m of [
    'from',
    'where',
    'set',
    'values',
    'returning',
    'innerJoin',
    'for',
    'onConflictDoUpdate',
    'limit',
    'orderBy',
  ]) {
    chain[m] = vi.fn((...args: unknown[]) => {
      entry.calls.push([m, args]);
      if (m === 'from') entry.table = args[0];
      return chain;
    });
  }
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    // The locked EVSEs of the unit, then the values of their connectors.
    if (entry.table === evses && entry.calls.some(([m]) => m === 'for')) {
      return Promise.resolve(state.ratings.map((_, i) => ({ id: `evs_${String(i)}` }))).then(
        resolve,
        reject,
      );
    }
    if (state.ops.at(-2)?.table === evses && state.ops.at(-2)?.calls.some(([m]) => m === 'for')) {
      if (state.ratings.length > 0) return Promise.resolve(state.ratings).then(resolve, reject);
    }
    const r = state.results[state.index] ?? [];
    state.index++;
    return Promise.resolve(r).then(resolve, reject);
  };
  return chain;
}

vi.mock('../config.js', () => {
  const db: Record<string, unknown> = {
    select: vi.fn(() => chainFor('select', null)),
    insert: vi.fn((t: unknown) => chainFor('insert', t)),
    update: vi.fn((t: unknown) => chainFor('update', t)),
    delete: vi.fn((t: unknown) => chainFor('delete', t)),
  };
  db['transaction'] = vi.fn((work: (tx: unknown) => Promise<unknown>) => work(db));
  return { db };
});

vi.mock('../lib/audit.js', () => ({ writeAudit: writeAuditMock }));

import { clearUnitLoadBudget, setUnitLoadBudget } from '../lib/load-management-unit-budgets.js';
import { LoadTreeValidationError } from '../lib/load-management-tree.js';
import { evses } from '../schema/assets.js';
import { stationUnitLoadBudgets } from '../schema/load-management.js';

const SITE = 'sit_1';
const STATION = 'sta_1';
const UNIT = 'unt_1';
const CTX = { actor: 'operator' as const, actorUserId: 'usr_1' };
const INPUT = { siteId: SITE, stationId: STATION, unitId: UNIT };

const type2 = (evseId: string) => ({ evseId, connectorType: 'Type2', maxPowerKw: '22' });
const ccs = (evseId: string) => ({ evseId, connectorType: 'CCS2', maxPowerKw: '150' });

const acRow = (over: Record<string, unknown> = {}) => ({
  unitId: UNIT,
  stationId: STATION,
  kind: 'ac',
  maxCurrentA: '32.0',
  phases: 3,
  maxPowerKw: null,
  continuousLoadPercent: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...over,
});

beforeEach(() => {
  state.results = [];
  state.index = 0;
  state.ops = [];
  state.ratings = [];
  writeAuditMock.mockReset();
});

describe('setUnitLoadBudget', () => {
  it('names the EVSEs whose connectors lack the value the budget counts', async () => {
    const rated = (evseNumber: number, kw: string | null, amps: number | null) => ({
      evseNumber,
      maxPowerKw: kw,
      maxCurrentAmps: amps,
    });
    const set = async (kind: 'ac' | 'dc', ratings: Array<Record<string, unknown>>) => {
      state.index = 0;
      state.ops = [];
      state.ratings = ratings;
      state.results = [
        [],
        [{ circuitId: 'cir_1' }],
        [{ name: 'Box 1' }],
        [],
        [],
        [{ country: 'US' }],
        [acRow()],
        [acRow()],
      ];
      return setUnitLoadBudget(
        {
          ...INPUT,
          budget: kind === 'ac' ? { kind, maxCurrentA: 32, phases: 3 } : { kind, maxPowerKw: 50 },
        },
        CTX,
      );
    };
    const values = [
      rated(3, null, null),
      rated(1, '0', null),
      rated(2, '22', null),
      rated(2, null, 32),
      rated(4, null, 32),
      rated(1, null, null),
    ];
    expect(await set('ac', values)).toEqual({
      ok: false,
      reason: 'rating_missing',
      evseNumbers: [1, 3],
    });
    expect(state.ops.some((o) => o.op === 'insert')).toBe(false);
    // The current of a connector says nothing about a rating in kW.
    expect(await set('dc', values)).toMatchObject({ evseNumbers: [1, 2, 3, 4] });
    expect(await set('ac', [rated(1, '22', null), rated(2, null, 32)])).toMatchObject({ ok: true });
    // A change of a connector value waits for the EVSE rows.
    const lock = state.ops.find((o) => o.table === evses && o.calls.some(([m]) => m === 'for'));
    expect(lock?.calls.find(([m]) => m === 'for')?.[1]).toEqual(['no key update']);
  });

  it('stores an AC budget with the circuit phases and audits it', async () => {
    state.results = [
      [],
      [{ circuitId: 'cir_1' }],
      [{ name: 'Box 1' }],
      [type2('evs_1'), type2('evs_2')],
      [],
      [{ country: 'US' }],
      [{ phaseConnections: null, panelPhases: 3 }],
      [acRow()],
    ];
    const result = await setUnitLoadBudget(
      { ...INPUT, budget: { kind: 'ac', maxCurrentA: 32 } },
      CTX,
    );
    expect(result).toEqual({
      ok: true,
      changed: true,
      budget: {
        unitId: UNIT,
        stationId: STATION,
        kind: 'ac',
        maxCurrentA: 32,
        phases: 3,
        maxPowerKw: null,
        continuousLoadPercent: null,
      },
    });
    const insert = state.ops.find((o) => o.op === 'insert');
    expect(insert?.table).toBe(stationUnitLoadBudgets);
    const values = insert?.calls.find(([m]) => m === 'values')?.[1][0];
    expect(values).toMatchObject({
      kind: 'ac',
      maxCurrentA: '32.0',
      phases: 3,
      maxPowerKw: null,
      continuousLoadPercent: null,
    });
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    const audit = writeAuditMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(audit).toMatchObject({
      entityId: SITE,
      action: 'load_management_changed',
      before: { unitBudget: null },
      notes: 'unit load budget set: Box 1',
    });
  });

  it('stores and audits a box rated for continuous load as a change', async () => {
    state.results = [
      [],
      [{ circuitId: 'cir_1' }],
      [{ name: 'Box 1' }],
      [type2('evs_1'), type2('evs_2')],
      [acRow()],
      [{ country: 'US' }],
      [acRow({ continuousLoadPercent: 100 })],
    ];
    const result = await setUnitLoadBudget(
      { ...INPUT, budget: { kind: 'ac', maxCurrentA: 32, phases: 3, continuousLoadPercent: 100 } },
      CTX,
    );
    expect(result).toMatchObject({
      ok: true,
      changed: true,
      budget: { continuousLoadPercent: 100 },
    });
    const insert = state.ops.find((o) => o.op === 'insert');
    const values = insert?.calls.find(([m]) => m === 'values')?.[1][0];
    expect(values).toMatchObject({ continuousLoadPercent: 100 });
    const audit = writeAuditMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(audit).toMatchObject({
      before: { unitBudget: { continuousLoadPercent: null } },
      after: { unitBudget: { continuousLoadPercent: 100 } },
    });
  });

  it('takes one phase on a single-phase circuit', async () => {
    state.results = [
      [],
      [{ circuitId: 'cir_1' }],
      [{ name: 'Box 1' }],
      [type2('evs_1')],
      [],
      [{ country: 'US' }],
      [{ phaseConnections: 'L1', panelPhases: 3 }],
      [acRow({ phases: 1 })],
    ];
    await setUnitLoadBudget({ ...INPUT, budget: { kind: 'ac', maxCurrentA: 32 } }, CTX);
    const values = state.ops
      .find((o) => o.op === 'insert')
      ?.calls.find(([m]) => m === 'values')?.[1][0] as Record<string, unknown>;
    expect(values['phases']).toBe(1);
  });

  it('refuses a unit whose EVSEs mix AC and DC', async () => {
    state.results = [
      [],
      [{ circuitId: null }],
      [{ name: 'Box 1' }],
      [type2('evs_1'), ccs('evs_2')],
    ];
    const result = await setUnitLoadBudget(
      { ...INPUT, budget: { kind: 'dc', maxPowerKw: 50 } },
      CTX,
    );
    expect(result).toEqual({ ok: false, reason: 'mixed_unit' });
    expect(state.ops.some((o) => o.op === 'insert')).toBe(false);
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('refuses an EVSE holding both kinds as a mixed unit', async () => {
    state.results = [
      [],
      [{ circuitId: null }],
      [{ name: 'Box 1' }],
      [type2('evs_1'), ccs('evs_1')],
    ];
    const result = await setUnitLoadBudget(
      { ...INPUT, budget: { kind: 'ac', maxCurrentA: 32, phases: 3 } },
      CTX,
    );
    expect(result).toEqual({ ok: false, reason: 'mixed_unit' });
  });

  it('refuses a budget of the other kind', async () => {
    state.results = [[], [{ circuitId: null }], [{ name: 'Box 1' }], [ccs('evs_1')]];
    const result = await setUnitLoadBudget(
      { ...INPUT, budget: { kind: 'ac', maxCurrentA: 32, phases: 3 } },
      CTX,
    );
    expect(result).toEqual({ ok: false, reason: 'kind_mismatch' });
  });

  it('answers a station of another site and a unit of another station', async () => {
    state.results = [[], []];
    expect(
      await setUnitLoadBudget({ ...INPUT, budget: { kind: 'dc', maxPowerKw: 50 } }, CTX),
    ).toEqual({ ok: false, reason: 'station_not_found' });
    state.results = [[], [{ circuitId: null }], []];
    state.index = 0;
    expect(
      await setUnitLoadBudget({ ...INPUT, budget: { kind: 'dc', maxPowerKw: 50 } }, CTX),
    ).toEqual({ ok: false, reason: 'unit_not_found' });
  });

  it('asks for the phases of a station on no circuit', async () => {
    state.results = [[], [{ circuitId: null }], [{ name: 'Box 1' }], [type2('evs_1')]];
    await expect(
      setUnitLoadBudget({ ...INPUT, budget: { kind: 'ac', maxCurrentA: 32 } }, CTX),
    ).rejects.toBeInstanceOf(LoadTreeValidationError);
  });

  it('refuses an AC fuse whose 80 percent stays below 6 A', async () => {
    const refused = (
      maxCurrentA: number,
      continuousLoadPercent: number | null,
      country: string,
    ) => {
      state.results = [
        [],
        [{ circuitId: 'cir_1' }],
        [{ name: 'Box 1' }],
        [type2('evs_1')],
        [],
        [{ country }],
      ];
      state.index = 0;
      return setUnitLoadBudget(
        { ...INPUT, budget: { kind: 'ac', maxCurrentA, phases: 3, continuousLoadPercent } },
        CTX,
      ).catch((err: unknown) => err);
    };
    // The refusal names the lowest Fuse Rating in the words of the form, in every language.
    for (const [amps, percent, country, values] of [
      [7.4, null, 'US', { minimumA: 7.5, percent: 80 }],
      [7.4, null, 'DE', { minimumA: 7.5, percent: 100 }],
      [10, 50, 'US', { minimumA: 12, percent: 50 }],
    ] as const) {
      const err = await refused(amps, percent, country);
      expect(err).toBeInstanceOf(LoadTreeValidationError);
      expect(err).toMatchObject({
        field: 'maxCurrentA',
        refusal: { code: 'UNIT_LOAD_BUDGET_TOO_LOW', values },
      });
      expect((err as Error).message).toContain('Fuse Rating');
    }
  });

  it('writes no audit row for the same budget', async () => {
    state.results = [
      [],
      [{ circuitId: null }],
      [{ name: 'Box 1' }],
      [type2('evs_1')],
      [acRow()],
      [{ country: 'US' }],
      [acRow()],
    ];
    const result = await setUnitLoadBudget(
      { ...INPUT, budget: { kind: 'ac', maxCurrentA: 32, phases: 3 } },
      CTX,
    );
    expect(result).toMatchObject({ ok: true, changed: false });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  describe('a change of single fields', () => {
    const change = async (
      stored: Record<string, unknown> | null,
      budget: Parameters<typeof setUnitLoadBudget>[0]['budget'],
      connectors: unknown[] = [],
    ) => {
      state.ops = [];
      state.index = 0;
      state.results = [
        [],
        [{ circuitId: 'cir_1' }],
        [{ name: 'Box 1' }],
        connectors,
        stored == null ? [] : [stored],
        // The country, then the phases of the circuit: read for an AC budget.
        [{ country: 'DE' }],
        [{ phaseConnections: null, panelPhases: 3 }],
        [acRow()],
        [acRow()],
      ];
      const result = await setUnitLoadBudget({ ...INPUT, budget }, CTX).catch(
        (err: unknown) => err,
      );
      const written = state.ops
        .find((o) => o.op === 'insert')
        ?.calls.find(([m]) => m === 'values')?.[1][0];
      return { result, written };
    };
    const stored = acRow({ maxCurrentA: '20.0', phases: 1, continuousLoadPercent: 60 });
    const whole = { kind: 'ac', maxCurrentA: '20.0', phases: 1, continuousLoadPercent: 60 };

    it('keeps every field it does not name, so no limit rises with it', async () => {
      expect((await change(stored, { maxCurrentA: 16 })).written).toMatchObject({
        ...whole,
        maxCurrentA: '16.0',
      });
      expect((await change(stored, { continuousLoadPercent: 80 })).written).toMatchObject({
        ...whole,
        continuousLoadPercent: 80,
      });
      expect((await change(stored, { phases: 3 })).written).toMatchObject({ ...whole, phases: 3 });
      expect((await change(stored, {})).written).toMatchObject(whole);
      // Null asks for the default: the circuit phases, the percent of the country.
      expect(
        (await change(stored, { phases: null, continuousLoadPercent: null })).written,
      ).toMatchObject({ ...whole, phases: 3, continuousLoadPercent: null });
    });

    it('checks the whole budget that results', async () => {
      // 8 A at the stored 60 percent leaves less than 6 A.
      const low = await change(stored, { maxCurrentA: 8 });
      expect(low.result).toMatchObject({
        refusal: { code: 'UNIT_LOAD_BUDGET_TOO_LOW', values: { minimumA: 10, percent: 60 } },
      });
      expect(low.written).toBeUndefined();
      const percent = await change(acRow({ maxCurrentA: '10.0', continuousLoadPercent: 100 }), {
        continuousLoadPercent: 50,
      });
      expect(percent.result).toMatchObject({ field: 'maxCurrentA' });
      expect(percent.written).toBeUndefined();
    });

    it('makes no budget from a part of one, and mixes no kinds', async () => {
      const dc = acRow({ kind: 'dc', maxCurrentA: null, phases: null, maxPowerKw: '50.00' });
      for (const [row, budget, field] of [
        [null, { continuousLoadPercent: 80 }, 'kind'],
        [null, { maxCurrentA: 32 }, 'kind'],
        [null, { kind: 'ac' }, 'maxCurrentA'],
        [null, { kind: 'dc' }, 'maxPowerKw'],
        [dc, { maxCurrentA: 32 }, 'maxCurrentA'],
        [dc, { phases: 3 }, 'phases'],
        [dc, { kind: 'ac' }, 'maxCurrentA'],
        [stored, { maxPowerKw: 50 }, 'maxPowerKw'],
        [stored, { kind: 'dc' }, 'maxPowerKw'],
      ] as const) {
        const { result, written } = await change(row, budget);
        expect(result, JSON.stringify(budget)).toBeInstanceOf(LoadTreeValidationError);
        expect(result).toMatchObject({ field });
        expect(written).toBeUndefined();
      }
    });

    it('refuses a change of a budget whose connectors are of the other kind now', async () => {
      const { result, written } = await change(stored, { continuousLoadPercent: 80 }, [
        ccs('evs_1'),
      ]);
      expect(result).toEqual({ ok: false, reason: 'kind_mismatch' });
      expect(written).toBeUndefined();
    });
  });

  it('accepts a unit with no typed connector', async () => {
    state.results = [
      [],
      [{ circuitId: null }],
      [{ name: 'Box 1' }],
      [],
      [],
      [{ ...acRow(), kind: 'dc', maxCurrentA: null, phases: null, maxPowerKw: '50.00' }],
    ];
    const result = await setUnitLoadBudget(
      { ...INPUT, budget: { kind: 'dc', maxPowerKw: 50 } },
      CTX,
    );
    expect(result).toMatchObject({ ok: true, budget: { kind: 'dc', maxPowerKw: 50 } });
  });
  describe('the first budget of a station balanced per EVSE', () => {
    const evseStation = (method: string | null) => ({
      circuitId: 'cir_1',
      stationOcppId: 'CS-1',
      loadLimitMethod: method,
      loadBalancingMode: 'evse',
    });
    const methodUpdate = () =>
      state.ops.find(
        (o) =>
          o.op === 'update' &&
          o.calls.some(([m, args]) => m === 'set' && 'loadLimitMethod' in (args[0] as object)),
      );

    it('sets EVSE Default Limits level 1 on the Whole-Station Limit and audits it', async () => {
      for (const method of [null, 'station_max']) {
        state.results = [
          [{ appliedAllocations: [], nowMs: 1000 }],
          [evseStation(method)],
          [{ name: 'Box 1' }],
          [type2('evs_1')],
          [{ country: 'US' }],
          [],
          [],
          [],
          [],
          [],
          [acRow()],
        ];
        state.index = 0;
        state.ops = [];
        writeAuditMock.mockReset();
        const result = await setUnitLoadBudget(
          { ...INPUT, budget: { kind: 'ac', maxCurrentA: 32, phases: 3 } },
          CTX,
        );
        expect(result).toMatchObject({
          ok: true,
          loadLimitMethod: { before: method, after: 'evse_defaults_l1' },
        });
        const set = methodUpdate()?.calls.find(([m]) => m === 'set')?.[1][0];
        expect(set).toMatchObject({ loadLimitMethod: 'evse_defaults_l1' });
        const audit = writeAuditMock.mock.calls[0]?.[1] as Record<string, unknown>;
        expect(audit).toMatchObject({
          before: { loadLimitMethod: method },
          after: { loadLimitMethod: 'evse_defaults_l1' },
        });
      }
    });

    it('refuses while the station charges and writes nothing', async () => {
      state.results = [
        [],
        [evseStation(null)],
        [{ name: 'Box 1' }],
        [type2('evs_1')],
        [{ country: 'US' }],
        [],
        [],
        [{ id: 'ses_1' }],
      ];
      const result = await setUnitLoadBudget(
        { ...INPUT, budget: { kind: 'ac', maxCurrentA: 32, phases: 3 } },
        CTX,
      );
      expect(result).toEqual({ ok: false, reason: 'active_session' });
      expect(state.ops.some((o) => o.op === 'insert' || o.op === 'update')).toBe(false);
    });

    it('changes no method once the station has a budget, or on EVSE Default Limits', async () => {
      state.results = [
        [],
        [evseStation(null)],
        [{ name: 'Box 1' }],
        [type2('evs_1')],
        [{ country: 'US' }],
        [],
        [{ unitId: 'unt_2' }],
        [acRow()],
      ];
      const second = await setUnitLoadBudget(
        { ...INPUT, budget: { kind: 'ac', maxCurrentA: 32, phases: 3 } },
        CTX,
      );
      expect(second).not.toHaveProperty('loadLimitMethod');
      expect(methodUpdate()).toBeUndefined();
      state.results = [
        [],
        [evseStation('evse_defaults_l0')],
        [{ name: 'Box 1' }],
        [type2('evs_1')],
        [{ country: 'US' }],
        [],
        [acRow()],
      ];
      state.index = 0;
      state.ops = [];
      const defaults = await setUnitLoadBudget(
        { ...INPUT, budget: { kind: 'ac', maxCurrentA: 32, phases: 3 } },
        CTX,
      );
      expect(defaults).not.toHaveProperty('loadLimitMethod');
      expect(methodUpdate()).toBeUndefined();
    });
  });
});

describe('clearUnitLoadBudget', () => {
  it('removes the budget and audits it', async () => {
    state.results = [[{ circuitId: null }], [{ name: 'Box 1' }], [acRow()]];
    expect(await clearUnitLoadBudget(INPUT, CTX)).toEqual({ ok: true, removed: true });
    const audit = writeAuditMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(audit).toMatchObject({
      after: { unitBudget: null },
      notes: 'unit load budget removed: Box 1',
    });
  });

  it('writes no audit row when the unit had none', async () => {
    state.results = [[{ circuitId: null }], [{ name: 'Box 1' }], []];
    expect(await clearUnitLoadBudget(INPUT, CTX)).toEqual({ ok: true, removed: false });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });
});

describe('setUnitLoadBudget Continuous Load (%) (R11)', () => {
  const kindRows = (): unknown[][] => [
    [],
    [{ circuitId: 'cir_1' }],
    [{ name: 'Box 1' }],
    [type2('evs_1')],
  ];

  it('refuses 49 and 101 before any write', async () => {
    for (const percent of [49, 101]) {
      state.results = kindRows();
      state.index = 0;
      state.ops = [];
      await expect(
        setUnitLoadBudget(
          {
            ...INPUT,
            budget: { kind: 'ac', maxCurrentA: 32, phases: 3, continuousLoadPercent: percent },
          },
          CTX,
        ),
      ).rejects.toMatchObject({ field: 'continuousLoadPercent' });
      expect(state.ops.some((o) => o.op === 'insert')).toBe(false);
    }
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('refuses an AC box whose continuous current falls below 6 A', async () => {
    // 10 A at 50 percent leaves 5 A, below the 6 A an AC session needs.
    state.results = [...kindRows(), [{ country: 'US' }]];
    await expect(
      setUnitLoadBudget(
        {
          ...INPUT,
          budget: { kind: 'ac', maxCurrentA: 10, phases: 3, continuousLoadPercent: 50 },
        },
        CTX,
      ),
    ).rejects.toMatchObject({ field: 'maxCurrentA' });
    expect(state.ops.some((o) => o.op === 'insert')).toBe(false);
  });

  it('stores an empty percent as null (the site country default)', async () => {
    state.results = [...kindRows(), [{ country: 'DE' }], [], [acRow()]];
    const result = await setUnitLoadBudget(
      { ...INPUT, budget: { kind: 'ac', maxCurrentA: 32, phases: 3, continuousLoadPercent: null } },
      CTX,
    );
    expect(result).toMatchObject({ ok: true, budget: { continuousLoadPercent: null } });
    const values = state.ops
      .find((o) => o.op === 'insert')
      ?.calls.find(([m]) => m === 'values')?.[1][0] as Record<string, unknown>;
    expect(values['continuousLoadPercent']).toBeNull();
  });
});
