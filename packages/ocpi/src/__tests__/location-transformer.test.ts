// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  OCPI_PHYSICAL_REFERENCE_MAX,
  physicalReferenceOf,
  transformLocation,
  transformEvseStandalone,
} from '../transformers/location.transformer.js';
import type { EvseRow } from '../transformers/location.transformer.js';

const updatedAt = new Date('2026-09-01T00:00:00Z');

const site = {
  id: 'sit_000000000001',
  name: 'Main Street',
  address: '1 Main St',
  city: 'Springfield',
  state: null,
  postalCode: null,
  country: 'US',
  latitude: '40.0',
  longitude: '-75.0',
  timezone: 'America/New_York',
  contactName: null,
  contactIsPublic: false,
  hoursOfOperation: null,
  updatedAt,
};

function evse(id: string, stationId: string, status: string, stationLevelUnavailable: boolean) {
  return {
    id,
    stationId,
    stationOcppId: stationId.toUpperCase(),
    evseId: 1,
    updatedAt,
    stationLevelUnavailable,
    connectors: [
      {
        id: `con_${id}`,
        connectorId: 1,
        connectorType: 'Type2',
        maxPowerKw: '22',
        maxCurrentAmps: null,
        status,
        updatedAt,
      },
    ],
  };
}

function location(evses: EvseRow[], stationIds: string[] = []) {
  return transformLocation(
    {
      site,
      evses,
      ocpiLocationId: 'LOC-1',
      countryCode: 'US',
      partyId: 'EVT',
      ...(stationIds.length > 0
        ? { maintenance: { allAffected: false, affectedStationIds: new Set(stationIds) } }
        : {}),
    },
    '2.2.1',
  );
}

describe('transformLocation EVSE status', () => {
  it('publishes an available connector on an available station as AVAILABLE', () => {
    const result = location([evse('evs_a', 'sta_a', 'available', false)]);
    expect(result.evses?.[0]?.status).toBe('AVAILABLE');
  });

  it('masks every EVSE of a station-level unavailable station as INOPERATIVE', () => {
    const result = location([
      evse('evs_a', 'sta_a', 'available', true),
      evse('evs_b', 'sta_b', 'available', false),
    ]);
    expect(result.evses?.map((e) => e.status)).toEqual(['INOPERATIVE', 'AVAILABLE']);
  });

  it('masks a connector fault on a station-level unavailable station as INOPERATIVE', () => {
    const result = location([evse('evs_a', 'sta_a', 'faulted', true)]);
    expect(result.evses?.[0]?.status).toBe('INOPERATIVE');
  });

  it('keeps the maintenance mask', () => {
    const result = location([evse('evs_a', 'sta_a', 'available', false)], ['sta_a']);
    expect(result.evses?.[0]?.status).toBe('INOPERATIVE');
  });

  it('reports every EVSE of a deleted station as REMOVED, over any mask', () => {
    const result = location(
      [
        { ...evse('evs_a', 'sta_a', 'faulted', true), removed: true },
        evse('evs_b', 'sta_b', 'available', false),
      ],
      ['sta_a'],
    );
    expect(result.evses?.map((e) => e.status)).toEqual(['REMOVED', 'AVAILABLE']);
  });

  it('reports every EVSE as REMOVED for an unpublished location', () => {
    const result = transformLocation(
      {
        site,
        evses: [evse('evs_a', 'sta_a', 'available', false)],
        ocpiLocationId: 'LOC-1',
        countryCode: 'US',
        partyId: 'EVT',
        allRemoved: true,
      },
      '2.3.0',
    );
    expect(result.evses?.map((e) => e.status)).toEqual(['REMOVED']);
  });

  it('puts each EVSE tariff ids on its connectors, and none when it has none', () => {
    const result = location([
      { ...evse('evs_a', 'sta_a', 'available', false), tariffIds: ['T-1'] },
      evse('evs_b', 'sta_b', 'available', false),
    ]);
    expect(result.evses?.[0]?.connectors[0]?.tariff_ids).toEqual(['T-1']);
    expect(result.evses?.[1]?.connectors[0]).not.toHaveProperty('tariff_ids');
  });

  it('uses the internal EVSE id as the uid', () => {
    const result = location([evse('evs_a', 'sta_a', 'available', false)]);
    expect(result.evses?.[0]?.uid).toBe('evs_a');
    expect(result.evses?.[0]?.evse_id).toBe('STA_A-EVSE-1');
  });
});

