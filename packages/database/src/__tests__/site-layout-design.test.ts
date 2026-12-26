// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => ({ db: {} }));

import { canonicalJson } from '@evtivity/lib';
import {
  chargingStations,
  connectors,
  evses,
  siteLayoutDesigns,
  siteLayoutFloorPlans,
} from '../schema/assets.js';
import { localControllers } from '../schema/local-controllers.js';
import { panels, siteEnergyAssets, transformers } from '../schema/load-management.js';
import {
  designDrawing,
  isSiteLayoutDesignRetry,
  saveSiteLayoutDesign as saveDesign,
  SiteLayoutDesignInvalidError,
  SiteLayoutDesignStaleError,
  stationStyleFit,
  stationStyleProblem,
  type DesignDrawing,
  type SiteLayoutDesignDb,
  type StationStyleFit,
} from '../lib/site-layout-design.js';

type Conn = { connectorType: string | null; maxPowerKw: string | null };
const ac = (type = 'cType2'): Conn => ({ connectorType: type, maxPowerKw: '22' });
const dc = (): Conn => ({ connectorType: 'CCS2', maxPowerKw: '150' });
const fit = (evseConnectors: Conn[][], unitId: string | null = null): StationStyleFit =>
  stationStyleFit(evseConnectors.map((cs) => ({ unitId, connectors: cs })));

const lot: DesignDrawing = { siteType: 'parking_lot', facade: false };
const facade: DesignDrawing = { siteType: 'office_retail', facade: true };
const depot: DesignDrawing = { siteType: 'depot', facade: false };

describe('stationStyleFit', () => {
  it('reads kind, connectors per EVSE, socket, units, depot spot and ports', () => {
    expect(fit([[ac()], [ac()]])).toEqual({
      kind: 'ac',
      config: { kind: 'ac', connectors: [1, 1], socket: false },
      hasUnits: false,
      depot: null,
      connectorTypes: ['cType2', 'cType2'],
      ports: 2,
    });
    expect(fit([[dc(), dc()]])).toMatchObject({ kind: 'dc', depot: 'bus', ports: 1 });
    expect(fit([[ac('sType2')]]).config.socket).toBe(true);
    expect(fit([[ac()]], 'unit_1').hasUnits).toBe(true);
    expect(fit([]).ports).toBe(1);
  });
});

describe('stationStyleProblem', () => {
  it('accepts a style the catalog offers', () => {
    expect(stationStyleProblem('ac_pedestal', fit([[ac()], [ac()]]), lot)).toBeNull();
    expect(stationStyleProblem('dc_dispenser', fit([[dc(), dc()], [dc()]]), lot)).toBeNull();
    expect(stationStyleProblem('ac_lamppost', fit([[ac('sType2')]]), lot)).toBeNull();
  });

  it('refuses an unknown style', () => {
    expect(stationStyleProblem('rocket', fit([[ac()]]), lot)).toBe('unknown_style');
  });

  it('refuses a style of the other kind', () => {
    expect(stationStyleProblem('dc_hpc', fit([[ac()]]), lot)).toBe('kind');
    expect(stationStyleProblem('ac_pedestal', fit([[dc()]]), lot)).toBe('kind');
  });

  it('refuses a style for another EVSE count', () => {
    expect(stationStyleProblem('curb_post', fit([[ac()], [ac()]]), lot)).toBe('evses');
    expect(stationStyleProblem('ac_twin_post', fit([[ac()]]), lot)).toBe('evses');
  });

  it('refuses a style for another connector count', () => {
    expect(stationStyleProblem('dc_hpc', fit([[dc(), dc()]]), lot)).toBe('connectors');
  });

  it('refuses a cable style on a socket station and a socket style on a cable station', () => {
    expect(stationStyleProblem('ac_slim_post', fit([[ac('sType2')]]), lot)).toBe('socket');
    expect(stationStyleProblem('ac_lamppost', fit([[ac()]]), lot)).toBe('socket');
  });

  it('refuses every style on a station with units', () => {
    expect(stationStyleProblem('ac_pedestal', fit([[ac()]], 'unit_1'), lot)).toBe('units');
  });

  it('refuses every style on a DC station a depot draws with its depot charger', () => {
    expect(stationStyleProblem('dc_hpc', fit([[dc()]]), depot)).toBe('fixed_model');
    expect(stationStyleProblem('dc_hpc', fit([[dc()]]), lot)).toBeNull();
    expect(stationStyleProblem('ac_pedestal', fit([[ac()]]), depot)).toBeNull();
  });

  it('offers a wall box only on a facade, and only to an AC station', () => {
    expect(stationStyleProblem('ac_wall_box', fit([[ac()]]), lot)).toBe('facade');
    expect(stationStyleProblem('ac_wall_box', fit([[ac()]]), facade)).toBeNull();
    expect(stationStyleProblem('ac_wall_box_socket', fit([[ac('sType2')]]), facade)).toBeNull();
    expect(stationStyleProblem('dc_compact_wall', fit([[dc()]]), facade)).toBeNull();
  });
});

