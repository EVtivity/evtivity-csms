// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

// The load management tree writer: each panel and circuit write records the
// site load_management_changed audit row in the caller's name, and writes
// nothing more when no row was written.

const { state, writeAuditMock, insertAuditsMock, assertDeleteMock } = vi.hoisted(() => ({
  assertDeleteMock: vi.fn(async (..._args: unknown[]) => {}),
  state: {
    results: [] as unknown[][],
    index: 0,
    ops: [] as Array<{ op: string; table: unknown; calls: Array<[string, unknown[]]> }>,
    raw: [] as string[],
    locks: 0,
    opsBefore: 0,
    subtree: [] as Array<{ id: string }>,
    subtreeCircuits: [] as Array<{ id: string; panel_id: string }>,
    stepDowns: [] as Array<{ id: string }>,
  },
  writeAuditMock: vi.fn(),
  insertAuditsMock: vi.fn(),
}));

function chainFor(op: string, table: unknown): Record<string, unknown> {
  const entry = { op, table, calls: [] as Array<[string, unknown[]]> };
  state.ops.push(entry);
  const chain: Record<string, unknown> = {};
  for (const m of [
    'from',
    'innerJoin',
    'where',
    'limit',
    'set',
    'values',
    'returning',
    'onConflictDoNothing',
  ]) {
    chain[m] = vi.fn((...args: unknown[]) => {
      entry.calls.push([m, args]);
      if (m === 'from') entry.table = args[0];
      return chain;
    });
  }
  // The site row lock: no result of its own and no write.
  chain['for'] = vi.fn(() => {
    state.ops.splice(state.ops.indexOf(entry), 1);
    // Before anything is read: what a write checks must still be so when it is stored.
    expect(state.ops.length).toBe(state.opsBefore);
    state.locks++;
    return Promise.resolve([]);
  });
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    const r = state.results[state.index] ?? [];
    state.index++;
    return Promise.resolve(r).then(resolve, reject);
  };
  return chain;
}

// The raw transaction of the deletes: answers by query text, records each statement.
function rawTx(strings: TemplateStringsArray): Promise<unknown[]> {
  const text = strings.join('?').replace(/\s+/g, ' ').trim();
  state.raw.push(text);
  if (text.includes('FROM down')) return Promise.resolve(state.subtree);
  if (text.includes('FROM circuits WHERE panel_id')) return Promise.resolve(state.subtreeCircuits);
  if (text.includes('FROM transformers')) return Promise.resolve(state.stepDowns);
  return Promise.resolve([]);
}

vi.mock('../config.js', () => {
  const db = {
    select: vi.fn(() => chainFor('select', null)),
    insert: vi.fn((t: unknown) => chainFor('insert', t)),
    update: vi.fn((t: unknown) => chainFor('update', t)),
    delete: vi.fn((t: unknown) => chainFor('delete', t)),
    transaction: (fn: (tx: unknown) => Promise<unknown>) => {
      state.opsBefore = state.ops.length;
      return fn(db);
    },
  };
  return { client: { begin: (fn: (tx: typeof rawTx) => Promise<unknown>) => fn(rawTx) }, db };
});

vi.mock('../lib/audit.js', () => ({
  writeAudit: writeAuditMock,
  insertAudits: insertAuditsMock,
}));

vi.mock('../lib/local-controller-placement.js', () => ({
  assertTreeDeleteKeepsDelegation: assertDeleteMock,
  assertStationPlacement: vi.fn(),
}));

import {
  createCircuit,
  createPanel,
  createTransformer,
  deleteCircuit,
  deletePanel,
  deleteTransformer,
  LoadTreeValidationError,
  recomputeSiteContinuousCapacity,
  updateCircuit,
  updatePanel,
  updateTransformer,
} from '../lib/load-management-tree.js';
import { circuits, panels, transformers } from '../schema/load-management.js';
import { sites } from '../schema/assets.js';
import { siteAuditLog } from '../schema/audit.js';
import { db } from '../config.js';

const SITE = 'sit_1';
const CTX = { actor: 'operator' as const, actorUserId: 'usr_1' };