describe('transformEvseStandalone', () => {
  it('masks a station-level unavailable station as INOPERATIVE', () => {
    expect(transformEvseStandalone(evse('evs_a', 'sta_a', 'available', true), '2.2.1').status).toBe(
      'INOPERATIVE',
    );
  });

  it('masks an EVSE under maintenance as INOPERATIVE', () => {
    expect(
      transformEvseStandalone(evse('evs_a', 'sta_a', 'available', false), '2.2.1', true).status,
    ).toBe('INOPERATIVE');
  });
});

function withConnectors(statuses: string[], connectorType: string | null = 'Type2'): EvseRow {
  const base = evse('evs_m', 'sta_m', 'available', false);
  return {
    ...base,
    connectors: statuses.map((status, i) => ({
      id: `con_${String(i)}`,
      connectorId: i + 1,
      connectorType,
      maxPowerKw: null,
      maxCurrentAmps: null,
      status,
      updatedAt,
    })),
  };
}

describe('EVSE status from several connectors', () => {
  it.each([
    [[], 'UNKNOWN'],
    [['available', 'faulted', 'charging'], 'OUTOFORDER'],
    [['available', 'charging', 'suspended_ev'], 'CHARGING'],
    [['available', 'finishing', 'reserved'], 'BLOCKED'],
    [['available', 'reserved', 'unavailable'], 'RESERVED'],
    [['available', 'unavailable'], 'INOPERATIVE'],
    [['preparing', 'finishing'], 'CHARGING'],
    [['mystery'], 'UNKNOWN'],
  ])('%j -> %s', (statuses, expected) => {
    expect(transformEvseStandalone(withConnectors(statuses), '2.2.1').status).toBe(expected);
  });
});

describe('EVSE status of one connector status', () => {
  // OCPI 8.4.26: CHARGING "in use", BLOCKED "not accessible because of a
  // physical barrier, i.e. a car".
  it.each([
    ['available', 'AVAILABLE'],
    ['occupied', 'CHARGING'],
    ['charging', 'CHARGING'],
    ['idle', 'CHARGING'],
    ['discharging', 'CHARGING'],
    ['preparing', 'CHARGING'],
    ['ev_connected', 'CHARGING'],
    ['suspended_ev', 'CHARGING'],
    ['suspended_evse', 'CHARGING'],
    ['finishing', 'BLOCKED'],
    ['reserved', 'RESERVED'],
    ['unavailable', 'INOPERATIVE'],
    ['faulted', 'OUTOFORDER'],
  ])('%s -> %s', (status, expected) => {
    expect(transformEvseStandalone(withConnectors([status]), '2.2.1').status).toBe(expected);
  });
});

describe('offline station', () => {
  it('publishes the EVSEs of a disconnected station as UNKNOWN', () => {
    const row = { ...evse('evs_a', 'sta_a', 'charging', false), stationOnline: false };
    expect(transformEvseStandalone(row, '2.2.1').status).toBe('UNKNOWN');
    expect(location([row]).evses?.[0]?.status).toBe('UNKNOWN');
  });

  it('keeps REMOVED and the INOPERATIVE masks over UNKNOWN', () => {
    const offline = { ...evse('evs_a', 'sta_a', 'available', false), stationOnline: false };
    expect(transformEvseStandalone({ ...offline, removed: true }, '2.2.1').status).toBe('REMOVED');
    expect(
      transformEvseStandalone({ ...offline, stationLevelUnavailable: true }, '2.2.1').status,
    ).toBe('INOPERATIVE');
    expect(transformEvseStandalone(offline, '2.2.1', true).status).toBe('INOPERATIVE');
  });

  it('derives the status from the connectors of a connected station', () => {
    const row = { ...evse('evs_a', 'sta_a', 'available', false), stationOnline: true };
    expect(transformEvseStandalone(row, '2.2.1').status).toBe('AVAILABLE');
  });
});

