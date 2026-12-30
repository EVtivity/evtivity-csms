// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { readFileSync } from 'node:fs';
import { describe, expect, inject, it } from 'vitest';
import {
  checkDesignForWrite,
  skippedToStore,
  designToStored,
  readDesign,
  MAX_DESIGN_POINTS,
  type KeptElement,
} from '../../site-layout-design/design.js';
import { MAX_COORD_M, MAX_POINTS, MAX_SIZE_M } from '../../site-layout-design/geometry.js';
import { readDraft } from '../../site-layout-design/draft.js';
import { CURRENT_VERSION, type UpgraderChains } from '../../site-layout-design/versions.js';

declare module 'vitest' {
  export interface ProvidedContext {
    coverageRun: boolean;
  }
}

const stored = JSON.parse(
  readFileSync(new URL('../fixtures/site-layout-design/elements-v1.json', import.meta.url), 'utf8'),
) as Array<Record<string, unknown>>;

const space = (): Record<string, unknown> =>
  structuredClone(stored.find((e) => e['kind'] === 'parking_space') ?? {});

const floor = (id: string, elements: unknown[] = []): Record<string, unknown> => ({
  id,
  name: 'Ground',
  level: 0,
  facingDeg: 0,
  elements,
  equipment: [],
  evseSpaces: [],
  plan: null,
});

const design = (
  floors: unknown[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  v: 1,
  floors,
  ...extra,
});

/** A version 0 parking space kept its number as `number`; v1 calls it `spaceNumber`. */
const V0_SPACE = {
  id: 'old-1',
  kind: 'parking_space',
  v: 0,
  geometry: { type: 'rect', center: { x: 1, z: 2 }, widthM: 2.6, depthM: 5.5, angleDeg: 0 },
  stallAngle: 90,
  number: '7',
};
const CHAINS: UpgraderChains = {
  parking_space: {
    0: ({ number, ...rest }) => ({ ...rest, ...(number != null ? { spaceNumber: number } : {}) }),
  },
};

/** An element a newer release wrote: a field this release does not know. */
const NEWER = { ...space(), id: 'new-1', v: 2, glow: { color: 'teal', strength: 0.4 } };
const UNKNOWN_KIND = { id: 'k-1', kind: 'hover_pad', v: 1, at: { x: 1, z: 1 } };

const kept = (raw: unknown, floorId = 'f1'): KeptElement => ({ floorId, raw });

describe('checkDesignForWrite: document shape', () => {
  it('refuses what is not a design, naming the field', () => {
    expect(checkDesignForWrite(null)).toMatchObject({ ok: false, field: 'document' });
    expect(checkDesignForWrite(design([]))).toMatchObject({ ok: false, field: 'floors' });
    expect(checkDesignForWrite({ ...design([floor('f1')]), v: 2 })).toMatchObject({
      ok: false,
      field: 'v',
    });
    expect(checkDesignForWrite(design([floor('f1')], { siteKey: 'x' }))).toMatchObject({
      ok: false,
    });
    for (const siteType of ['', 'office', 'Parking_Lot', 'x'.repeat(40)]) {
      expect(checkDesignForWrite(design([floor('f1')], { siteType }))).toMatchObject({
        ok: false,
        field: 'siteType',
      });
    }
    for (const siteType of ['blank', 'depot', 'campus']) {
      expect(checkDesignForWrite(design([floor('f1')], { siteType })).ok).toBe(true);
    }
    expect(checkDesignForWrite(design([{ ...floor('f1'), name: ' ' }]))).toMatchObject({
      ok: false,
      field: 'floors[0].name',
    });
  });

  it('refuses two floors with the same id', () => {
    expect(checkDesignForWrite(design([floor('f1'), floor('f2'), floor('f1')]))).toMatchObject({
      ok: false,
      field: 'floors[2].id',
      detail: 'two floors share an id',
    });
  });

  it('accepts a design with every v1 element and its styles', () => {
    const doc = design([floor('f1', stored)], {
      siteType: 'office_retail',
      stationStyles: { sta_1: 'ac_pedestal' },
      controllerStyles: { lc_1: 'wall_enclosure' },
    });
    const r = checkDesignForWrite(doc);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.design).toEqual(doc);
  });
});