describe('designDrawing', () => {
  it('is a facade for an office or retail design with wall mounting', () => {
    expect(designDrawing('office_retail', null)).toEqual(facade);
    expect(designDrawing(undefined, { siteType: 'office_retail' } as never).facade).toBe(true);
    expect(designDrawing(undefined, null)).toEqual(lot);
    expect(designDrawing('parking_lot', { siteType: 'office_retail' } as never).facade).toBe(false);
  });

  it('takes the stored mounting only when the design keeps the stored type', () => {
    const stall = { siteType: 'office_retail', mounting: 'stall' } as never;
    expect(designDrawing(undefined, stall).facade).toBe(false);
    expect(designDrawing('office_retail', stall).facade).toBe(false);
    const lotStall = { siteType: 'parking_lot', mounting: 'stall' } as never;
    expect(designDrawing('office_retail', lotStall).facade).toBe(true);
  });

  it('takes the design mounting over the stored mounting, both ways', () => {
    const stall = { siteType: 'office_retail', mounting: 'stall' } as never;
    const wall = { siteType: 'office_retail', mounting: 'wall' } as never;
    expect(designDrawing(undefined, stall, { mounting: 'wall' })).toEqual(facade);
    expect(designDrawing('office_retail', stall, { mounting: 'wall' }).facade).toBe(true);
    expect(designDrawing(undefined, wall, { mounting: 'stall' }).facade).toBe(false);
    expect(designDrawing(undefined, wall, {}).facade).toBe(true);
    expect(designDrawing(undefined, stall, { spotsPerRow: 4 }).facade).toBe(false);
    const lotWall = { siteType: 'parking_lot', mounting: 'wall' } as never;
    expect(designDrawing('office_retail', lotWall, { mounting: 'stall' }).facade).toBe(false);
    expect(designDrawing('parking_lot', wall, { mounting: 'wall' }).facade).toBe(false);
  });

  it('draws a template type as a custom site without a facade', () => {
    expect(designDrawing('campus', { siteType: 'office_retail' } as never)).toEqual({
      siteType: 'custom',
      facade: false,
    });
  });
});

describe('isSiteLayoutDesignRetry', () => {
  const doc = { v: 1, floors: [{ id: 'f', b: 2, a: 1 }] };
  const stored = { revision: 4, updatedBy: 'usr_1', document: doc };

  it('is the same user one revision ahead with the same document', () => {
    const sent = {
      revision: 3,
      userId: 'usr_1',
      document: { floors: [{ a: 1, b: 2, id: 'f' }], v: 1 },
    };
    expect(isSiteLayoutDesignRetry(stored, sent)).toBe(true);
  });

  it('is not a retry for another user, revision or document', () => {
    expect(isSiteLayoutDesignRetry(stored, { revision: 3, userId: 'usr_2', document: doc })).toBe(
      false,
    );
    expect(isSiteLayoutDesignRetry(stored, { revision: 2, userId: 'usr_1', document: doc })).toBe(
      false,
    );
    expect(
      isSiteLayoutDesignRetry(stored, { revision: 3, userId: 'usr_1', document: { ...doc, v: 2 } }),
    ).toBe(false);
    expect(isSiteLayoutDesignRetry(null, { revision: 0, userId: 'usr_1', document: doc })).toBe(
      false,
    );
  });
});