describe('last_updated', () => {
  const later = new Date('2026-09-05T00:00:00Z');

  it('is the latest of the site, publish row, EVSE, station and connectors', () => {
    const base = evse('evs_a', 'sta_a', 'available', false);
    const cases: Array<[EvseRow, Date | undefined]> = [
      [{ ...base, updatedAt: later }, undefined],
      [{ ...base, stationUpdatedAt: later }, undefined],
      [{ ...base, retiredConnectorsUpdatedAt: later }, undefined],
      [
        {
          ...base,
          connectors: base.connectors.map((c) => ({ ...c, updatedAt: later })),
        },
        undefined,
      ],
      [base, later],
    ];
    for (const [row, publishUpdatedAt] of cases) {
      const result = transformLocation(
        {
          site,
          evses: [row],
          ocpiLocationId: 'LOC-1',
          countryCode: 'US',
          partyId: 'EVT',
          ...(publishUpdatedAt != null ? { publishUpdatedAt } : {}),
        },
        '2.2.1',
      );
      expect(result.last_updated).toBe(later.toISOString());
    }
  });

  it('moves the EVSE last_updated with its station and connectors', () => {
    const row = { ...evse('evs_a', 'sta_a', 'available', false), stationUpdatedAt: later };
    expect(transformEvseStandalone(row, '2.2.1').last_updated).toBe(later.toISOString());
  });

  it('is the site time when nothing else changed later', () => {
    expect(location([evse('evs_a', 'sta_a', 'available', false)]).last_updated).toBe(
      updatedAt.toISOString(),
    );
  });
});

describe('country', () => {
  it.each([
    ['US', 'USA'],
    ['United States', 'USA'],
    ['deu', 'DEU'],
    ['', 'USA'],
    [null, 'USA'],
    ['Nowhere', 'USA'],
  ])('publishes the stored country %j as ISO 3166-1 alpha-3 %s', (country, expected) => {
    const result = transformLocation(
      {
        site: { ...site, country },
        evses: [],
        ocpiLocationId: 'LOC-1',
        countryCode: 'US',
        partyId: 'EVT',
      },
      '2.2.1',
    );
    expect(result.country).toBe(expected);
  });

  it("falls back to the operator's country", () => {
    const result = transformLocation(
      {
        site: { ...site, country: null },
        evses: [],
        ocpiLocationId: 'L',
        countryCode: 'NL',
        partyId: 'EVT',
      },
      '2.2.1',
    );
    expect(result.country).toBe('NLD');
  });
});

