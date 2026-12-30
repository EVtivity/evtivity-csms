// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  CONNECTOR_TYPES,
  OPERATOR_CONNECTOR_TYPES,
  hasAtMostDecimals,
  hasNoRating,
  isDcConnector,
  missesUnitRatingValue,
  stationChargingKind,
} from '../connector-power.js';

describe('OPERATOR_CONNECTOR_TYPES', () => {
  it('takes every stored type and Unknown, the choice Other', () => {
    expect(OPERATOR_CONNECTOR_TYPES).toEqual([...CONNECTOR_TYPES, 'Unknown']);
  });
});

describe('isDcConnector', () => {
  it('classifies every connector type at low and high power', () => {
    const expected: Record<string, [boolean, boolean]> = {
      CCS1: [true, true],
      CCS2: [true, true],
      CHAdeMO: [true, true],
      Type1: [false, false],
      Type2: [false, false],
      GBT: [false, true],
      Tesla: [false, true],
      NACS: [false, true],
    };
    for (const type of CONNECTOR_TYPES) {
      const [low, high] = expected[type]!;
      expect(isDcConnector({ connectorType: type, maxPowerKw: 11 })).toBe(low);
      expect(isDcConnector({ connectorType: type, maxPowerKw: 150 })).toBe(high);
    }
  });

  it('draws the line at 22 kW for plugs that carry AC and DC', () => {
    expect(isDcConnector({ connectorType: 'NACS', maxPowerKw: 22 })).toBe(false);
    expect(isDcConnector({ connectorType: 'NACS', maxPowerKw: '22.1' })).toBe(true);
    expect(isDcConnector({ connectorType: 'GBT', maxPowerKw: null })).toBe(false);
  });

  it('treats the heavy vehicle couplers as DC at any power and in any case', () => {
    for (const type of ['MCS', 'cMCS', 'OppCharge', 'Pan', 'mcs', 'PAN']) {
      expect(isDcConnector({ connectorType: type, maxPowerKw: 11 })).toBe(true);
    }
    expect(stationChargingKind([{ connectorType: 'OppCharge', maxPowerKw: 450 }])).toBe('dc');
    expect(isDcConnector({ connectorType: 'Panel', maxPowerKw: 350 })).toBe(false);
  });

  it('treats DC-only types a station reports in OCPP spelling as DC without a power', () => {
    for (const type of ['cGBT-DC', 'cLECCS', 'cChaoJi', 'cUltraChaoJi', 'cCCS2', 'cG105']) {
      expect(isDcConnector({ connectorType: type, maxPowerKw: null })).toBe(true);
    }
    expect(isDcConnector({ connectorType: 'cGBT-AC', maxPowerKw: null })).toBe(false);
    expect(isDcConnector({ connectorType: 'cNACS', maxPowerKw: 150 })).toBe(true);
    expect(isDcConnector({ connectorType: 'cNACS', maxPowerKw: 11 })).toBe(false);
  });

  it('treats unknown and missing types as AC', () => {
    expect(isDcConnector({ connectorType: null, maxPowerKw: 350 })).toBe(false);
    expect(isDcConnector({ connectorType: 'Schuko', maxPowerKw: 350 })).toBe(false);
  });
});

describe('stationChargingKind', () => {
  it('is DC when any connector is DC', () => {
    expect(
      stationChargingKind([
        { connectorType: 'Type2', maxPowerKw: 22 },
        { connectorType: 'CCS2', maxPowerKw: 150 },
      ]),
    ).toBe('dc');
    expect(stationChargingKind([{ connectorType: 'Type2', maxPowerKw: 22 }])).toBe('ac');
    expect(stationChargingKind([])).toBe('ac');
  });
});

describe('missesUnitRatingValue', () => {
  it('takes the current or the power for an AC rating, the power alone for a DC rating', () => {
    for (const [maxPowerKw, maxCurrentAmps, ac, dc] of [
      [null, null, true, true],
      ['0', 0, true, true],
      ['22', null, false, false],
      [null, 32, false, true],
      [7.4, 32, false, false],
    ] as const) {
      const connector = { maxPowerKw, maxCurrentAmps };
      expect(missesUnitRatingValue('ac', connector), JSON.stringify(connector)).toBe(ac);
      expect(missesUnitRatingValue('dc', connector), JSON.stringify(connector)).toBe(dc);
      expect(hasNoRating(connector)).toBe(ac);
    }
  });
});

describe('hasAtMostDecimals', () => {
  it('accepts values typed with up to the given decimals', () => {
    for (const v of [7, 7.4, 11.5, 3.68, 0.1, 350.25]) expect(hasAtMostDecimals(v, 2)).toBe(true);
    for (const v of [31.5, 16, 0.1, 6.3]) expect(hasAtMostDecimals(v, 1)).toBe(true);
  });

  it('refuses more decimals and non-finite values', () => {
    expect(hasAtMostDecimals(7.456, 2)).toBe(false);
    expect(hasAtMostDecimals(31.55, 1)).toBe(false);
    expect(hasAtMostDecimals(Number.NaN, 2)).toBe(false);
    expect(hasAtMostDecimals(Number.POSITIVE_INFINITY, 1)).toBe(false);
  });
});