// A query builder stand-in: each select answers the next queued rows of the
// table it reads; inserts and updates answer their queued returning rows.
function fakeDb(answers: Map<unknown, unknown[][]>): {
  db: SiteLayoutDesignDb;
  writes: Array<{ kind: 'insert' | 'update' | 'delete'; values: Record<string, unknown> }>;
} {
  const writes: Array<{
    kind: 'insert' | 'update' | 'delete';
    values: Record<string, unknown>;
  }> = [];
  const next = (table: unknown): unknown[] => {
    const queue = answers.get(table) ?? [];
    return queue.shift() ?? [];
  };
  const chain = (resolve: () => unknown[]): Record<string, unknown> => {
    const self: Record<string, unknown> = {};
    for (const m of ['where', 'orderBy', 'innerJoin', 'onConflictDoNothing', 'returning']) {
      self[m] = () => self;
    }
    self['then'] = (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
      Promise.resolve().then(resolve).then(ok, fail);
    return self;
  };
  const db = {
    select: () => ({ from: (table: unknown) => chain(() => next(table)) }),
    insert: (table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        writes.push({ kind: 'insert', values });
        return chain(() => next(`insert:${String(table === siteLayoutDesigns)}`));
      },
    }),
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => {
        writes.push({ kind: 'update', values });
        return chain(() => next(`update:${String(table === siteLayoutDesigns)}`));
      },
    }),
    delete: (table: unknown) => {
      writes.push({ kind: 'delete', values: { floorPlans: table === siteLayoutFloorPlans } });
      return chain(() => next('delete'));
    },
  } as unknown as SiteLayoutDesignDb;
  return { db, writes };
}

const floor = {
  id: 'f1',
  name: 'Ground',
  level: 0,
  facingDeg: 0,
  elements: [],
  equipment: [],
  evseSpaces: [],
  plan: null,
};
const at = new Date('2026-12-17T10:00:00Z');

/** A save of a site drawn from `settings`; how the base is read is covered by integration 231. */
const saveSiteLayoutDesign = (
  db: SiteLayoutDesignDb,
  input: Parameters<typeof saveDesign>[1],
): ReturnType<typeof saveDesign> =>
  saveDesign(db, { base: { settings: null, places: {} }, ...input });