describe('connector mapping', () => {
  function connector(type: string | null, maxPowerKw: string | null = null) {
    const row = withConnectors(['available'], type);
    const c = row.connectors[0];
    if (c != null) c.maxPowerKw = maxPowerKw;
    return transformEvseStandalone(row, '2.3.0').connectors[0];
  }

  it('defaults an unknown connector type to a Type 2 three-phase socket at 22 kW', () => {
    expect(connector(null)).toMatchObject({
      standard: 'IEC_62196_T2',
      format: 'CABLE',
      power_type: 'AC_3_PHASE',
      // Line to neutral, and the current per phase.
      max_voltage: 230,
      max_amperage: 32,
    });
    expect(connector(null)?.max_electric_power).toBeUndefined();
    expect(connector('SomethingElse')).toMatchObject({
      standard: 'IEC_62196_T2',
      format: 'SOCKET',
      power_type: 'AC_3_PHASE',
    });
  });

  it.each([
    ['CCS2', 'IEC_62196_T2_COMBO'],
    ['CCS1', 'IEC_62196_T1_COMBO'],
    ['CHAdeMO', 'CHADEMO'],
    ['GBT', 'GBT_DC'],
    ['Tesla', 'TESLA_S'],
    ['NACS', 'SAE_J3400'],
  ])('maps DC connector %s to %s with a cable at 400 V', (type, standard) => {
    expect(connector(type, '150')).toMatchObject({
      standard,
      format: 'CABLE',
      power_type: 'DC',
      max_voltage: 400,
      max_amperage: 375,
      max_electric_power: 150000,
    });
  });

  it('maps AC Type 1 to a cable at 240 V', () => {
    expect(connector('Type1', '7.4')).toMatchObject({
      standard: 'IEC_62196_T1',
      format: 'CABLE',
      power_type: 'AC_1_PHASE',
      max_voltage: 240,
      max_amperage: 31,
      max_electric_power: 7400,
    });
  });

  it('leaves an MCS connector out of 2.2.1, and an EVSE with nothing else', () => {
    const row = withConnectors(['available', 'available'], 'cMCS');
    const at = (version: '2.2.1' | '2.3.0', evses = [row]) =>
      transformLocation(
        { site, evses, ocpiLocationId: 'L', countryCode: 'DE', partyId: 'EVT' },
        version,
      ).evses?.map((e) => e.connectors.length);
    expect(at('2.3.0')).toEqual([2]);
    expect(at('2.2.1')).toEqual([]);
    const second = row.connectors[1];
    if (second != null) second.connectorType = 'CCS2';
    expect(at('2.2.1')).toEqual([1]);
  });

  it('publishes a decimal current rounded down and a decimal power in whole watts', () => {
    const row = withConnectors(['available'], 'Type2');
    const c = row.connectors[0];
    if (c != null) {
      c.maxPowerKw = '11.5';
      c.maxCurrentAmps = 31.5;
    }
    const published = transformEvseStandalone(row, '2.2.1').connectors[0];
    expect(published?.max_amperage).toBe(31);
    expect(published?.max_electric_power).toBe(11500);
    expect(Number.isInteger(published?.max_amperage)).toBe(true);
  });
});

describe('transformLocation site fields', () => {
  it('refuses a site without coordinates', () => {
    expect(() =>
      transformLocation(
        {
          site: { ...site, latitude: null },
          evses: [],
          ocpiLocationId: 'LOC-1',
          countryCode: 'US',
          partyId: 'EVT',
        },
        '2.2.1',
      ),
    ).toThrow('Cannot transform OCPI Location for site sit_000000000001: missing coordinates');
  });

  it('publishes postal code, state and a public operator contact', () => {
    const loc = transformLocation(
      {
        site: {
          ...site,
          postalCode: '19104',
          state: 'PA',
          contactName: 'Ops Team',
          contactIsPublic: true,
        },
        evses: [],
        ocpiLocationId: 'LOC-1',
        countryCode: 'US',
        partyId: 'EVT',
      },
      '2.2.1',
    );
    expect(loc.postal_code).toBe('19104');
    expect(loc.state).toBe('PA');
    expect(loc.operator).toEqual({ name: 'Ops Team' });
  });

  it('keeps a private contact and missing address fields out', () => {
    const loc = transformLocation(
      {
        site: {
          ...site,
          address: null,
          city: null,
          country: null,
          contactName: 'Hidden',
          contactIsPublic: false,
        },
        evses: [],
        ocpiLocationId: 'LOC-1',
        countryCode: 'US',
        partyId: 'EVT',
      },
      '2.2.1',
    );
    expect(loc.operator).toBeUndefined();
    expect(loc.postal_code).toBeUndefined();
    expect(loc.state).toBeUndefined();
    expect(loc.address).toBe('Unknown');
    expect(loc.city).toBe('Unknown');
    expect(loc.country).toBe('USA');
  });

  it('marks every EVSE INOPERATIVE when maintenance covers the whole site', () => {
    const loc = transformLocation(
      {
        site,
        evses: [evse('evs_a', 'sta_a', 'available', false)],
        ocpiLocationId: 'LOC-1',
        countryCode: 'US',
        partyId: 'EVT',
        maintenance: { allAffected: true, affectedStationIds: new Set() },
      },
      '2.2.1',
    );
    expect(loc.evses?.[0]?.status).toBe('INOPERATIVE');
  });
});

