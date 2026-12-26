// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { CONNECTOR_TYPES } from '@evtivity/lib/connector-power';
import {
  connectorElectrical,
  connectorIsPublishable,
  ocpiConnectorKind,
} from '../lib/ocpi-connector.js';
import { cdrToken } from '../lib/charging-periods.js';

const kind = (connectorType: string | null, maxPowerKw: number | null, version = '2.3.0') =>
  ocpiConnectorKind({ connectorType, maxPowerKw }, version as '2.2.1' | '2.3.0');

describe('ocpiConnectorKind', () => {
  it('names NACS SAE_J3400 in 2.3.0 and the same plug, TESLA_S, in 2.2.1', () => {
    for (const type of ['NACS', 'cNACS']) {
      expect(kind(type, 150)).toEqual({ standard: 'SAE_J3400', format: 'CABLE', powerType: 'DC' });
      expect(kind(type, 150, '2.2.1').standard).toBe('TESLA_S');
      expect(kind(type, 11).powerType).toBe('AC_1_PHASE');
    }
  });

  it('tells the AC from the DC plug of GB/T by the power', () => {
    expect(kind('GBT', 60)).toMatchObject({ standard: 'GBT_DC', powerType: 'DC' });
    expect(kind('GBT', 7)).toMatchObject({ standard: 'GBT_AC', powerType: 'AC_3_PHASE' });
    expect(kind('cGBT-DC', null).standard).toBe('GBT_DC');
  });

  // Stored as the station spelled them; they went out as an AC Type 2 socket.
  it.each([
    ['cCCS2', 'IEC_62196_T2_COMBO', 'DC'],
    ['cMCS', 'MCS', 'DC'],
    ['cUltraChaoJi', 'CHAOJI', 'DC'],
    ['OppCharge', 'PANTOGRAPH_TOP_DOWN', 'DC'],
    ['cLECCS', 'IEC_62196_T2_COMBO', 'DC'],
    ['sType3', 'IEC_62196_T3C', 'AC_3_PHASE'],
    ['sCEE-7-7', 'DOMESTIC_F', 'AC_1_PHASE'],
  ])('maps the station spelling %s to %s', (type, standard, powerType) => {
    expect(kind(type, null)).toMatchObject({ standard, powerType });
  });

  // Drivers were told to bring a cable to a station that has one.
  it.each(['Type1', 'cType1', 'sType1', 'NACS', 'cNACS', 'J3400', 'Tesla', 'GBT', 'CCS1'])(
    '%s hangs on a cable',
    (type) => {
      expect(kind(type, 7.4).format).toBe('CABLE');
      expect(kind(type, 60).format).toBe('CABLE');
    },
  );

  it.each([
    ['Type2', 'SOCKET'],
    ['sType2', 'SOCKET'],
    ['cType2', 'CABLE'],
    ['sType3', 'SOCKET'],
  ])('%s is a %s', (type, format) => {
    expect(kind(type, 22).format).toBe(format);
  });

  it('leaves MCS out of 2.2.1, which has no plug for it', () => {
    const mcs = { connectorType: 'cMCS', maxPowerKw: 1000 };
    expect(connectorIsPublishable(mcs, '2.2.1')).toBe(false);
    expect(connectorIsPublishable(mcs, '2.3.0')).toBe(true);
    expect(connectorIsPublishable({ connectorType: 'CCS2', maxPowerKw: 1 }, '2.2.1')).toBe(true);
  });

  it('uses only 2.2.1 values in 2.2.1', () => {
    const values = [...CONNECTOR_TYPES, 'cNACS', 'cMCS'].map((t) => kind(t, 150, '2.2.1').standard);
    expect(values).not.toContain('SAE_J3400');
    expect(values).not.toContain('MCS');
  });
});

describe('connectorElectrical', () => {
  it('counts AC line to neutral, with the current per phase', () => {
    const of = (connectorType: string | null, maxPowerKw: string, siteV?: number) => {
      const { voltage, amperage } = connectorElectrical({ connectorType, maxPowerKw }, siteV);
      return [voltage, amperage];
    };
    expect(of('Type2', '22')).toEqual([230, 32]);
    expect(of('Type2', '11')).toEqual([230, 16]);
    // The North American plugs.
    expect(of('Type1', '7.7')).toEqual([240, 32]);
    expect(of('NACS', '11.5')).toEqual([240, 48]);
    // The site's own three-phase voltage, for three-phase AC only.
    expect(of('Type2', '21.6', 120)).toEqual([120, 60]);
    expect(of('Type1', '7.7', 120)).toEqual([240, 32]);
    expect(of('CCS2', '150', 277)).toEqual([400, 375]);
  });
});

describe('cdrToken of an EMAID', () => {
  const token = { uid: 'DE8AA1', countryCode: 'NL', partyId: 'AAA', tokenType: 'EMAID' };
  it('keeps the type in 2.3.0; 2.2.1 has none, so OTHER', () => {
    expect(cdrToken(token, '2.3.0').type).toBe('EMAID');
    expect(cdrToken(token, '2.2.1').type).toBe('OTHER');
  });
});
