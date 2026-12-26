// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  CHARGER_STYLES,
  CHARGER_STYLE_IDS,
  chargerConfigOf,
  chargerStyle,
  isChargerStyleId,
  isControllerStyleId,
  isSocketConnectorType,
  designWallMount,
  drawnTypeSettings,
  fittingStyleIds,
  stationFixedModel,
  stylesFor,
  type ChargerConfig,
  type FixedChargerModel,
  type FixedModelStation,
  type WallMountSettings,
} from '../../site-layout-design/charger-styles.js';

const ids = (config: ChargerConfig, onFacade = false): string[] =>
  stylesFor(config, onFacade).map((s) => s.id);

const cable = (type = 'cType2'): { connectorType: string | null } => ({ connectorType: type });

describe('charger style catalog', () => {
  it('lists every style id once, each with a style', () => {
    expect(CHARGER_STYLES.map((s) => s.id)).toEqual([...CHARGER_STYLE_IDS]);
    for (const id of CHARGER_STYLE_IDS) expect(chargerStyle(id).id).toBe(id);
    expect(isChargerStyleId('dc_hpc')).toBe(true);
    expect(isChargerStyleId('dc_unknown')).toBe(false);
    expect(isControllerStyleId('wall_enclosure')).toBe(true);
    expect(isControllerStyleId('ac_pedestal')).toBe(false);
  });

  it('tells socket outlets from cables by the s prefix', () => {
    expect(isSocketConnectorType('sType2')).toBe(true);
    expect(isSocketConnectorType('s309-1P-16A')).toBe(true);
    expect(isSocketConnectorType('cType2')).toBe(false);
    expect(isSocketConnectorType('Type2')).toBe(false);
    expect(isSocketConnectorType('stype2')).toBe(false);
    expect(isSocketConnectorType(null)).toBe(false);
  });
});

describe('stylesFor', () => {
  it('offers only styles of the station kind', () => {
    const ac = ids({ kind: 'ac', connectors: [1], socket: false });
    const dc = ids({ kind: 'dc', connectors: [1], socket: false });
    expect(ac).toEqual(['ac_pedestal', 'curb_post', 'ac_slim_post']);
    expect(dc).toEqual([
      'dc_dispenser',
      'dc_dispenser_slim',
      'dc_hpc',
      'dc_compact_wall',
      'dc_slim_post',
    ]);
  });

  it('matches the EVSE count and the connectors of each EVSE exactly', () => {
    expect(ids({ kind: 'ac', connectors: [1, 1], socket: false })).toEqual([
      'ac_pedestal',
      'ac_pedestal_tall',
      'ac_twin_post',
    ]);
    expect(ids({ kind: 'dc', connectors: [2, 1], socket: false })).toEqual(['dc_dispenser']);
    expect(ids({ kind: 'dc', connectors: [3], socket: false })).toEqual([
      'dc_dispenser',
      'dc_multi_standard',
    ]);
    expect(ids({ kind: 'dc', connectors: [1, 1, 1], socket: false })).toEqual([]);
    expect(ids({ kind: 'ac', connectors: [2], socket: false })).toEqual([]);
  });

  it('offers socket styles to socket stations and tethered ones to cable stations', () => {
    expect(ids({ kind: 'ac', connectors: [1], socket: true })).toEqual([
      'ac_slim_post_socket',
      'ac_lamppost',
    ]);
    expect(ids({ kind: 'ac', connectors: [1], socket: false })).not.toContain('ac_lamppost');
  });

  it('offers wall boxes only on a facade', () => {
    expect(ids({ kind: 'ac', connectors: [1], socket: false }, true)).toContain('ac_wall_box');
    expect(ids({ kind: 'ac', connectors: [1], socket: true }, true)).toContain(
      'ac_wall_box_socket',
    );
    expect(ids({ kind: 'ac', connectors: [1, 1], socket: false }, false)).not.toContain(
      'ac_wall_box',
    );
  });
});

describe('chargerConfigOf', () => {
  it('counts the connectors of each EVSE in EVSE order', () => {
    expect(chargerConfigOf('dc', [{ connectors: [cable('cCCS2'), cable('cCHAdeMO')] }])).toEqual({
      kind: 'dc',
      connectors: [2],
      socket: false,
    });
  });

  it('skips retired EVSEs and retired connectors', () => {
    expect(
      chargerConfigOf('ac', [
        { connectors: [cable(), { connectorType: 'cType2', retired: true }] },
        { retired: true, connectors: [cable()] },
        { retired: false, connectors: [cable()] },
      ]),
    ).toEqual({ kind: 'ac', connectors: [1, 1], socket: false });
  });

  it('is a socket station only when every connector in service is a socket outlet', () => {
    expect(chargerConfigOf('ac', [{ connectors: [cable('sType2')] }]).socket).toBe(true);
    expect(
      chargerConfigOf('ac', [{ connectors: [cable('sType2')] }, { connectors: [cable('cType2')] }])
        .socket,
    ).toBe(false);
    expect(
      chargerConfigOf('ac', [
        { connectors: [cable('sType2'), { connectorType: 'cType2', retired: true }] },
      ]).socket,
    ).toBe(true);
    expect(chargerConfigOf('ac', []).socket).toBe(false);
    expect(chargerConfigOf('ac', [{ connectors: [{ connectorType: null }] }]).socket).toBe(false);
  });
});

