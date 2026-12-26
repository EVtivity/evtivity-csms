// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where the stations of a site stand before anybody moves them
// (site-layout-generate/arrange.ts).

import { describe, expect, inject, it } from 'vitest';
import {
  automaticLotSteps,
  bayInLayout,
  bayToPosition,
  effectiveLayoutSettings,
  freeFootprintsOverlap,
  layoutCapacity,
  layoutStationCountsOfKinds,
  lotExtentM,
  positionToBay,
  ROW_REACH_M,
  type LayoutPowerEquipment,
  type LayoutStationKind,
} from '../site-layout.js';
import { siteDimensions, type SiteRegion } from '../site-region.js';
import {
  arrangeStations,
  type ArrangeInput,
  type ArrangedStation,
  type StationPlace,
} from '../site-layout-generate/index.js';

declare module 'vitest' {
  export interface ProvidedContext {
    coverageRun: boolean;
  }
}

const dims = siteDimensions('us');
const REGIONS: readonly SiteRegion[] = ['us', 'de', 'eu'];
const NONE: LayoutPowerEquipment = { transformers: [], energyAssets: [] };
const DC: LayoutStationKind = { charging: 'dc', depot: null, ports: 1 };
const AC: LayoutStationKind = { charging: 'ac', depot: null, ports: 1 };
const BUS: LayoutStationKind = { charging: 'dc', depot: 'bus', ports: 1 };
const TRUCK: LayoutStationKind = { charging: 'dc', depot: 'truck', ports: 1 };

const list = (...kinds: Array<LayoutStationKind | undefined>): ArrangedStation[] =>
  kinds.map((kind, i) => ({ id: `s${String(i)}`, kind, evseCount: 1 }));

const input = (extra: Partial<ArrangeInput> = {}): ArrangeInput => ({
  siteType: 'parking_lot',
  chargerPlacement: 'islands',
  stations: [],
  equipment: NONE,
  carportRows: new Map(),
  dims,
  base: null,
  ...extra,
});

const bays = (places: Map<string, StationPlace>) =>
  [...places.values()].map((p) => positionToBay(p));

