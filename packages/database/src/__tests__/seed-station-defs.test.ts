// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { SPLIT_SYSTEM } from '@evtivity/lib/site-layout';
import { STATION_MODELS, devStationDefs } from '../seed-station-defs.js';

describe('demo station models', () => {
  it('gives three or more EVSEs only to a DC split system product', () => {
    for (const m of STATION_MODELS) {
      const outputs = m.outputs ?? 2;
      if (outputs < SPLIT_SYSTEM.minDispensers) continue;
      // A split system: a DC power unit feeding up to 8 satellites.
      expect(m.type, m.model).toBe('CCS1');
      expect(m.power, m.model).toBeGreaterThanOrEqual(150);
      expect(outputs, m.model).toBeLessThanOrEqual(SPLIT_SYSTEM.maxDispensers);
    }
    expect(STATION_MODELS.some((m) => (m.outputs ?? 2) >= SPLIT_SYSTEM.minDispensers)).toBe(true);
  });
});

describe('EVtivity AC chargers of the dev seed', () => {
  it('are five real OCPP 2.1 stations with the id the firmware connects with', () => {
    const chargers = devStationDefs({ ioCharger: 'io', evtivity: 'ev' }).filter(
      (def) => def.model === 'EVtivity AC Charger',
    );
    expect(chargers.map((def) => def.stationId)).toEqual([
      'evtivity-001',
      'evtivity-002',
      'evtivity-003',
      'evtivity-004',
      'evtivity-005',
    ]);
    for (const def of chargers) {
      expect(def).toMatchObject({
        vendorId: 'ev',
        ocppProtocol: 'ocpp2.1',
        isSimulator: false,
        connector: { type: 'Type1', power: '11.52', amps: 48 },
      });
    }
  });
});