describe('fittingStyleIds (the picker and the API save check)', () => {
  const cfg = (kind: 'ac' | 'dc', connectors: number[], socket = false): ChargerConfig => ({
    kind,
    connectors,
    socket,
  });
  const cases: Array<{
    name: string;
    config: ChargerConfig;
    units?: boolean;
    fixedModel?: FixedChargerModel | null;
    facade?: boolean;
    expected: string[];
  }> = [
    {
      name: 'AC one EVSE cable, no facade',
      config: cfg('ac', [1]),
      expected: ['ac_pedestal', 'curb_post', 'ac_slim_post'],
    },
    {
      name: 'AC one EVSE cable, facade',
      config: cfg('ac', [1]),
      facade: true,
      expected: ['ac_pedestal', 'curb_post', 'ac_slim_post', 'ac_wall_box'],
    },
    {
      name: 'AC two EVSEs cable, facade',
      config: cfg('ac', [1, 1]),
      facade: true,
      expected: ['ac_pedestal', 'ac_pedestal_tall', 'ac_twin_post', 'ac_wall_box'],
    },
    {
      name: 'AC one EVSE socket, no facade',
      config: cfg('ac', [1], true),
      expected: ['ac_slim_post_socket', 'ac_lamppost'],
    },
    {
      name: 'AC one EVSE socket, facade',
      config: cfg('ac', [1], true),
      facade: true,
      expected: ['ac_slim_post_socket', 'ac_lamppost', 'ac_wall_box_socket'],
    },
    { name: 'AC three EVSEs', config: cfg('ac', [1, 1, 1]), expected: [] },
    {
      name: 'DC one EVSE one connector, facade has no effect',
      config: cfg('dc', [1]),
      facade: true,
      expected: ['dc_dispenser', 'dc_dispenser_slim', 'dc_hpc', 'dc_compact_wall', 'dc_slim_post'],
    },
    {
      name: 'DC one EVSE two connectors',
      config: cfg('dc', [2]),
      expected: ['dc_dispenser', 'dc_dispenser_slim', 'dc_multi_standard', 'dc_compact_wall'],
    },
    { name: 'DC two EVSEs 2 and 2', config: cfg('dc', [2, 2]), expected: ['dc_dispenser'] },
    { name: 'DC three EVSEs (split system)', config: cfg('dc', [1, 1, 1]), expected: [] },
    { name: 'a station with units', config: cfg('ac', [1]), units: true, expected: [] },
    {
      name: 'a fixed bus dispenser',
      config: cfg('dc', [1]),
      fixedModel: 'bus-dispenser',
      expected: [],
    },
    {
      name: 'a fixed MCS dispenser',
      config: cfg('dc', [1]),
      fixedModel: 'mcs-dispenser',
      expected: [],
    },
    { name: 'a fixed pantograph', config: cfg('dc', [1]), fixedModel: 'pantograph', expected: [] },
  ];
  for (const c of cases) {
    it(c.name, () => {
      expect(
        fittingStyleIds({
          config: c.config,
          units: c.units ?? false,
          fixedModel: c.fixedModel ?? null,
          facade: c.facade ?? false,
        }),
      ).toEqual(c.expected);
    });
  }
});