describe('checkDesignForWrite: the design layout values', () => {
  it('stores the layout values the design sets', () => {
    const settings = { spotsPerRow: 12, rows: 4, facingDeg: 90, mounting: 'stall' };
    const r = checkDesignForWrite(design([floor('f1')], { settings }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.design.settings).toEqual(settings);
    expect(checkDesignForWrite(design([floor('f1')], { settings: {} })).ok).toBe(true);
  });

  it('refuses a value outside its range, an unknown field and an empty depot', () => {
    expect(checkDesignForWrite(design([floor('f1')], { settings: { rows: 0 } }))).toMatchObject({
      ok: false,
      field: 'settings.rows',
    });
    expect(
      checkDesignForWrite(design([floor('f1')], { settings: { facingDeg: 45 } })),
    ).toMatchObject({ ok: false, field: 'settings.facingDeg' });
    expect(
      checkDesignForWrite(design([floor('f1')], { settings: { mounting: 'roof' } })),
    ).toMatchObject({ ok: false, field: 'settings.mounting' });
    expect(
      checkDesignForWrite(design([floor('f1')], { settings: { transformers: [] } })),
    ).toMatchObject({ ok: false, field: 'settings' });
    expect(
      checkDesignForWrite(design([floor('f1')], { settings: { busBays: 0, truckLanes: 0 } })),
    ).toMatchObject({ ok: false, field: 'settings.truckLanes' });
  });

  it('reads the design layout values back', () => {
    const r = readDesign(design([floor('f1')], { settings: { chargers: 3 } }));
    expect(r.ok && r.design.settings).toEqual({ chargers: 3 });
  });
});

describe('checkDesignForWrite: elements', () => {
  it('stores an older element upgraded to the current version', () => {
    const r = checkDesignForWrite(design([floor('f1', [V0_SPACE])]), [], { chains: CHAINS });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [el] = r.design.floors[0]?.elements ?? [];
    expect(el).toEqual({
      id: 'old-1',
      kind: 'parking_space',
      v: 1,
      geometry: V0_SPACE.geometry,
      stallAngle: 90,
      spaceNumber: '7',
    });
  });

  it('refuses an older element without an upgrader', () => {
    expect(checkDesignForWrite(design([floor('f1', [space(), V0_SPACE])]))).toMatchObject({
      ok: false,
      field: 'floors[0].elements[1]',
      detail: 'parking_space has no upgrader from v0',
    });
  });

  it('refuses an invalid element at the current version', () => {
    const bad = { ...space(), stallAngle: 33 };
    expect(checkDesignForWrite(design([floor('f1', [bad])]))).toMatchObject({
      ok: false,
      field: 'floors[0].elements[0]',
    });
  });

  it('refuses a newer element or an unknown kind that was not stored before', () => {
    expect(checkDesignForWrite(design([floor('f1', [NEWER])]))).toMatchObject({
      ok: false,
      field: 'floors[0].elements[0]',
      detail: 'parking_space v2 is newer than v1',
    });
    expect(checkDesignForWrite(design([floor('f1', [UNKNOWN_KIND])]))).toMatchObject({
      ok: false,
      field: 'floors[0].elements[0]',
    });
    const changed = { ...NEWER, glow: { color: 'red', strength: 0.4 } };
    expect(checkDesignForWrite(design([floor('f1', [changed])]), [kept(NEWER)])).toMatchObject({
      ok: false,
      field: 'floors[0].elements[0]',
    });
  });

  it('keeps a stored newer element and an unknown kind byte-equal', () => {
    const { glow, ...rest } = NEWER;
    const reordered = { glow: { strength: glow.strength, color: glow.color }, ...rest };
    const doc = design([floor('f1', [space(), reordered, UNKNOWN_KIND])]);
    const r = checkDesignForWrite(doc, [kept(UNKNOWN_KIND), kept(NEWER)]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const elements = r.design.floors[0]?.elements ?? [];
    expect(elements).toHaveLength(3);
    expect(elements[1]).toBe(reordered);
    expect(JSON.stringify(elements[2])).toBe(JSON.stringify(UNKNOWN_KIND));
  });

  it('refuses a kept element that this release can read but is invalid', () => {
    const bad = { ...space(), stallAngle: 33 };
    expect(checkDesignForWrite(design([floor('f1', [bad])]), [kept(bad)])).toMatchObject({
      ok: false,
    });
  });

  it('uses the given current versions', () => {
    const current = { ...CURRENT_VERSION, parking_space: 2 };
    const chains: UpgraderChains = { parking_space: { 1: (raw) => raw } };
    const r = checkDesignForWrite(design([floor('f1', [space()])]), [], { chains, current });
    expect(r.ok && r.design.floors[0]?.elements[0]).toMatchObject({ v: 2 });
    expect(checkDesignForWrite(design([floor('f1', [space()])]), [], { current })).toMatchObject({
      ok: false,
      detail: 'parking_space has no upgrader from v1',
    });
  });
});

describe('checkDesignForWrite: element ids and kept copies', () => {
  it('refuses two elements of one floor with the same id, and allows it on two floors', () => {
    const a = space();
    expect(checkDesignForWrite(design([floor('f1', [a, { ...a }])]))).toMatchObject({
      ok: false,
      field: 'floors[0].elements[1].id',
      detail: 'two elements of the floor share an id',
    });
    expect(checkDesignForWrite(design([floor('f1', [a]), floor('f2', [{ ...a }])])).ok).toBe(true);
  });

  it('uses each stored copy of an unreadable element once', () => {
    const second = { ...UNKNOWN_KIND, id: 'k-2' };
    expect(
      checkDesignForWrite(design([floor('f1', [UNKNOWN_KIND, second])]), [kept(UNKNOWN_KIND)]),
    ).toMatchObject({ ok: false, field: 'floors[0].elements[1]' });
    const twice = design([floor('f1', [NEWER]), floor('f2', [NEWER])]);
    expect(checkDesignForWrite(twice, [kept(NEWER)])).toMatchObject({
      ok: false,
      field: 'floors[1].elements[0]',
    });
    expect(checkDesignForWrite(twice, [kept(NEWER), kept(NEWER, 'f2')]).ok).toBe(true);
    // A stored element without an id (the id check cannot catch its copy).
    const noId = { kind: 'hover_pad', v: 1, at: { x: 1, z: 1 } };
    expect(checkDesignForWrite(design([floor('f1', [noId, noId])]), [kept(noId)])).toMatchObject({
      ok: false,
      field: 'floors[0].elements[1]',
    });
    expect(
      checkDesignForWrite(design([floor('f1', [noId, noId])]), [kept(noId), kept(noId)]).ok,
    ).toBe(true);
  });

  it('keeps an unreadable element only on the floor it was stored on', () => {
    const moved = design([floor('f1'), floor('f2', [NEWER])]);
    expect(checkDesignForWrite(moved, [kept(NEWER, 'f1')])).toMatchObject({
      ok: false,
      field: 'floors[1].elements[0]',
    });
  });
});

describe('checkDesignForWrite: shape point cap', () => {
  // Measured 2026-12-17 (Apple silicon laptop): 450 to 550 ms for 400 polygons of
  // 500 points, every crossing check run; the budget leaves room for a slower CI.
  const TIME_BUDGET_MS = 2_000;

  /** A closed outline of `n` points on a circle (no crossings), as an area polygon. */
  const area = (id: string, n: number): Record<string, unknown> => ({
    id,
    kind: 'paved_area',
    v: 1,
    geometry: {
      type: 'polygon',
      points: Array.from({ length: n }, (_, i) => ({
        x: Math.round(Math.cos((2 * Math.PI * i) / n) * 400 * 1000) / 1000,
        z: Math.round(Math.sin((2 * Math.PI * i) / n) * 400 * 1000) / 1000,
      })),
    },
  });

  it('refuses a design over the cap before any shape check runs', () => {
    const over = MAX_DESIGN_POINTS / 500 + 1;
    const doc = design([
      floor(
        'f1',
        Array.from({ length: over }, (_, i) => area(`a${String(i)}`, 500)),
      ),
    ]);
    const started = performance.now();
    expect(checkDesignForWrite(doc)).toMatchObject({
      ok: false,
      field: 'floors',
      detail: `the design holds more than ${String(MAX_DESIGN_POINTS)} shape points`,
    });
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('checks a design at the cap within the time budget', () => {
    const count = MAX_DESIGN_POINTS / 500;
    const withShapes = (shapes: number) =>
      design([
        floor(
          'f1',
          Array.from({ length: shapes }, (_, i) => area(`a${String(i)}`, 500)),
        ),
      ]);
    /** The CPU time of one check, ms: what else the machine does meanwhile does not count. */
    const checkMs = (doc: ReturnType<typeof withShapes>): number => {
      const before = process.threadCpuUsage();
      const { ok } = checkDesignForWrite(doc);
      const { user, system } = process.threadCpuUsage(before);
      expect(ok).toBe(true);
      return (user + system) / 1000;
    };
    const [whole, half] = [withShapes(count), withShapes(count / 2)];
    let [full, halved] = [Infinity, Infinity];
    // In turn, so a slow moment of the machine meets both sizes. The fastest of each counts.
    for (let i = 0; i < 5; i++) {
      full = Math.min(full, checkMs(whole));
      halved = Math.min(halved, checkMs(half));
    }
    // Twice the shapes take about twice as long, on every machine: four times would be quadratic.
    expect(full / halved).toBeLessThan(3);
    // Measuring coverage slows the check many times over: seconds say nothing then.
    if (!inject('coverageRun')) expect(full).toBeLessThan(TIME_BUDGET_MS);
  }, 60_000);
});

describe('readDesign', () => {
  it('reads a design and keeps every unreadable element with its floor', () => {
    const doc = design([floor('f1', [space(), NEWER]), floor('f2', [UNKNOWN_KIND])]);
    const r = readDesign(doc);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.design.floors.map((f) => f.elements.length)).toEqual([1, 0]);
    expect(r.skipped.map((s) => [s.floorId, s.reason])).toEqual([
      ['f1', 'newer_version'],
      ['f2', 'unknown_kind'],
    ]);
    const back = designToStored(r.design, r.skipped);
    expect(back).toEqual(doc);
  });

  it('upgrades older elements on read', () => {
    const r = readDesign(design([floor('f1', [V0_SPACE])]), CHAINS);
    expect(r.ok && r.design.floors[0]?.elements[0]).toMatchObject({ v: 1, spaceNumber: '7' });
  });

  it('refuses a document that is not a design or repeats a floor id', () => {
    expect(readDesign({ v: 1 }).ok).toBe(false);
    expect(readDesign(design([floor('f1'), floor('f1')]))).toEqual({
      ok: false,
      reason: 'two floors share an id',
    });
  });

  it('accepts what checkDesignForWrite stored', () => {
    const w = checkDesignForWrite(design([floor('f1', [space(), NEWER])]), [kept(NEWER)]);
    expect(w.ok).toBe(true);
    if (!w.ok) return;
    const r = readDesign(w.design);
    expect(r.ok && r.skipped.map((s) => s.raw)).toEqual([NEWER]);
  });
});

describe('readDraft', () => {
  const draft = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    ...design([floor('f1', [space()])]),
    siteKey: 'sit_1',
    savedAt: '2026-12-17T10:00:00.000Z',
    ...extra,
  });

  it('reads a draft saved before the base revision', () => {
    const r = readDraft(draft());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.draft.baseRevision).toBeUndefined();
  });

  it('reads the base revision and refuses a negative or fractional one', () => {
    const r = readDraft(draft({ baseRevision: 4 }));
    expect(r.ok && r.draft.baseRevision).toBe(4);
    expect(readDraft(draft({ baseRevision: -1 })).ok).toBe(false);
    expect(readDraft(draft({ baseRevision: 1.5 })).ok).toBe(false);
  });

  it('refuses a draft without its browser fields', () => {
    expect(readDraft(design([floor('f1')])).ok).toBe(false);
  });
});