describe('saveSiteLayoutDesign', () => {
  it('drops the styles of stations and controllers that are not at the site', async () => {
    const { db, writes } = fakeDb(
      new Map<unknown, unknown[][]>([
        [siteLayoutDesigns, [[]]],
        [chargingStations, [[{ id: 'sta_here' }]]],
        [evses, [[{ id: 'evs_1', stationId: 'sta_here', evseId: 1, unitId: null }]]],
        [connectors, [[{ evseId: 'evs_1', ...ac() }]]],
        [localControllers, [[{ id: 'sta_lc' }]]],
        ['insert:true', [[{ revision: 1, updatedAt: at }]]],
      ]),
    );
    const saved = await saveSiteLayoutDesign(db, {
      siteId: 'sit_1',
      revision: 0,
      userId: 'usr_1',
      document: {
        v: 1,
        floors: [floor],
        stationStyles: { sta_here: 'curb_post', sta_gone: 'dc_hpc' },
        controllerStyles: { sta_lc: 'post_enclosure', sta_other: 'whatever' },
      },
    });
    expect(saved).toEqual({
      revision: 1,
      updatedAt: at,
      before: null,
      counts: { floors: 1, elements: 0 },
      siteType: null,
      retried: false,
      removedFloorPlans: [],
    });
    const doc = writes[0]?.values['document'] as Record<string, unknown>;
    expect(doc['stationStyles']).toEqual({ sta_here: 'curb_post' });
    expect(doc['controllerStyles']).toEqual({ sta_lc: 'post_enclosure' });
  });

  it('refuses a style that does not fit, naming the station', async () => {
    const { db, writes } = fakeDb(
      new Map<unknown, unknown[][]>([
        [siteLayoutDesigns, [[]]],
        [chargingStations, [[{ id: 'sta_here' }]]],
        [evses, [[{ id: 'evs_1', stationId: 'sta_here', evseId: 1, unitId: null }]]],
        [connectors, [[{ evseId: 'evs_1', ...ac() }]]],
      ]),
    );
    const err = await saveSiteLayoutDesign(db, {
      siteId: 'sit_1',
      revision: 0,
      userId: 'usr_1',
      document: { v: 1, floors: [floor], stationStyles: { sta_here: 'ac_wall_box' } },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SiteLayoutDesignInvalidError);
    expect((err as SiteLayoutDesignInvalidError).field).toBe('stationStyles');
    expect((err as SiteLayoutDesignInvalidError).details).toEqual({
      stationId: 'sta_here',
      style: 'ac_wall_box',
      problem: 'facade',
    });
    expect(writes).toEqual([]);
  });

  it('reads the wall mount rule from the design mounting over the stored one, both ways', async () => {
    const world = (): Map<unknown, unknown[][]> =>
      new Map<unknown, unknown[][]>([
        [siteLayoutDesigns, [[]]],
        [chargingStations, [[{ id: 'sta_here' }]]],
        [evses, [[{ id: 'evs_1', stationId: 'sta_here', evseId: 1, unitId: null }]]],
        [connectors, [[{ evseId: 'evs_1', ...ac() }]]],
        ['insert:true', [[{ revision: 1, updatedAt: at }]]],
      ]);
    const save = (
      db: SiteLayoutDesignDb,
      stored: Record<string, unknown>,
      settings: Record<string, unknown> | undefined,
    ) =>
      saveSiteLayoutDesign(db, {
        siteId: 'sit_1',
        base: { settings: stored as never, places: {} },
        revision: 0,
        userId: 'usr_1',
        document: {
          v: 1,
          floors: [floor],
          stationStyles: { sta_here: 'ac_wall_box' },
          ...(settings == null ? {} : { settings }),
        },
      });
    const storedStall = { siteType: 'office_retail', mounting: 'stall' };
    const storedWall = { siteType: 'office_retail', mounting: 'wall' };

    // Stored stall, the design hangs the chargers on the wall: a wall box fits.
    const wallOverStall = fakeDb(world());
    await save(wallOverStall.db, storedStall, { mounting: 'wall' });
    const doc = wallOverStall.writes[0]?.values['document'] as Record<string, unknown>;
    expect(doc['stationStyles']).toEqual({ sta_here: 'ac_wall_box' });
    expect(doc['settings']).toEqual({ mounting: 'wall' });

    // Stored wall, the design puts the chargers on posts: a wall box is refused.
    const stallOverWall = fakeDb(world());
    const err = await save(stallOverWall.db, storedWall, { mounting: 'stall' }).catch(
      (e: unknown) => e,
    );
    expect((err as SiteLayoutDesignInvalidError).details).toMatchObject({ problem: 'facade' });
    expect(stallOverWall.writes).toEqual([]);

    // The design sets no mounting: the stored one decides.
    const storedOnly = fakeDb(world());
    await save(storedOnly.db, storedWall, { chargers: 4 });
    const storedDoc = storedOnly.writes[0]?.values['document'] as Record<string, unknown>;
    expect(storedDoc['stationStyles']).toEqual({ sta_here: 'ac_wall_box' });
    const storedStallOnly = fakeDb(world());
    const refused = await save(storedStallOnly.db, storedStall, undefined).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(SiteLayoutDesignInvalidError);
  });

  it('checks the design with the hidden power equipment put back, before it stores it', async () => {
    const item = (kind: string, refId: string) => ({
      id: `${kind}-${refId}`,
      kind,
      refId,
      at: { x: 1, z: 1 },
      angleDeg: 0,
      readOnly: kind === 'station',
      hidden: false,
    });
    const document = { v: 1, floors: [{ ...floor, equipment: [item('transformer', 'tfm_1')] }] };
    const { db, writes } = fakeDb(
      new Map<unknown, unknown[][]>([[siteLayoutDesigns, [[{ revision: 1, document }]]]]),
    );
    // As many as a floor may hold; the transformer put back is one too many.
    const equipment = Array.from({ length: 5000 }, (_, i) => item('station', `sta_${String(i)}`));
    const err = await saveSiteLayoutDesign(db, {
      siteId: 'sit_1',
      revision: 1,
      userId: 'usr_1',
      equipmentHidden: true,
      document: { v: 1, floors: [{ ...floor, equipment }] },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SiteLayoutDesignInvalidError);
    expect(writes).toEqual([]);
  });

  it('refuses design layout values outside their range, writing nothing', async () => {
    const { db, writes } = fakeDb(new Map<unknown, unknown[][]>([[siteLayoutDesigns, [[]]]]));
    const err = await saveSiteLayoutDesign(db, {
      siteId: 'sit_1',
      revision: 0,
      userId: 'usr_1',
      document: { v: 1, floors: [floor], settings: { spotsPerRow: 0 } },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SiteLayoutDesignInvalidError);
    expect((err as SiteLayoutDesignInvalidError).field).toBe('settings.spotsPerRow');
    expect(writes).toEqual([]);
  });

  it('drops a stored style that stopped fitting and refuses the same style newly picked', async () => {
    const storedDoc = { v: 1, floors: [floor], stationStyles: { sta_here: 'ac_twin_post' } };
    const stored = { revision: 2, updatedBy: 'usr_1', document: storedDoc, updatedAt: at };
    // The station lost its second EVSE after the save: the twin post fits no more.
    const world = (): Map<unknown, unknown[][]> =>
      new Map<unknown, unknown[][]>([
        [siteLayoutDesigns, [[stored]]],
        [chargingStations, [[{ id: 'sta_here' }]]],
        [evses, [[{ id: 'evs_1', stationId: 'sta_here', evseId: 1, unitId: null }]]],
        [connectors, [[{ evseId: 'evs_1', ...ac() }]]],
        ['update:true', [[{ revision: 3, updatedAt: at }]]],
      ]);
    const kept = fakeDb(world());
    await saveSiteLayoutDesign(kept.db, {
      siteId: 'sit_1',
      revision: 2,
      userId: 'usr_1',
      document: storedDoc,
    });
    const doc = kept.writes[0]?.values['document'] as Record<string, unknown>;
    expect(doc['stationStyles']).toEqual({});

    const picked = fakeDb(world());
    const err = await saveSiteLayoutDesign(picked.db, {
      siteId: 'sit_1',
      revision: 2,
      userId: 'usr_1',
      document: { ...storedDoc, stationStyles: { sta_here: 'ac_pedestal_tall' } },
    }).catch((e: unknown) => e);
    expect((err as SiteLayoutDesignInvalidError).details).toMatchObject({
      stationId: 'sta_here',
      problem: 'evses',
    });
    expect(picked.writes).toEqual([]);
  });

  it('refuses every save over a stored design this release cannot read, writing nothing', async () => {
    const stored = {
      revision: 7,
      updatedBy: 'usr_2',
      document: { v: 2, floors: [floor] },
      updatedAt: at,
    };
    for (const revision of [7, 0]) {
      const { db, writes } = fakeDb(
        new Map<unknown, unknown[][]>([[siteLayoutDesigns, [[stored]]]]),
      );
      const err = await saveSiteLayoutDesign(db, {
        siteId: 'sit_1',
        revision,
        userId: 'usr_1',
        document: { v: 1, floors: [floor] },
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SiteLayoutDesignStaleError);
      expect(err).toMatchObject({ currentRevision: 7, unreadable: true });
      expect(writes).toEqual([]);
    }
  });

  it('answers the floor plan objects the save deleted, and deletes none on a stale save', async () => {
    const removed = [{ s3Key: 'sites/sit_1/floor-plans/x-plan.png', s3Bucket: 'b' }];
    const ok = fakeDb(
      new Map<unknown, unknown[][]>([
        [siteLayoutDesigns, [[]]],
        ['insert:true', [[{ revision: 1, updatedAt: at }]]],
        ['delete', [removed]],
      ]),
    );
    const saved = await saveSiteLayoutDesign(ok.db, {
      siteId: 'sit_1',
      revision: 0,
      userId: 'usr_1',
      document: { v: 1, floors: [floor] },
    });
    expect(saved.removedFloorPlans).toEqual(removed);
    expect(ok.writes.map((w) => w.kind)).toEqual(['insert', 'update', 'delete']);
    expect(ok.writes[2]?.values).toEqual({ floorPlans: true });

    const stale = fakeDb(
      new Map<unknown, unknown[][]>([
        [
          siteLayoutDesigns,
          [[], [{ revision: 1, updatedBy: 'usr_2', document: {}, updatedAt: at }]],
        ],
        ['insert:true', [[]]],
        ['delete', [removed]],
      ]),
    );
    await expect(
      saveSiteLayoutDesign(stale.db, {
        siteId: 'sit_1',
        revision: 0,
        userId: 'usr_1',
        document: { v: 1, floors: [floor] },
      }),
    ).rejects.toBeInstanceOf(SiteLayoutDesignStaleError);
    expect(stale.writes.map((w) => w.kind)).toEqual(['insert']);
  });

  it('refuses a floor plan picture that is not one of the site', async () => {
    const planId = '0b6d0f7e-4a51-4c1c-9f1e-2f0c5e7d9a10';
    const { db, writes } = fakeDb(
      new Map<unknown, unknown[][]>([
        [siteLayoutDesigns, [[]]],
        [siteLayoutFloorPlans, [[]]],
      ]),
    );
    const plan = {
      imageKey: planId,
      widthPx: 100,
      heightPx: 100,
      calibration: null,
      opacity: 1,
      locked: false,
    };
    const err = await saveSiteLayoutDesign(db, {
      siteId: 'sit_1',
      revision: 0,
      userId: 'usr_1',
      document: { v: 1, floors: [{ ...floor, plan }] },
    }).catch((e: unknown) => e);
    expect((err as SiteLayoutDesignInvalidError).field).toBe('floors.plan');
    expect(writes).toEqual([]);
  });

  it('refuses a revision out of range', async () => {
    const { db } = fakeDb(new Map());
    for (const revision of [-1, 1.5, 2 ** 31]) {
      await expect(
        saveSiteLayoutDesign(db, { siteId: 's', revision, userId: 'u', document: {} }),
      ).rejects.toMatchObject({ field: 'revision' });
    }
  });

  it('updates from the sent revision and reports the one it replaced', async () => {
    const stored = {
      revision: 3,
      updatedBy: 'usr_2',
      document: { v: 1, floors: [floor] },
      updatedAt: at,
    };
    const { db, writes } = fakeDb(
      new Map<unknown, unknown[][]>([
        [siteLayoutDesigns, [[stored]]],
        ['update:true', [[{ revision: 4, updatedAt: at }]]],
      ]),
    );
    const saved = await saveSiteLayoutDesign(db, {
      siteId: 'sit_1',
      revision: 3,
      userId: 'usr_1',
      document: { v: 1, floors: [floor] },
    });
    expect(saved.before).toEqual({ revision: 3 });
    expect(writes[0]?.values).toMatchObject({ revision: 4, updatedBy: 'usr_1', schemaVersion: 1 });
  });

  it('returns the stored row for a retry and refuses any other stale save', async () => {
    const document = { v: 1, floors: [floor] };
    const landed = { revision: 4, updatedBy: 'usr_1', document, updatedAt: at };
    const retry = fakeDb(
      new Map<unknown, unknown[][]>([
        [siteLayoutDesigns, [[landed], [landed]]],
        ['update:true', [[]]],
      ]),
    );
    await expect(
      saveSiteLayoutDesign(retry.db, { siteId: 'sit_1', revision: 3, userId: 'usr_1', document }),
    ).resolves.toMatchObject({ revision: 4, before: { revision: 3 }, retried: true });

    const other = fakeDb(
      new Map<unknown, unknown[][]>([
        [siteLayoutDesigns, [[landed], [landed]]],
        ['update:true', [[]]],
      ]),
    );
    const err = await saveSiteLayoutDesign(other.db, {
      siteId: 'sit_1',
      revision: 3,
      userId: 'usr_2',
      document,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SiteLayoutDesignStaleError);
    expect((err as SiteLayoutDesignStaleError).currentRevision).toBe(4);
  });

  it('keeps an element a newer release stored, and refuses a new one it cannot read', async () => {
    const newer = { kind: 'hologram', v: 99, id: 'x' };
    const stored = {
      revision: 1,
      updatedBy: 'usr_1',
      document: { v: 1, floors: [{ ...floor, elements: [newer] }] },
      updatedAt: at,
    };
    const ok = fakeDb(
      new Map<unknown, unknown[][]>([
        [siteLayoutDesigns, [[stored]]],
        ['update:true', [[{ revision: 2, updatedAt: at }]]],
      ]),
    );
    const doc = { v: 1, floors: [{ ...floor, elements: [newer] }] };
    await expect(
      saveSiteLayoutDesign(ok.db, { siteId: 's', revision: 1, userId: 'usr_1', document: doc }),
    ).resolves.toMatchObject({ counts: { floors: 1, elements: 1 } });
    expect(
      canonicalJson((ok.writes[0]?.values['document'] as typeof doc).floors[0]?.elements),
    ).toBe(canonicalJson([newer]));

    const fresh = fakeDb(new Map<unknown, unknown[][]>([[siteLayoutDesigns, [[]]]]));
    await expect(
      saveSiteLayoutDesign(fresh.db, { siteId: 's', revision: 0, userId: 'usr_1', document: doc }),
    ).rejects.toBeInstanceOf(SiteLayoutDesignInvalidError);
  });
});

describe('saveSiteLayoutDesign: equipment and EVSE spaces', () => {
  const eq = (
    kind: string,
    refId: string,
    readOnly = kind === 'station',
  ): Record<string, unknown> => ({
    id: `${kind}:${refId}`,
    kind,
    refId,
    at: { x: 1, z: 1 },
    angleDeg: 0,
    readOnly,
    hidden: false,
  });
  const world = (extra: Array<[unknown, unknown[][]]> = []): Map<unknown, unknown[][]> =>
    new Map<unknown, unknown[][]>([
      [siteLayoutDesigns, [[]]],
      [chargingStations, [[{ id: 'sta_here' }]]],
      [
        evses,
        [
          [
            { id: 'evs_1', stationId: 'sta_here', evseId: 1, unitId: null },
            { id: 'evs_2', stationId: 'sta_here', evseId: 2, unitId: null },
          ],
        ],
      ],
      [connectors, [[]]],
      [transformers, [[{ id: 'tfm_here' }]]],
      [panels, [[]]],
      [
        siteEnergyAssets,
        [
          [
            { id: 'ena_bat', type: 'battery' },
            { id: 'ena_sun', type: 'solar' },
          ],
        ],
      ],
      ['insert:true', [[{ revision: 1, updatedAt: at }]]],
      ...extra,
    ]);
  const save = (db: SiteLayoutDesignDb, f: Record<string, unknown>, extraDoc = {}) =>
    saveSiteLayoutDesign(db, {
      siteId: 'sit_1',
      revision: 0,
      userId: 'usr_1',
      document: { v: 1, floors: [{ ...floor, ...f }], ...extraDoc },
    });

  it('drops equipment, EVSE spaces, group entries and pins of what is not of the site', async () => {
    const { db, writes } = fakeDb(world());
    await save(db, {
      equipment: [
        eq('station', 'sta_here'),
        eq('station', 'sta_here#u2'),
        eq('station', 'sta_other'),
        eq('transformer', 'tfm_here'),
        eq('transformer', 'tfm_other'),
        eq('battery', 'ena_bat'),
        eq('battery', 'ena_sun'),
        eq('solar_canopy', 'ena_sun'),
        eq('panel', 'pnl_other'),
      ],
      evseSpaces: [
        { stationId: 'sta_here', evseId: 1, spaceId: 's1' },
        { stationId: 'sta_here#u2', evseId: 2, spaceId: 's2' },
        { stationId: 'sta_other', evseId: 1, spaceId: 's3' },
      ],
      groups: [
        { id: 'g1', itemIds: ['eq:station:sta_here', 'eq:station:sta_other'] },
        {
          id: 'g2',
          itemIds: ['eq:transformer:tfm_here', 'eq:battery:ena_bat', 'eq:panel:pnl_other'],
        },
      ],
      pinned: ['eq:station:sta_other', 'eq:transformer:tfm_here'],
    });
    const stored = (writes[0]?.values['document'] as { floors: Array<Record<string, unknown>> })
      .floors[0];
    expect((stored?.['equipment'] as Array<{ id: string }>).map((q) => q.id)).toEqual([
      'station:sta_here',
      'station:sta_here#u2',
      'transformer:tfm_here',
      'battery:ena_bat',
      'solar_canopy:ena_sun',
    ]);
    expect(stored?.['evseSpaces']).toEqual([
      { stationId: 'sta_here', evseId: 1, spaceId: 's1' },
      { stationId: 'sta_here#u2', evseId: 2, spaceId: 's2' },
    ]);
    expect(stored?.['groups']).toEqual([
      { id: 'g2', itemIds: ['eq:transformer:tfm_here', 'eq:battery:ena_bat'] },
    ]);
    expect(stored?.['pinned']).toEqual(['eq:transformer:tfm_here']);
  });

  it('refuses read-only equipment other than a station, and a station that is not read-only', async () => {
    for (const q of [eq('transformer', 'tfm_here', true), eq('station', 'sta_here', false)]) {
      const { db, writes } = fakeDb(world());
      const err = await save(db, { equipment: [q] }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(SiteLayoutDesignInvalidError);
      expect((err as SiteLayoutDesignInvalidError).field).toBe('floors[0].equipment[0].readOnly');
      expect(writes).toEqual([]);
    }
  });

  it('refuses an EVSE space naming an EVSE its station does not have', async () => {
    const { db, writes } = fakeDb(world());
    const err = await save(db, {
      evseSpaces: [{ stationId: 'sta_here', evseId: 3, spaceId: 's1' }],
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SiteLayoutDesignInvalidError);
    expect(err).toMatchObject({
      field: 'floors.evseSpaces',
      details: { floorId: 'f1', stationId: 'sta_here', evseId: 3 },
    });
    expect(writes).toEqual([]);
  });

  it('drops a stored EVSE space whose EVSE left its station', async () => {
    const space3 = { stationId: 'sta_here', evseId: 3, spaceId: 's1' };
    const stored = {
      revision: 1,
      updatedBy: 'usr_1',
      document: { v: 1, floors: [{ ...floor, evseSpaces: [space3] }] },
      updatedAt: at,
    };
    const { db, writes } = fakeDb(
      world([
        [siteLayoutDesigns, [[stored]]],
        ['update:true', [[{ revision: 2, updatedAt: at }]]],
      ]),
    );
    await saveSiteLayoutDesign(db, {
      siteId: 'sit_1',
      revision: 1,
      userId: 'usr_1',
      document: { v: 1, floors: [{ ...floor, name: 'Renamed', evseSpaces: [space3] }] },
    });
    const doc = writes[0]?.values['document'] as { floors: Array<{ evseSpaces: unknown[] }> };
    expect(doc.floors[0]?.evseSpaces).toEqual([]);
  });
});