const PANEL = {
  id: 'pnl_1',
  siteId: SITE,
  parentPanelId: null,
  name: 'Main',
  breakerRatingAmps: 200,
  voltageV: 240,
  phases: 1,
  phaseConnections: null,
  maxContinuousKw: '38.4',
  continuousLoadPercent: null as number | null,
  safetyMarginKw: '0',
  oversubscriptionRatio: '1.0',
  transformerId: null,
  sortOrder: 0,
  localControllerId: null as string | null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

const CIRCUIT = {
  id: 'cir_1',
  panelId: 'pnl_1',
  name: 'C1',
  breakerRatingAmps: 40,
  maxContinuousKw: '7.68',
  continuousLoadPercent: null as number | null,
  phaseConnections: null,
  voltageV: null as number | null,
  phaseRotation: null as string | null,
  sortOrder: 0,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

// The site country the writer reads for the Continuous Load (%) default, and the
// panel (with its site country) a circuit write reads.
const COUNTRY = [{ country: 'US' }];
const CIRCUIT_PANEL = [{ voltageV: 240, phases: 1, siteId: SITE, country: 'US' }];

function results(...r: unknown[][]): void {
  state.results = r;
  state.index = 0;
}

function auditArgs(n = 0): Record<string, unknown> {
  const call = writeAuditMock.mock.calls[n] as unknown[];
  expect(call[0]).toEqual({ table: siteAuditLog, idColumn: 'site_id' });
  return call[1] as Record<string, unknown>;
}

beforeEach(() => {
  state.ops = [];
  state.raw = [];
  state.locks = 0;
  state.subtree = [];
  state.subtreeCircuits = [];
  state.stepDowns = [];
  writeAuditMock.mockReset();
  insertAuditsMock.mockReset();
  assertDeleteMock.mockClear();
  vi.mocked(db.insert).mockClear();
});

describe('panels', () => {
  it('creates a panel and audits it in the caller name', async () => {
    results(COUNTRY, [PANEL]);
    const created = await createPanel({ siteId: SITE, name: 'Main' } as never, CTX);
    expect(created).toEqual(PANEL);
    expect(state.ops[1]?.table).toBe(panels);
    expect(state.ops[1]?.calls.some(([m]) => m === 'onConflictDoNothing')).toBe(false);
    expect(auditArgs()).toMatchObject({
      entityId: SITE,
      entityIdSnapshot: SITE,
      action: 'load_management_changed',
      actor: 'operator',
      actorUserId: 'usr_1',
      before: null,
      after: { panel: PANEL },
      notes: 'panel created: Main',
    });
  });

  it('writes nothing and audits nothing when ifMissing finds the id taken', async () => {
    results(COUNTRY, []);
    const created = await createPanel(PANEL, { actor: 'system' }, { ifMissing: true });
    expect(created).toBeNull();
    expect(state.ops[1]?.calls.some(([m]) => m === 'onConflictDoNothing')).toBe(true);
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('updates a panel and audits only the changed fields', async () => {
    const updated = { ...PANEL, name: 'Main 2', updatedAt: new Date() };
    results([PANEL], COUNTRY, [updated]);
    const row = await updatePanel(
      { siteId: SITE, panelId: PANEL.id, set: { name: 'Main 2' } },
      CTX,
    );
    expect(row).toEqual(updated);
    expect(state.ops).toHaveLength(3);
    expect(auditArgs()).toMatchObject({
      before: { panelId: PANEL.id, name: 'Main' },
      after: { panelId: PANEL.id, name: 'Main 2' },
      notes: 'panel updated: Main 2',
    });
  });

  it('recomputes the circuits and clears sub-panel phases when asked', async () => {
    const updated = { ...PANEL, voltageV: 208, phases: 1 };
    results([PANEL], COUNTRY, [updated], [{ ...CIRCUIT, voltageV: 240 }], [], []);
    await updatePanel(
      {
        siteId: SITE,
        panelId: PANEL.id,
        set: { voltageV: 208 },
        recomputeCircuits: true,
        clearSubPanelPhases: true,
      },
      CTX,
    );
    const circuitUpdate = state.ops.find((o) => o.op === 'update' && o.table === circuits);
    const set = circuitUpdate?.calls.find(([m]) => m === 'set')?.[1][0] as Record<string, unknown>;
    // 240 V no longer fits a 208 V panel: cleared, the circuit runs at 208 V.
    expect(set).toMatchObject({ voltageV: null, maxContinuousKw: expect.any(String) });
    const subPanels = state.ops.filter((o) => o.op === 'update' && o.table === panels);
    expect(subPanels).toHaveLength(2);
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
  });

  it('drops the phase rotation of a circuit the panel leaves on fewer than three phases', async () => {
    const circuitSet = (): Record<string, unknown> => {
      const update = state.ops.find((o) => o.op === 'update' && o.table === circuits);
      return update?.calls.find(([m]) => m === 'set')?.[1][0] as Record<string, unknown>;
    };
    const rotated = { ...CIRCUIT, phaseRotation: 'TRS' };
    results(
      [{ ...PANEL, voltageV: 230, phases: 3 }],
      [], // no three-phase asset connected
      COUNTRY,
      [{ ...PANEL, voltageV: 230, phases: 1 }],
      [rotated],
      [],
    );
    await updatePanel(
      {
        siteId: SITE,
        panelId: PANEL.id,
        set: { phases: 1 },
        recomputeCircuits: true,
      },
      CTX,
    );
    expect(circuitSet()).toMatchObject({ phaseRotation: null });

    state.ops = [];
    results(
      [{ ...PANEL, voltageV: 240, phases: 3 }],
      COUNTRY,
      [{ ...PANEL, voltageV: 230, phases: 3 }],
      [rotated],
      [],
    );
    await updatePanel(
      {
        siteId: SITE,
        panelId: PANEL.id,
        set: { voltageV: 230 },
        recomputeCircuits: true,
      },
      CTX,
    );
    expect(circuitSet()).not.toHaveProperty('phaseRotation');
  });

  it('reads the row, applies onlyIf and audits nothing when no row changed', async () => {
    results([PANEL], COUNTRY, []);
    const row = await updatePanel(
      { siteId: SITE, panelId: PANEL.id, set: { name: 'X' }, onlyIf: undefined },
      { actor: 'system', notes: 'seed' },
    );
    expect(row).toBeNull();
    expect(state.ops.map((o) => o.op)).toEqual(['select', 'select', 'update']);
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('uses the notes override', async () => {
    results([PANEL], COUNTRY, [{ ...PANEL, name: 'Y' }]);
    await updatePanel(
      { siteId: SITE, panelId: PANEL.id, set: { name: 'Y' } },
      { actor: 'system', notes: 'Site layout demo: moved' },
    );
    expect(auditArgs()).toMatchObject({ actor: 'system', notes: 'Site layout demo: moved' });
  });

  it('deletes a panel under the site lock after checking its whole subtree', async () => {
    state.subtree = [{ id: PANEL.id }, { id: 'pnl_sub' }];
    state.subtreeCircuits = [
      { id: 'cir_1', panel_id: PANEL.id },
      { id: 'cir_2', panel_id: PANEL.id },
      { id: 'cir_sub', panel_id: 'pnl_sub' },
    ];
    state.stepDowns = [{ id: 'tfm_sd' }];
    await deletePanel({ siteId: SITE, panel: PANEL }, CTX);
    expect(state.raw[0]).toContain('FROM sites WHERE id = ? FOR UPDATE');
    // The sub-panel and its circuit lose their parent, so the check sees them too.
    expect(assertDeleteMock).toHaveBeenCalledWith(
      SITE,
      ['cir_1', 'cir_2', 'cir_sub'],
      [PANEL.id, 'pnl_sub'],
      expect.anything(),
    );
    const writes = state.raw.filter((q) => /^(UPDATE|DELETE)/.test(q));
    expect(writes).toEqual([
      'UPDATE charging_stations SET circuit_id = NULL, updated_at = now() WHERE circuit_id = ANY(?) AND site_id = ?',
      'UPDATE panels SET parent_panel_id = NULL, phase_connections = NULL, updated_at = now() WHERE parent_panel_id = ? AND site_id = ?',
      'DELETE FROM panels WHERE id = ?',
    ]);
    // The step-down units the panel fed go with it (foreign key cascade).
    expect(auditArgs()).toMatchObject({
      before: { panel: PANEL, circuitIds: ['cir_1', 'cir_2'], stepDownTransformerIds: ['tfm_sd'] },
      after: null,
      notes: 'panel deleted: Main',
    });
  });

  it('writes nothing when the delete would break a Local Controller delegation', async () => {
    state.subtree = [{ id: PANEL.id }];
    state.subtreeCircuits = [{ id: 'cir_1', panel_id: PANEL.id }];
    assertDeleteMock.mockRejectedValueOnce(new Error('delegated'));
    await expect(deletePanel({ siteId: SITE, panel: PANEL }, CTX)).rejects.toThrow('delegated');
    expect(state.raw.filter((q) => /^(UPDATE|DELETE)/.test(q))).toEqual([]);
    expect(writeAuditMock).not.toHaveBeenCalled();
  });
});

describe('Continuous Load (%) (R11)', () => {
  function insertedCapacity(table: unknown): unknown {
    const op = state.ops.find((o) => o.op === 'insert' && o.table === table);
    const values = op?.calls.find(([m]) => m === 'values')?.[1][0] as Record<string, unknown>;
    return values['maxContinuousKw'];
  }

  it('computes a new panel at the site country default: 80 in the US, 100 in Germany', async () => {
    const values = {
      siteId: SITE,
      name: 'Board',
      breakerRatingAmps: 125,
      voltageV: 230,
      phases: 3,
    } as never;
    results(COUNTRY, [PANEL]);
    await createPanel(values, CTX);
    expect(Number(insertedCapacity(panels))).toBeCloseTo(69);
    state.ops = [];
    results([{ country: 'DE' }], [PANEL]);
    await createPanel(values, CTX);
    expect(Number(insertedCapacity(panels))).toBeCloseTo(86.25);
    state.ops = [];
    // An unknown country counts at 80 percent (fail closed).
    results([{ country: null }], [PANEL]);
    await createPanel(values, CTX);
    expect(Number(insertedCapacity(panels))).toBeCloseTo(69);
  });

  it('takes a set percent over the country default', async () => {
    results([{ country: 'DE' }], [PANEL]);
    await createPanel(
      {
        siteId: SITE,
        name: 'Board',
        breakerRatingAmps: 125,
        voltageV: 230,
        phases: 3,
        continuousLoadPercent: 70,
      },
      CTX,
    );
    expect(Number(insertedCapacity(panels))).toBeCloseTo(60.375);
  });

  it('computes a new circuit at its panel and the site country', async () => {
    results([{ voltageV: 230, phases: 3, siteId: SITE, country: 'Germany' }], [CIRCUIT]);
    await createCircuit(SITE, { panelId: 'pnl_1', name: 'C', breakerRatingAmps: 115 }, CTX);
    // Discussion 64: the 115 A circuit is usable at 115 A in Germany.
    expect(Number(insertedCapacity(circuits))).toBeCloseTo(79.35);
  });

  it('refuses 49 and 101 and a fraction before any write', async () => {
    for (const percent of [49, 101, 80.5]) {
      state.ops = [];
      const err = await refusal(
        createPanel(
          {
            siteId: SITE,
            name: 'Board',
            breakerRatingAmps: 125,
            continuousLoadPercent: percent,
          },
          CTX,
        ),
      );
      expect(err.field).toBe('continuousLoadPercent');
      expect(state.ops).toHaveLength(0);
      results([CIRCUIT]);
      const circuitErr = await refusal(
        updateCircuit(
          {
            siteId: SITE,
            circuitId: 'cir_1',
            set: { continuousLoadPercent: percent },
          },
          CTX,
        ),
      );
      expect(circuitErr.field).toBe('continuousLoadPercent');
    }
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('audits a changed percent with the new capacity', async () => {
    const updated = { ...PANEL, continuousLoadPercent: 100, maxContinuousKw: '48' };
    results([PANEL], COUNTRY, [updated]);
    await updatePanel(
      {
        siteId: SITE,
        panelId: PANEL.id,
        set: { continuousLoadPercent: 100 },
      },
      CTX,
    );
    const update = state.ops.find((o) => o.op === 'update' && o.table === panels);
    const set = update?.calls.find(([m]) => m === 'set')?.[1][0] as Record<string, unknown>;
    // 200 A x 240 V at 100 percent.
    expect(Number(set['maxContinuousKw'])).toBeCloseTo(48);
    expect(auditArgs()).toMatchObject({
      before: { continuousLoadPercent: null, maxContinuousKw: '38.4' },
      after: { continuousLoadPercent: 100, maxContinuousKw: '48' },
    });
  });

  it('recomputes the tree of a site whose country changed and audits the changed rows', async () => {
    // A US site moved to Germany: the panel and circuit without their own percent
    // rise to 100 percent; a circuit set to 80 keeps its capacity.
    results(
      [{ country: 'DE' }],
      [PANEL],
      [],
      [CIRCUIT, { ...CIRCUIT, id: 'cir_2', continuousLoadPercent: 80 }],
      [],
      [{ unitId: 'unt_1' }],
    );
    const changed = await recomputeSiteContinuousCapacity(db, SITE, CTX, {
      countryBefore: 'US',
    });
    expect(changed).toEqual({ panelIds: ['pnl_1'], circuitIds: ['cir_1'], unitIds: ['unt_1'] });
    const sets = state.ops
      .filter((o) => o.op === 'update')
      .map((o) => [o.table, o.calls.find(([m]) => m === 'set')?.[1][0]]);
    expect(sets).toHaveLength(2);
    expect(Number((sets[0]?.[1] as Record<string, unknown>)['maxContinuousKw'])).toBeCloseTo(48);
    expect(Number((sets[1]?.[1] as Record<string, unknown>)['maxContinuousKw'])).toBeCloseTo(9.6);
    // In the transaction of the country change: an error undoes both.
    expect(writeAuditMock).not.toHaveBeenCalled();
    expect(insertAuditsMock).toHaveBeenCalledTimes(1);
    const [tx, config, rows] = insertAuditsMock.mock.calls[0] as [unknown, unknown, unknown[]];
    expect(tx).toBe(db);
    expect(config).toEqual({ table: siteAuditLog, idColumn: 'site_id' });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'load_management_changed',
      before: {
        country: 'US',
        continuousLoadDefaultPercent: 80,
        maxContinuousKw: { pnl_1: '38.4', cir_1: '7.68' },
      },
      after: { country: 'DE', continuousLoadDefaultPercent: 100 },
      facts: { unitBudgetsAtDefault: ['unt_1'] },
    });
  });

  it('writes and audits nothing when the country leaves every capacity as it is', async () => {
    results(COUNTRY, [PANEL], [CIRCUIT]);
    const changed = await recomputeSiteContinuousCapacity(db, SITE, CTX);
    expect(changed).toEqual({ panelIds: [], circuitIds: [], unitIds: [] });
    expect(state.ops.some((o) => o.op === 'update')).toBe(false);
    expect(insertAuditsMock).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });
});

describe('circuits', () => {
  it('creates a circuit and audits it on the site', async () => {
    results(CIRCUIT_PANEL, [CIRCUIT]);
    const created = await createCircuit(SITE, { panelId: 'pnl_1', name: 'C1' } as never, CTX);
    expect(created).toEqual(CIRCUIT);
    expect(auditArgs()).toMatchObject({
      entityId: SITE,
      after: { circuit: CIRCUIT },
      notes: 'circuit created: C1',
    });
  });

  it('skips the audit when ifMissing finds the id taken', async () => {
    results(CIRCUIT_PANEL, []);
    expect(await createCircuit(SITE, CIRCUIT, CTX, { ifMissing: true })).toBeNull();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('updates a circuit and audits the changed fields', async () => {
    results([CIRCUIT], CIRCUIT_PANEL, [{ ...CIRCUIT, breakerRatingAmps: 50 }]);
    await updateCircuit({ siteId: SITE, circuitId: 'cir_1', set: { breakerRatingAmps: 50 } }, CTX);
    expect(auditArgs()).toMatchObject({
      before: { circuitId: 'cir_1', breakerRatingAmps: 40 },
      after: { circuitId: 'cir_1', breakerRatingAmps: 50 },
      notes: 'circuit updated: C1',
    });
  });

  it('returns null without an audit when the circuit is gone', async () => {
    results([]);
    expect(await updateCircuit({ siteId: SITE, circuitId: 'x', set: {} }, CTX)).toBeNull();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('deletes a circuit under the site lock after unassigning its stations', async () => {
    await deleteCircuit({ siteId: SITE, circuit: { id: 'cir_1', name: 'C1' } }, CTX);
    expect(state.raw).toEqual([
      'SELECT id FROM sites WHERE id = ? FOR UPDATE',
      'UPDATE charging_stations SET circuit_id = NULL, updated_at = now() WHERE circuit_id = ? AND site_id = ?',
      'DELETE FROM circuits WHERE id = ?',
    ]);
    expect(auditArgs()).toMatchObject({
      before: { circuit: { id: 'cir_1', name: 'C1' } },
      after: null,
      notes: 'circuit deleted: C1',
    });
    expect(assertDeleteMock).toHaveBeenCalledWith(SITE, ['cir_1'], [], expect.anything());
  });

  it('writes nothing when the circuit delete would break a Local Controller delegation', async () => {
    assertDeleteMock.mockRejectedValueOnce(new Error('delegated'));
    await expect(
      deleteCircuit({ siteId: SITE, circuit: { id: 'cir_1', name: 'C1' } }, CTX),
    ).rejects.toThrow('delegated');
    expect(state.raw.filter((q) => /^(UPDATE|DELETE)/.test(q))).toEqual([]);
    expect(writeAuditMock).not.toHaveBeenCalled();
  });
});

const SERVICE = {
  id: 'tfm_1',
  siteId: SITE,
  kind: 'service' as 'service' | 'step_down',
  name: 'Utility',
  ratedKva: '1000' as string | null,
  phases: 3,
  secondaryVoltageV: 277 as number | null,
  powerFactor: '0.95',
  loadingLimitPercent: 100,
  safetyMarginKw: '0',
  fedFromPanelId: null as string | null,
  maxContinuousKw: '950' as string | null,
  sortOrder: 0,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};
const STEP_DOWN = {
  ...SERVICE,
  id: 'tfm_2',
  kind: 'step_down' as 'service' | 'step_down',
  name: 'Step Down',
  ratedKva: '75' as string | null,
  secondaryVoltageV: 120,
  fedFromPanelId: 'pnl_1' as string | null,
  maxContinuousKw: '71.25' as string | null,
};
const SUB_PANEL = {
  ...PANEL,
  id: 'pnl_2',
  parentPanelId: 'pnl_1' as string | null,
  name: 'L2 Panel',
};

function transformerValues(row: typeof SERVICE): Omit<typeof SERVICE, 'maxContinuousKw'> {
  const values: Partial<typeof SERVICE> = { ...row };
  delete values.maxContinuousKw;
  return values as Omit<typeof SERVICE, 'maxContinuousKw'>;
}

function insertedValues(): Record<string, unknown> {
  const insert = state.ops.find((o) => o.op === 'insert');
  return insert?.calls.find(([m]) => m === 'values')?.[1][0] as Record<string, unknown>;
}

function updateSet(table: unknown): Record<string, unknown> | undefined {
  const update = state.ops.find((o) => o.op === 'update' && o.table === table);
  return update?.calls.find(([m]) => m === 'set')?.[1][0] as Record<string, unknown> | undefined;
}

async function refusal(promise: Promise<unknown>): Promise<LoadTreeValidationError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(LoadTreeValidationError);
  return err as LoadTreeValidationError;
}

describe('transformers', () => {
  it('stores the capacity of a 1000 kVA transformer at 0.95 and audits it', async () => {
    results([SERVICE]);
    const created = await createTransformer(transformerValues(SERVICE), CTX);
    expect(created).toEqual(SERVICE);
    expect(insertedValues()).toMatchObject({ maxContinuousKw: '950' });
    expect(auditArgs()).toMatchObject({
      entityId: SITE,
      action: 'load_management_changed',
      actorUserId: 'usr_1',
      before: null,
      after: { transformer: SERVICE },
      notes: 'transformer created: Utility',
    });
  });

  it('stores no capacity for an unrated transformer', async () => {
    results([{ ...SERVICE, ratedKva: null, maxContinuousKw: null }]);
    await createTransformer(
      { siteId: SITE, kind: 'service', name: 'Unrated', ratedKva: null },
      CTX,
    );
    expect(insertedValues()).toMatchObject({ maxContinuousKw: null });
  });

  it('writes nothing and audits nothing when ifMissing finds the id taken', async () => {
    results([]);
    expect(
      await createTransformer(transformerValues(SERVICE), { actor: 'system' }, { ifMissing: true }),
    ).toBeNull();
    expect(state.ops[0]?.calls.some(([m]) => m === 'onConflictDoNothing')).toBe(true);
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('refuses a step-down unit without a feeding panel or fed from another site', async () => {
    const noFeed = await refusal(
      createTransformer({ siteId: SITE, kind: 'step_down', name: 'X', ratedKva: '75' }, CTX),
    );
    expect(noFeed.field).toBe('fedFromPanelId');
    results([]);
    const foreign = await refusal(
      createTransformer(
        { siteId: SITE, kind: 'step_down', name: 'X', ratedKva: '75', fedFromPanelId: 'pnl_x' },
        CTX,
      ),
    );
    expect(foreign.field).toBe('fedFromPanelId');
    const fedService = await refusal(
      createTransformer(
        { siteId: SITE, kind: 'service', name: 'X', ratedKva: '75', fedFromPanelId: 'pnl_1' },
        CTX,
      ),
    );
    expect(fedService.field).toBe('fedFromPanelId');
    expect(state.ops.some((o) => o.op === 'insert')).toBe(false);
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('recomputes the capacity when the loading limit changes', async () => {
    const updated = { ...SERVICE, loadingLimitPercent: 80, maxContinuousKw: '760' };
    results([SERVICE], [updated]);
    await updateTransformer(
      {
        siteId: SITE,
        transformerId: SERVICE.id,
        set: { loadingLimitPercent: 80 },
      },
      CTX,
    );
    expect(updateSet(transformers)).toMatchObject({
      loadingLimitPercent: 80,
      maxContinuousKw: '760',
    });
    expect(auditArgs()).toMatchObject({
      before: { transformerId: SERVICE.id, loadingLimitPercent: 100, maxContinuousKw: '950' },
      after: { transformerId: SERVICE.id, loadingLimitPercent: 80, maxContinuousKw: '760' },
      notes: 'transformer updated: Utility',
    });
  });

  it('refuses to unrate a transformer that feeds a panel', async () => {
    results(
      [SERVICE],
      [
        { name: 'Main', parentPanelId: null },
        { name: 'Annex', parentPanelId: null },
      ],
    );
    const unrated = await refusal(
      updateTransformer({ siteId: SITE, transformerId: SERVICE.id, set: { ratedKva: null } }, CTX),
    );
    expect(unrated.field).toBe('ratedKva');
    // Every panel by its name, never by its internal id.
    expect(unrated.refusal).toEqual({
      code: 'TRANSFORMER_FEEDS_PANEL',
      values: { panels: 'Main, Annex' },
    });
    expect(unrated.message).toBe(
      'An unrated transformer cannot feed a panel (it feeds Main, Annex)',
    );
    expect(state.ops.some((o) => o.op === 'update')).toBe(false);
  });

  it('refuses to make a transformer that feeds a top-level panel a step-down unit', async () => {
    results(
      [SERVICE],
      [{ id: 'pnl_9', parentPanelId: null }],
      [{ name: 'Main', parentPanelId: null }],
    );
    const kind = await refusal(
      updateTransformer(
        {
          siteId: SITE,
          transformerId: SERVICE.id,
          set: { kind: 'step_down', fedFromPanelId: 'pnl_9' },
        },
        CTX,
      ),
    );
    expect(kind.field).toBe('kind');
    expect(kind.refusal?.values).toEqual({ panels: 'Main' });
    expect(state.ops.some((o) => o.op === 'update')).toBe(false);
  });

  it('returns null without an audit when the transformer is gone', async () => {
    results([]);
    expect(
      await updateTransformer({ siteId: SITE, transformerId: 'tfm_x', set: { name: 'Y' } }, CTX),
    ).toBeNull();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('unlinks its panels before it deletes a transformer', async () => {
    results([{ id: PANEL.id }], []);
    await deleteTransformer({ siteId: SITE, transformer: SERVICE }, CTX);
    expect(state.ops.map((o) => [o.op, o.table])).toEqual([
      ['update', panels],
      ['delete', transformers],
    ]);
    expect(updateSet(panels)).toMatchObject({ transformerId: null });
    expect(auditArgs()).toMatchObject({
      before: { transformer: SERVICE, panelIds: [PANEL.id] },
      after: null,
      notes: 'transformer deleted: Utility',
    });
  });
});

describe('panel transformer links', () => {
  it('links a top-level panel to a rated service transformer of the site', async () => {
    const updated = { ...PANEL, transformerId: SERVICE.id };
    results([PANEL], [SERVICE], COUNTRY, [updated]);
    await updatePanel({ siteId: SITE, panelId: PANEL.id, set: { transformerId: SERVICE.id } }, CTX);
    expect(state.ops.map((o) => [o.op, o.table])).toEqual([
      ['select', panels],
      ['select', transformers],
      ['select', sites],
      ['update', panels],
    ]);
    expect(auditArgs()).toMatchObject({
      before: { panelId: PANEL.id, transformerId: null },
      after: { panelId: PANEL.id, transformerId: SERVICE.id },
    });
  });

  it('links a sub-panel to the step-down unit fed from its parent', async () => {
    results([SUB_PANEL], [STEP_DOWN], COUNTRY, [{ ...SUB_PANEL, transformerId: STEP_DOWN.id }]);
    const row = await updatePanel(
      {
        siteId: SITE,
        panelId: SUB_PANEL.id,
        set: { transformerId: STEP_DOWN.id },
      },
      CTX,
    );
    expect(row?.transformerId).toBe(STEP_DOWN.id);
  });

  it('clears a link without a lookup', async () => {
    const linked = { ...PANEL, transformerId: SERVICE.id };
    results([linked], COUNTRY, [{ ...PANEL, transformerId: null }]);
    await updatePanel({ siteId: SITE, panelId: PANEL.id, set: { transformerId: null } }, CTX);
    // No transformer lookup: only the site country for the capacity.
    expect(state.ops.map((o) => [o.op, o.table])).toEqual([
      ['select', panels],
      ['select', sites],
      ['update', panels],
    ]);
  });

  it('refuses a transformer of another site, an unrated one and a wrong kind', async () => {
    const cases: Array<[unknown[], typeof SUB_PANEL]> = [
      [[], PANEL],
      [[{ ...SERVICE, ratedKva: null, maxContinuousKw: null }], PANEL],
      [[SERVICE], SUB_PANEL],
      [[STEP_DOWN], PANEL],
      [[{ ...STEP_DOWN, fedFromPanelId: 'pnl_9' }], SUB_PANEL],
    ];
    for (const [lookup, panel] of cases) {
      state.ops = [];
      results([panel], lookup);
      const err = await refusal(
        updatePanel({ siteId: SITE, panelId: panel.id, set: { transformerId: 'tfm_any' } }, CTX),
      );
      expect(err.field).toBe('transformerId');
      expect(state.ops.some((o) => o.op === 'update')).toBe(false);
    }
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it('checks the link again when a linked sub-panel moves to another parent', async () => {
    const linked = { ...SUB_PANEL, transformerId: STEP_DOWN.id };
    results([linked], [PANEL, linked, { ...PANEL, id: 'pnl_3' }], [STEP_DOWN]);
    const err = await refusal(
      updatePanel({ siteId: SITE, panelId: linked.id, set: { parentPanelId: 'pnl_3' } }, CTX),
    );
    expect(err.field).toBe('transformerId');
  });

  it('refuses a new panel linked to a transformer it cannot take', async () => {
    results([PANEL], [SERVICE]);
    const err = await refusal(
      createPanel(
        { siteId: SITE, name: 'Sub', parentPanelId: 'pnl_1', transformerId: SERVICE.id } as never,
        CTX,
      ),
    );
    expect(err.field).toBe('transformerId');
    expect(state.ops.some((o) => o.op === 'insert')).toBe(false);
  });

  it('refuses a parent that is the panel itself, a panel at any depth below it, or not of the site', async () => {
    const tree = [
      { id: 'pnl_1', parentPanelId: null },
      { id: 'pnl_2', parentPanelId: 'pnl_1' },
      { id: 'pnl_3', parentPanelId: 'pnl_2' },
    ];
    for (const parentPanelId of ['pnl_1', 'pnl_2', 'pnl_3', 'pnl_other']) {
      results([PANEL], tree);
      const err = await refusal(
        updatePanel({ siteId: SITE, panelId: 'pnl_1', set: { parentPanelId } }, CTX),
      );
      expect(err.field).toBe('parentPanelId');
    }
    results([PANEL]);
    const foreign = await refusal(
      createPanel({ siteId: SITE, name: 'Sub', parentPanelId: 'pnl_other' } as never, CTX),
    );
    expect(foreign.field).toBe('parentPanelId');
    expect(state.ops.some((o) => o.op !== 'select')).toBe(false);
  });

  it('checks and stores every write under the site row lock, taken before anything is read', async () => {
    state.ops = [];
    results(COUNTRY, [PANEL]);
    await createPanel({ siteId: SITE, name: 'Main' } as never, CTX);
    state.ops = [];
    results([PANEL], COUNTRY, [PANEL]);
    await updatePanel({ siteId: SITE, panelId: PANEL.id, set: { name: 'Main' } }, CTX);
    state.ops = [];
    results([SERVICE]);
    await createTransformer(transformerValues(SERVICE), CTX);
    state.ops = [];
    results([SERVICE], [SERVICE]);
    await updateTransformer({ siteId: SITE, transformerId: SERVICE.id, set: { name: 'T' } }, CTX);
    state.ops = [];
    results([], []);
    await deleteTransformer({ siteId: SITE, transformer: SERVICE }, CTX);
    state.ops = [];
    results(CIRCUIT_PANEL, [CIRCUIT]);
    await createCircuit(SITE, CIRCUIT, CTX);
    state.ops = [];
    results([CIRCUIT], CIRCUIT_PANEL, [CIRCUIT]);
    await updateCircuit({ siteId: SITE, circuitId: CIRCUIT.id, set: { name: 'C1' } }, CTX);
    expect(state.locks).toBe(7);
  });

  it('checks the voltage and the feeding phases of a panel on the row it stores', async () => {
    // Stored with three phases since the caller read it with one: 480 V would count 1.73 times too much.
    results([{ ...PANEL, phases: 3, voltageV: 277 }]);
    const voltage = await refusal(
      updatePanel({ siteId: SITE, panelId: PANEL.id, set: { voltageV: 480 } }, CTX),
    );
    expect(voltage.field).toBe('voltageV');
    results([{ ...PANEL, phases: 1, voltageV: 480 }]);
    const phases = await refusal(
      updatePanel({ siteId: SITE, panelId: PANEL.id, set: { phases: 3 } }, CTX),
    );
    expect(phases.field).toBe('voltageV');
    results([SUB_PANEL], [{ phases: 1 }]);
    const fed = await refusal(
      updatePanel({ siteId: SITE, panelId: SUB_PANEL.id, set: { phaseConnections: 'L1' } }, CTX),
    );
    expect(fed.field).toBe('phaseConnections');
    results([]);
    const created = await refusal(
      createPanel({ siteId: SITE, name: 'X', voltageV: 480, phases: 3 } as never, CTX),
    );
    expect(created.field).toBe('voltageV');
    results([{ id: 'pnl_1', parentPanelId: null }], [{ phases: 1 }]);
    const createdFed = await refusal(
      createPanel(
        { siteId: SITE, name: 'X', parentPanelId: 'pnl_1', phaseConnections: 'L1' } as never,
        CTX,
      ),
    );
    expect(createdFed.field).toBe('phaseConnections');
    expect(state.ops.some((o) => o.op !== 'select')).toBe(false);
  });

  it('drops the feeding phases of a panel turned three-phase and the rotation of a circuit on fewer phases', async () => {
    results([{ ...SUB_PANEL, phaseConnections: 'L1' }], COUNTRY, [SUB_PANEL]);
    await updatePanel({ siteId: SITE, panelId: SUB_PANEL.id, set: { phases: 3 } }, CTX);
    expect(updateSet(panels)).toMatchObject({ phaseConnections: null });
    results([{ ...CIRCUIT, phaseRotation: 'TRS' }], CIRCUIT_PANEL, [CIRCUIT]);
    await updateCircuit({ siteId: SITE, circuitId: CIRCUIT.id, set: { name: 'C2' } }, CTX);
    expect(updateSet(circuits)).toMatchObject({ phaseRotation: null });
  });

  it('checks the voltage and the rotation of a circuit on the panel it reads itself', async () => {
    const threePhase = [{ voltageV: 277, phases: 3, siteId: SITE, country: 'US' }];
    const change = (set: Record<string, unknown>) =>
      refusal(updateCircuit({ siteId: SITE, circuitId: CIRCUIT.id, set }, CTX));
    results([CIRCUIT], threePhase);
    expect((await change({ voltageV: 120 })).field).toBe('voltageV');
    results([CIRCUIT], CIRCUIT_PANEL);
    expect((await change({ phaseRotation: 'TRS' })).field).toBe('phaseRotation');
    results(threePhase);
    const created = await refusal(createCircuit(SITE, { ...CIRCUIT, voltageV: 120 }, CTX));
    expect(created.field).toBe('voltageV');
    expect(state.ops.some((o) => o.op !== 'select')).toBe(false);
  });

  it('keeps the three phases of a panel or transformer a three-phase asset is connected to', async () => {
    const asset = [{ id: 'ena_1' }];
    const panelPhases = () =>
      updatePanel({ siteId: SITE, panelId: PANEL.id, set: { phases: 1 } }, CTX);
    const transformerPhases = () =>
      updateTransformer({ siteId: SITE, transformerId: SERVICE.id, set: { phases: 1 } }, CTX);
    results([{ ...PANEL, phases: 3 }], asset);
    const refusals = [await refusal(panelPhases())];
    results([SERVICE], asset);
    refusals.push(await refusal(transformerPhases()));
    for (const err of refusals) {
      expect(err.field).toBe('phases');
      expect(err.refusal?.code).toBe('ENERGY_ASSET_NEEDS_THREE_PHASES');
    }
    expect(state.ops.some((o) => o.op === 'update')).toBe(false);
    // None connected; and a point stored single-phase before this rule takes every other edit.
    results([{ ...PANEL, phases: 3 }], [], COUNTRY, [PANEL]);
    expect(await panelPhases()).toEqual(PANEL);
    results([SERVICE], [], [{ ...SERVICE, phases: 1 }]);
    expect((await transformerPhases())?.phases).toBe(1);
    state.ops = [];
    results([PANEL], COUNTRY, [PANEL]);
    await updatePanel({ siteId: SITE, panelId: PANEL.id, set: { name: 'M', phases: 1 } }, CTX);
    expect(state.ops.map((o) => o.table)).toEqual([panels, sites, panels]);
  });

  it('checks the secondary voltage of a transformer on the row it stores', async () => {
    const values = { siteId: SITE, kind: 'service' as const, name: 'X', secondaryVoltageV: 480 };
    // Three phases when none are given.
    expect((await refusal(createTransformer(values, CTX))).field).toBe('secondaryVoltageV');
    results([SERVICE]);
    const voltage = await refusal(
      updateTransformer(
        { siteId: SITE, transformerId: SERVICE.id, set: { secondaryVoltageV: 480 } },
        CTX,
      ),
    );
    expect(voltage.field).toBe('secondaryVoltageV');
    results([{ ...SERVICE, phases: 1, secondaryVoltageV: 480 }]);
    const phases = await refusal(
      updateTransformer({ siteId: SITE, transformerId: SERVICE.id, set: { phases: 3 } }, CTX),
    );
    expect(phases.field).toBe('secondaryVoltageV');
    expect(state.ops.some((o) => o.op !== 'select')).toBe(false);
  });
});