describe('checkDesignForWrite: why it refuses, for the page', () => {
  const area = (points: Array<[number, number]>) => ({
    id: 'a-1',
    kind: 'paved_area',
    v: 1,
    geometry: { type: 'polygon', points: points.map(([x, z]) => ({ x, z })) },
  });
  const wall = (points: Array<[number, number]>, widthM = 0.2) => ({
    id: 'w-1',
    kind: 'wall',
    v: 1,
    heightM: 2,
    geometry: { type: 'polyline', widthM, points: points.map(([x, z]) => ({ x, z })) },
  });
  const ring = Array.from({ length: MAX_POINTS + 1 }, (_, i): [number, number] => {
    const a = (i / (MAX_POINTS + 1)) * 2 * Math.PI;
    return [100 * Math.cos(a), 100 * Math.sin(a)];
  });

  it.each([
    [
      'crosses',
      area([
        [0, 0],
        [10, 10],
        [10, 0],
        [0, 10],
      ]),
    ],
    [
      'noArea',
      area([
        [0, 0],
        [5, 0],
        [10, 0],
      ]),
    ],
    [
      'noLength',
      wall([
        [3, 3],
        [3, 3],
      ]),
    ],
    [
      'tooFar',
      wall([
        [0, 0],
        [MAX_COORD_M + 1, 0],
      ]),
    ],
    [
      'tooLarge',
      wall(
        [
          [0, 0],
          [5, 0],
        ],
        MAX_SIZE_M + 1,
      ),
    ],
    ['tooManyCorners', area(ring)],
    ['other', { ...space(), id: 'p-1', kind: 'parking_space', stallAngle: 33 }],
  ])('names the item and the reason: %s', (reason, el) => {
    const r = checkDesignForWrite(
      design([floor('f0'), floor('f1', [{ ...space(), id: 'ok' }, el])]),
    );
    expect(r).toMatchObject({
      ok: false,
      refusal: { reason, floorId: 'f1', elementId: el.id, kind: el.kind },
    });
  });

  it('tells a drawing that is too large from one it cannot read', () => {
    const many = Array.from({ length: 201 }, (_, i) => floor(`f${String(i)}`));
    expect(checkDesignForWrite(design(many))).toMatchObject({ refusal: { reason: 'tooMuch' } });
    expect(checkDesignForWrite(design([]))).toMatchObject({ refusal: { reason: 'unknown' } });
  });

  it('sends back only the unreadable elements the server holds', () => {
    const crossed = area([
      [0, 0],
      [10, 10],
      [10, 0],
      [0, 10],
    ]);
    const skippedOf = (els: unknown[]) => {
      const r = readDesign(design([floor('f1', els)]));
      return r.ok ? r.skipped : [];
    };
    const opened = skippedOf([NEWER, UNKNOWN_KIND, crossed]);
    expect(opened).toHaveLength(3);
    // The kind was in an imported file only, and the server never stores a crossed area.
    expect(skippedToStore(opened, skippedOf([NEWER, crossed])).map((s) => s.raw)).toEqual([NEWER]);
  });
});