describe('arrangeStations', () => {
  it('draws a site without stations as the default parking lot', () => {
    expect(arrangeStations(input())).toEqual({ settings: null, places: new Map() });
  });

  it('gives every station its own spot and the same places on every read', () => {
    const stations = list(DC, AC, undefined, DC, AC);
    const a = arrangeStations(input({ stations }));
    const keys = bays(a.places).map((b) => `${String(b.col)}:${String(b.row)}`);
    expect(a.places.size).toBe(5);
    expect(new Set(keys).size).toBe(5);
    expect(arrangeStations(input({ stations }))).toEqual(a);
  });

  it('keeps the places of the stations before when one is added', () => {
    const before = arrangeStations(input({ stations: list(AC, AC, AC) }));
    const after = arrangeStations(input({ stations: list(AC, AC, AC, AC) }));
    for (const [id, at] of before.places) expect(after.places.get(id)).toEqual(at);
  });

  it('keeps AC and DC apart on a parking lot, whatever the order they were added in', () => {
    const { places } = arrangeStations(input({ stations: list(DC, AC, DC, AC) }));
    const [d0, a0, d1, a1] = bays(places);
    expect(d1?.row).toBe(d0?.row);
    expect(a1?.row).toBe(a0?.row);
    expect(a0?.row).not.toBe(d0?.row);
  });

  it('puts the stations of a depot into bus bays and truck lanes by their connectors', () => {
    const { places } = arrangeStations(
      input({ siteType: 'depot', stations: list(BUS, TRUCK, BUS, TRUCK) }),
    );
    const [b0, t0, b1, t1] = bays(places);
    expect([b0?.row, b1?.row]).toEqual([0, 0]);
    expect([t0?.row, t1?.row]).toEqual([1, 1]);
  });

  it('leaves the bays a depot station holds for its units to it', () => {
    const units = { ...BUS, units: [1, 2, 3].map(() => ({ charging: 'dc' as const, ports: 1 })) };
    const { places } = arrangeStations(input({ siteType: 'depot', stations: list(units, BUS) }));
    expect(bays(places)).toEqual([
      { col: 0, row: 0 },
      { col: 3, row: 0 },
    ]);
  });

  it('makes a Lot Edge lot wide enough for its stations, which stand on the edge rows only', () => {
    const stations = list(...Array.from({ length: 27 }, () => AC));
    const { settings, places } = arrangeStations(input({ chargerPlacement: 'lot_edge', stations }));
    const drawn = effectiveLayoutSettings(
      settings,
      bays(places),
      layoutStationCountsOfKinds(stations.map((s) => s.kind)),
      dims,
    );
    expect(drawn.chargerPlacement).toBe('lot_edge');
    expect(layoutCapacity(drawn)).toBeGreaterThanOrEqual(27);
    for (const b of bays(places)) {
      expect(bayInLayout(b, drawn)).toBe(true);
      expect([0, drawn.rows - 1]).toContain(b.row);
    }
  });

  it('stands the stations of a custom site side by side, none over another', () => {
    const { places } = arrangeStations(input({ siteType: 'custom', stations: list(DC, AC, DC) }));
    const free = [...places.values()].flatMap((p) =>
      p.free == null ? [] : [{ placement: p.free, spots: 1 }],
    );
    expect(free).toHaveLength(3);
    for (const a of free) {
      for (const b of free) if (a !== b) expect(freeFootprintsOverlap(a, b)).toBe(false);
    }
  });

  it('starts a new row where a custom site would pass its reach, none over another', () => {
    const stations = list(...Array.from({ length: 150 }, () => AC));
    const { places } = arrangeStations(input({ siteType: 'custom', stations }));
    const free = [...places.values()].flatMap((p) =>
      p.free == null ? [] : [{ placement: p.free, spots: 1 }],
    );
    expect(free).toHaveLength(150);
    expect(free.every((f) => f.placement.x <= 400 && f.placement.z <= 400)).toBe(true);
    expect(new Set(free.map((f) => f.placement.z)).size).toBeGreaterThan(1);
    const overlaps = free.filter((a, i) =>
      free.some((b, k) => k > i && freeFootprintsOverlap(a, b)),
    );
    expect(overlaps).toEqual([]);
    // One more station on the saved places joins the last row.
    const base = { settings: null, places: Object.fromEntries(places) };
    const more = arrangeStations(
      input({
        siteType: 'custom',
        stations: [...stations, { id: 'late', kind: AC, evseCount: 1 }],
        base: { ...base, settings: { ...effectiveLayoutSettings(null), siteType: 'custom' } },
      }),
    );
    expect(more.places.get('late')?.free?.z).toBe(free.at(-1)?.placement.z);
  });

  describe('the size of an automatic parking lot', () => {
    const AC2: LayoutStationKind = { ...AC, ports: 2 };
    /** One DC station in three, half of the others with two ports. */
    const mixed = (count: number) =>
      list(...Array.from({ length: count }, (_, i) => (i % 3 === 0 ? DC : i % 2 === 0 ? AC2 : AC)));
    const lotOf = (extra: Partial<ArrangeInput>, region: SiteRegion = 'us') => {
      const at = input({ dims: siteDimensions(region), ...extra });
      const { settings, places } = arrangeStations(at);
      const grid = effectiveLayoutSettings(
        settings,
        bays(places),
        layoutStationCountsOfKinds(at.stations.map((s) => s.kind)),
        at.dims,
      );
      return { grid, places, size: lotExtentM(grid, at.dims) };
    };

    it.each(REGIONS.flatMap((r) => [30, 60, 100, 300, 1000].map((n) => [r, n] as const)))(
      'is about as wide as deep and holds AC and DC apart: %s, %i stations',
      (region, count) => {
        const stations = mixed(count);
        const { grid, places, size } = lotOf({ stations }, region);
        // The rows end where a cable from their end still reaches: a very large lot gets deeper.
        expect(size.width / 2).toBeLessThanOrEqual(ROW_REACH_M);
        expect(size.width / size.depth).toBeGreaterThan(count === 1000 ? 0.4 : 0.7);
        expect(size.width / size.depth).toBeLessThan(1.5);
        const at = stations.map((x) => positionToBay(places.get(x.id)!));
        expect(at.every((b) => bayInLayout(b, grid))).toBe(true);
        // Whole rows: each row holds one kind, all but one of a kind are full, and the free
        // rows lie together between the two.
        const rowsOf = (charging: 'ac' | 'dc') => {
          const rows = new Map<number, number>();
          at.forEach((b, i) => {
            const kind = stations[i]?.kind;
            if (kind?.charging !== charging) return;
            rows.set(b.row, (rows.get(b.row) ?? 0) + (kind.ports === 2 ? 2 : 1));
          });
          return rows;
        };
        const dc = rowsOf('dc');
        const ac = rowsOf('ac');
        expect([...dc.keys()].filter((r) => ac.has(r))).toEqual([]);
        expect([...dc.keys()].sort((x, y) => x - y)).toEqual(
          Array.from({ length: dc.size }, (_, r) => r),
        );
        expect([...ac.keys()].sort((x, y) => y - x)).toEqual(
          Array.from({ length: ac.size }, (_, r) => grid.rows - 1 - r),
        );
        for (const rows of [dc, ac]) {
          // A pedestal takes a spot pair, so one spot of a row may stay free before the next one.
          expect([...rows.values()].filter((n) => n < grid.spotsPerRow - 1).length).toBeLessThan(2);
        }
        // One or two rows to spare, never more paving than that.
        expect([1, 2]).toContain(grid.rows - dc.size - ac.size);
      },
    );

    /** `count` DC chargers per transformer and one transformer for the AC chargers. */
    const wired = (count: number, perTransformer: number) => {
      const stations = mixed(count);
      const dc = stations.filter((s) => s.kind?.charging === 'dc').map((s) => s.id);
      const ac = stations.filter((s) => s.kind?.charging !== 'dc').map((s) => s.id);
      const groups = Array.from({ length: Math.ceil(dc.length / perTransformer) }, (_, i) =>
        dc.slice(i * perTransformer, (i + 1) * perTransformer),
      );
      const equipment: LayoutPowerEquipment = {
        transformers: [...groups, ac].map((stationIds, i) => ({
          id: `t${String(i)}`,
          kind: 'service',
          name: `T${String(i)}`,
          ratedKva: 2500,
          maxContinuousKw: 2375,
          stationIds,
        })),
        energyAssets: [],
      };
      return { stations, groups, equipment };
    };

    it.each([60, 100, 300, 1000])(
      'stands each transformer at the end of the rows it feeds, clear of the others: %i stations',
      (count) => {
        const { stations, groups, equipment } = wired(count, 10);
        const { settings, places } = arrangeStations(input({ stations, equipment }));
        const at = settings?.transformers ?? [];
        expect(at.map((t) => t.id).sort()).toEqual(equipment.transformers.map((t) => t.id).sort());
        for (const a of at) {
          for (const b of at) {
            if (a !== b) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThanOrEqual(5.9);
          }
        }
        const { width } = lotExtentM(settings ?? { spotsPerRow: 0, rows: 0, facingDeg: 0 }, dims);
        groups.forEach((ids, i) => {
          const t = at.find((x) => x.id === `t${String(i)}`);
          const xs = ids.map((id) => positionToBay(places.get(id)!).col * dims.spotWidthM);
          // Nobody's charger lies past the middle of a wide lot, seen from its transformer.
          const far = Math.max(...xs.map((x) => Math.abs(x - (t?.x ?? 0))));
          expect(far).toBeLessThan(width > 130 ? width / 2 + 10 : width + 10);
        });
      },
    );

    it('keeps the chargers of a panelboard side by side', () => {
      const { stations, equipment } = wired(100, 10);
      const ac = equipment.transformers.at(-1)?.stationIds ?? [];
      const boards = [ac.filter((_, i) => i % 2 === 0), ac.filter((_, i) => i % 2 === 1)];
      const { places, settings } = arrangeStations(
        input({
          stations,
          equipment: {
            ...equipment,
            transformers: [
              ...equipment.transformers,
              ...boards.map((stationIds, i) => ({
                id: `sd${String(i)}`,
                kind: 'step_down' as const,
                name: 'S',
                ratedKva: 150,
                maxContinuousKw: 142.5,
                stationIds,
              })),
            ],
          },
        }),
      );
      const cols = settings?.spotsPerRow ?? 0;
      const rank = (id: string) => {
        const b = positionToBay(places.get(id)!);
        return -b.row * cols - b.col;
      };
      const [first = [], second = []] = boards;
      expect(Math.max(...first.map(rank))).toBeLessThan(Math.min(...second.map(rank)) + 2);
    });

    it('adds a station without a circuit at the end of its rows, moving no other', () => {
      const { stations, equipment } = wired(100, 10);
      const before = arrangeStations(input({ stations, equipment }));
      const after = arrangeStations(
        input({ stations: [...stations, { id: 'new', kind: AC, evseCount: 1 }], equipment }),
      );
      for (const [id, at] of before.places) expect(after.places.get(id)).toEqual(at);
      expect(after.settings).toEqual(before.settings);
    });

    it('stays 10 spots wide up to 20 stations', () => {
      for (const count of [1, 10, 20]) {
        const { grid } = lotOf({ stations: mixed(count) });
        expect(grid.spotsPerRow).toBe(10);
      }
      expect(lotOf({ stations: mixed(21) }).grid.spotsPerRow).toBe(16);
    });

    it('is at most about twice as wide as deep with the chargers at the lot edge', () => {
      for (const region of REGIONS) {
        for (const count of [30, 60, 100]) {
          const { grid, places, size } = lotOf(
            { stations: mixed(count), chargerPlacement: 'lot_edge' },
            region,
          );
          expect(size.width / size.depth).toBeLessThan(2.3);
          expect(bays(places).every((b) => bayInLayout(b, grid))).toBe(true);
        }
      }
    });

    it('keeps the chargers side by side until it takes the next width', () => {
      const before = (n: number) => arrangeStations(input({ stations: mixed(n) })).places;
      const widths = new Set<number>();
      let last = before(21);
      for (let n = 22; n <= 220; n += 1) {
        const next = before(n);
        const steps = new Set(
          [...last].map(([id, at]) => {
            const [was, now] = [positionToBay(at), positionToBay(next.get(id)!)];
            return `${String(now.col - was.col)}:${String(now.row - was.row)}`;
          }),
        );
        // Nobody moves, or the AC rows move down as one block with the row pair added before them.
        const block = [...steps].every((d) => d === '0:0' || d === '0:2');
        if (!block) widths.add(n);
        last = next;
      }
      // The width changes four times up to 220 stations (one in three takes two spots).
      expect(widths.size).toBeLessThanOrEqual(4);
    });

    it.each([
      ['islands', [21, 48, 100, 210, 360, 550]],
      ['lot_edge', [21, 31, 39, 59, 79, 99, 119, 159]],
    ] as const)('changes at few counts: %s', (placement, steps) => {
      const sizeAt = (total: number) =>
        automaticLotSteps({ total, bus: 0, truck: 0 }, placement)[0]?.spotsPerRow;
      const seen = Array.from({ length: 2000 }, (_, i) => i + 1).filter(
        (n) => sizeAt(n) !== sizeAt(n - 1),
      );
      expect(seen).toEqual(steps);
    });

    it('leaves a site with a saved design as wide as it was made', () => {
      const old = arrangeStations(input({ stations: mixed(40), asBefore: true }));
      expect(old.settings?.spotsPerRow).toBe(10);
      const base = { settings: old.settings, places: Object.fromEntries(old.places) };
      const now = arrangeStations(input({ stations: mixed(60), base }));
      expect(now.settings).toBe(old.settings);
      for (const [id, at] of old.places) expect(now.places.get(id)).toBe(at);
    });
  });

  it.each([
    ['parking_lot', 'islands'],
    ['parking_lot', 'lot_edge'],
    ['office_retail', 'islands'],
    ['curbside', 'islands'],
    ['depot', 'islands'],
    ['custom', 'islands'],
  ] as const)(
    'arranges a %s site (%s) of 300 and of 1000 stations in the time a request may take',
    (siteType, chargerPlacement) => {
      const kinds = siteType === 'depot' ? [BUS, TRUCK, AC] : [DC, AC, AC];
      for (const [count, ms] of [
        [300, 500],
        [1000, 2000],
      ] as const) {
        const stations = list(...Array.from({ length: count }, (_, i) => kinds[i % 3]));
        const started = process.cpuUsage();
        arrangeStations(input({ siteType, chargerPlacement, stations }));
        const { user } = process.cpuUsage(started);
        // Measuring coverage slows it several times over: seconds say nothing then.
        if (!inject('coverageRun')) {
          expect(user / 1000, `${String(count)} stations`).toBeLessThan(ms);
        }
      }
    },
  );

  it('keeps the places of the base and gives only a new station one', () => {
    const base = {
      settings: { ...effectiveLayoutSettings(null), siteType: 'parking_lot' as const, rows: 3 },
      places: {
        s0: { ...bayToPosition({ col: 7, row: 2 }), free: null },
        s1: { ...bayToPosition({ col: 0, row: 0 }), free: null },
        gone: { ...bayToPosition({ col: 1, row: 0 }), free: null },
      },
    };
    const { settings, places } = arrangeStations(input({ stations: list(AC, AC, AC), base }));
    expect(settings).toBe(base.settings);
    expect(places.get('s0')).toBe(base.places.s0);
    expect(places.get('s1')).toBe(base.places.s1);
    expect(places.has('gone')).toBe(false);
    const added = positionToBay(places.get('s2')!);
    expect([
      { col: 7, row: 2 },
      { col: 0, row: 0 },
    ]).not.toContainEqual(added);
  });

  it('puts a solar carport over the row picked for it', () => {
    const equipment: LayoutPowerEquipment = {
      transformers: [],
      energyAssets: [
        { id: 'ena_1', type: 'solar', name: 'Carport', capacityKwh: null, peakKwp: 40 },
      ],
    };
    const { settings } = arrangeStations(
      input({ stations: list(AC), equipment, carportRows: new Map([['ena_1', 1]]) }),
    );
    expect(settings?.energyAssets).toEqual([{ id: 'ena_1', row: 1 }]);
  });
});