describe('coordinates (OCPI 8.4.16 GeoLocation)', () => {
  const LATITUDE = /^-?[0-9]{1,2}\.[0-9]{5,7}$/;
  const LONGITUDE = /^-?[0-9]{1,3}\.[0-9]{5,7}$/;

  it.each([
    ['40', '-75', '40.000000', '-75.000000'],
    ['52.52', '13.405', '52.520000', '13.405000'],
    ['-33.8688197', '151.2092951', '-33.868820', '151.209295'],
  ])('publishes %s, %s as %s, %s', (lat, lng, expectedLat, expectedLng) => {
    const result = transformLocation(
      {
        site: { ...site, latitude: lat, longitude: lng },
        evses: [],
        ocpiLocationId: 'LOC-1',
        countryCode: 'US',
        partyId: 'EVT',
      },
      '2.2.1',
    );
    expect(result.coordinates).toEqual({ latitude: expectedLat, longitude: expectedLng });
    expect(result.coordinates.latitude).toMatch(LATITUDE);
    expect(result.coordinates.longitude).toMatch(LONGITUDE);
  });
});

// Station units (GitHub discussion 59): each EVSE of a master with extenders
// tells partners which box it is in. OCPI 2.1.1 and 2.3.0 EVSE
// physical_reference is string(16).
describe('EVSE coordinates from the unit position', () => {
  it('sends the unit position as the EVSE coordinates in every version', () => {
    for (const version of ['2.2.1', '2.3.0'] as const) {
      const result = transformEvseStandalone(
        {
          ...evse('evs_p', 'sta_p', 'available', false),
          unitName: 'Box 1',
          unitPosition: { latitude: '47.99591', longitude: '7.8522' },
        },
        version,
      );
      expect(result.coordinates).toEqual({ latitude: '47.995910', longitude: '7.852200' });
    }
  });

  it('sends no coordinates for an EVSE without a unit position, as before', () => {
    const plain = transformEvseStandalone(evse('evs_q', 'sta_q', 'available', false), '2.2.1');
    expect('coordinates' in plain).toBe(false);
    const named = transformEvseStandalone(
      { ...evse('evs_s', 'sta_s', 'available', false), unitName: 'Box 2' },
      '2.3.0',
    );
    expect('coordinates' in named).toBe(false);
  });
});

describe('physical_reference from the unit name', () => {
  it('sends the unit name of an EVSE in a unit', () => {
    const result = transformEvseStandalone(
      { ...evse('evs_u', 'sta_u', 'available', false), unitName: 'Box 3' },
      '2.2.1',
    );
    expect(result.physical_reference).toBe('Box 3');
  });

  it('cuts a long name to 16 characters without splitting a character', () => {
    expect(physicalReferenceOf('Garage West Unit 3')).toBe('Garage West Unit');
    expect(
      physicalReferenceOf(
        'Bay \u{1F50C}\u{1F50C}\u{1F50C}\u{1F50C}\u{1F50C}\u{1F50C}\u{1F50C}\u{1F50C}\u{1F50C}\u{1F50C}\u{1F50C}\u{1F50C}\u{1F50C}',
      ),
    ).toHaveLength(4 + 12 * 2);
    expect(OCPI_PHYSICAL_REFERENCE_MAX).toBe(16);
  });

  it('keeps at most 16 code points and never splits an emoji sequence', () => {
    // A family emoji is one character of 7 code points.
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';
    const cut = physicalReferenceOf(`Box ${family}${family}${family}`);
    expect(cut).toBe(`Box ${family}`);
    expect(Array.from(cut ?? '')).toHaveLength(11);
    expect(physicalReferenceOf(`${family}${family}${family}`)).toBe(`${family}${family}`);
  });

  it('sends no physical_reference for an EVSE without a unit, as before', () => {
    const result = transformEvseStandalone(evse('evs_n', 'sta_n', 'available', false), '2.3.0');
    expect('physical_reference' in result).toBe(false);
    expect(physicalReferenceOf(null)).toBeUndefined();
  });

  it('moves the EVSE last_updated when its unit changes', () => {
    const renamed = new Date('2026-10-01T00:00:00Z');
    const result = transformEvseStandalone(
      { ...evse('evs_r', 'sta_r', 'available', false), unitName: 'Box 9', unitUpdatedAt: renamed },
      '2.2.1',
    );
    expect(result.last_updated).toBe(renamed.toISOString());
  });
});