describe('stationFixedModel', () => {
  const st = (over: Partial<FixedModelStation> = {}): FixedModelStation => ({
    kind: 'dc',
    depot: 'bus',
    connectorTypes: ['cCCS2'],
    ports: 1,
    units: false,
    ...over,
  });

  it('keeps the depot chargers on a depot', () => {
    expect(stationFixedModel(st(), 'depot')).toBe('bus-dispenser');
    expect(stationFixedModel(st({ depot: 'truck', connectorTypes: ['cMCS'] }), 'depot')).toBe(
      'mcs-dispenser',
    );
    expect(stationFixedModel(st({ connectorTypes: ['OppCharge'] }), 'depot')).toBe('pantograph');
    expect(stationFixedModel(st({ connectorTypes: ['Pan'] }), 'depot')).toBe('pantograph');
    expect(stationFixedModel(st({ kind: 'ac', depot: null }), 'depot')).toBeNull();
  });

  it('keeps no depot charger off a depot', () => {
    for (const type of ['parking_lot', 'office_retail', 'curbside'] as const) {
      expect(stationFixedModel(st(), type)).toBeNull();
    }
  });

  it('decides a custom site by the spot when it is known, else by no placement rule', () => {
    expect(stationFixedModel(st(), 'custom')).toBeNull();
    expect(stationFixedModel(st(), 'custom', 'bus_bay')).toBe('bus-dispenser');
    expect(stationFixedModel(st(), 'custom', 'truck_pull_through')).toBe('mcs-dispenser');
    expect(stationFixedModel(st(), 'custom', 'car')).toBeNull();
    expect(stationFixedModel(st({ ports: 3 }), 'custom', 'car')).toBe('split-satellite');
    expect(stationFixedModel(st({ ports: 3, units: true }), 'custom', 'car')).toBeNull();
  });

  it('keeps a DC split system on a parking lot and an office or retail row', () => {
    expect(stationFixedModel(st({ ports: 3 }), 'parking_lot')).toBe('split-satellite');
    expect(stationFixedModel(st({ ports: 3 }), 'office_retail')).toBe('split-satellite');
    expect(stationFixedModel(st({ ports: 3 }), 'curbside')).toBeNull();
    expect(stationFixedModel(st({ ports: 2 }), 'parking_lot')).toBeNull();
  });
});

describe('designWallMount and drawnTypeSettings', () => {
  it('hangs AC stations on a facade only on an office or retail layout with wall mounting', () => {
    expect(designWallMount({ siteType: 'office_retail' })).toBe(true);
    expect(designWallMount({ siteType: 'office_retail', mounting: 'wall' })).toBe(true);
    expect(designWallMount({ siteType: 'office_retail', mounting: 'stall' })).toBe(false);
    expect(designWallMount({ siteType: 'parking_lot', mounting: 'wall' })).toBe(false);
    expect(designWallMount({})).toBe(false);
  });

  it('takes the stored mounting only while the design keeps the stored type', () => {
    const stall = { siteType: 'office_retail', mounting: 'stall' } as const;
    expect(drawnTypeSettings(undefined, stall)).toEqual({
      siteType: 'office_retail',
      mounting: 'stall',
    });
    expect(drawnTypeSettings('office_retail', stall)).toEqual({
      siteType: 'office_retail',
      mounting: 'stall',
    });
    expect(
      drawnTypeSettings('office_retail', { siteType: 'parking_lot', mounting: 'stall' }),
    ).toEqual({ siteType: 'office_retail', mounting: 'wall' });
    expect(drawnTypeSettings(undefined, null)).toEqual({
      siteType: 'parking_lot',
      mounting: 'wall',
    });
  });

  it('takes the design mounting over the stored one, both ways', () => {
    const stall = { siteType: 'office_retail', mounting: 'stall' } as const;
    const wall = { siteType: 'office_retail', mounting: 'wall' } as const;
    expect(drawnTypeSettings(undefined, stall, { mounting: 'wall' }).mounting).toBe('wall');
    expect(drawnTypeSettings(undefined, wall, { mounting: 'stall' }).mounting).toBe('stall');
    expect(drawnTypeSettings(undefined, stall, {}).mounting).toBe('stall');
    expect(drawnTypeSettings(undefined, wall, undefined).mounting).toBe('wall');
    // A design of another type: its own mounting, else the default.
    const lotStall = { siteType: 'parking_lot', mounting: 'stall' } as const;
    expect(drawnTypeSettings('office_retail', lotStall, { mounting: 'stall' }).mounting).toBe(
      'stall',
    );
    expect(drawnTypeSettings('office_retail', lotStall, {}).mounting).toBe('wall');
    expect(drawnTypeSettings('campus', stall, { mounting: 'wall' })).toEqual({
      siteType: 'custom',
    });
  });

  it('draws a template type as a custom site', () => {
    for (const type of ['blank', 'campus', 'truck_coach']) {
      expect(drawnTypeSettings(type, { siteType: 'office_retail' })).toEqual({
        siteType: 'custom',
      });
    }
  });

  it('decides the facade of a design as one rule', () => {
    const facade = (type: string | undefined, stored: WallMountSettings | null): boolean =>
      designWallMount(drawnTypeSettings(type, stored));
    expect(facade('office_retail', null)).toBe(true);
    expect(facade(undefined, { siteType: 'office_retail', mounting: 'stall' })).toBe(false);
    expect(facade('office_retail', { siteType: 'parking_lot', mounting: 'stall' })).toBe(true);
    expect(facade('blank', { siteType: 'office_retail' })).toBe(false);
  });
});
