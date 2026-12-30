// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { boxMayPassBudget } from '@evtivity/load-rules';
import { unitEvsesOf } from '@evtivity/services/load-management-site-status';
import { missesUnitRatingValue } from '@evtivity/lib/connector-power';
import {
  clearedBudgetRating,
  editedWithoutRating,
  type ConnectorRatingChange,
} from '../lib/connector-ratings.js';

interface Row {
  connectorId: number;
  connectorType: string;
  maxPowerKw: string | null;
  maxCurrentAmps: number | null;
}

const connector = (over: Partial<Row> = {}): Row => ({
  connectorId: 1,
  connectorType: 'Type2',
  maxPowerKw: null,
  maxCurrentAmps: 63,
  ...over,
});

const NO_CURRENT = { connectorId: 1, maxCurrentAmps: null };
const REFUSED = { connectorId: 1, field: 'maxCurrentAmps' };

describe('editedWithoutRating', () => {
  const none = connector({ maxCurrentAmps: null });

  it('refuses an edit that leaves a connector without a power and a current', () => {
    for (const change of [
      { connectorId: 1, connectorType: 'CCS2' },
      { connectorId: 1, connectorType: 'Unknown', maxCurrentAmps: null },
    ]) {
      expect(editedWithoutRating([none], [change])).toBe(1);
    }
    expect(editedWithoutRating([connector()], [NO_CURRENT])).toBe(1);
  });

  it('takes one of the two, and leaves a connector alone that the change does not edit', () => {
    for (const change of [
      { connectorId: 1, connectorType: 'CCS2', maxPowerKw: 50 },
      { connectorId: 1, maxCurrentAmps: 16 },
      // An old client that sends the values as they are.
      { connectorId: 1, connectorType: 'Type2', maxCurrentAmps: null },
      { connectorId: 1 },
    ]) {
      expect(editedWithoutRating([none], [change])).toBeNull();
    }
    const second = connector({ connectorId: 2 });
    expect(
      editedWithoutRating([none, second], [{ connectorId: 2, connectorType: 'CCS2' }]),
    ).toBeNull();
  });
});

describe('missesUnitRatingValue', () => {
  it('names exactly the connectors load management has no value for', () => {
    for (const maxPowerKw of [null, '0', '7.4', '22']) {
      for (const maxCurrentAmps of [null, 0, 16, 63]) {
        const row = connector({ maxPowerKw, maxCurrentAmps });
        const evse = { stationId: 's', evseDbId: 'a', evseNumber: 1, unitId: 'u' };
        const [counted] = unitEvsesOf([{ ...evse, ...row }]).get('s') ?? [];
        expect(missesUnitRatingValue('dc', row)).toBe(counted?.ratingKw == null);
        // The current an EVSE counts by when nothing is stored is 32 A, whatever it can draw.
        const [assumed] =
          unitEvsesOf([{ ...evse, ...connector({ maxPowerKw: null, maxCurrentAmps: null }) }]).get(
            's',
          ) ?? [];
        if (missesUnitRatingValue('ac', row)) expect(counted?.ratingA).toBe(assumed?.ratingA);
        else expect(counted?.ratingA).not.toBe(assumed?.ratingA);
      }
    }
  });
});

describe('clearedBudgetRating', () => {
  it('refuses to leave an EVSE without a current and a power', () => {
    expect(clearedBudgetRating('ac', [connector()], [NO_CURRENT])).toEqual(REFUSED);
    // Both at once, and the power of an EVSE that has no current.
    const both = [connector({ maxPowerKw: '22' })];
    expect(clearedBudgetRating('dc', both, [{ ...NO_CURRENT, maxPowerKw: null }])).toEqual(REFUSED);
    const power = [connector({ maxPowerKw: '22', maxCurrentAmps: null })];
    expect(clearedBudgetRating('ac', power, [{ connectorId: 1, maxPowerKw: null }])).toEqual({
      connectorId: 1,
      field: 'maxPowerKw',
    });
  });

  it('refuses a clearing after which the EVSE counts less current', () => {
    // 7.4 kW alone counts as 32 A.
    expect(clearedBudgetRating('ac', [connector({ maxPowerKw: '7.4' })], [NO_CURRENT])).toEqual(
      REFUSED,
    );
  });

  it('takes a clearing that leaves enough, and any other change', () => {
    expect(clearedBudgetRating('ac', [connector({ maxPowerKw: '22' })], [NO_CURRENT])).toBeNull();
    // A budget in kW does not count the current.
    expect(clearedBudgetRating('dc', [connector({ maxPowerKw: '7.4' })], [NO_CURRENT])).toBeNull();
    const second = connector({ connectorId: 2 });
    expect(clearedBudgetRating('ac', [connector(), second], [NO_CURRENT])).toBeNull();
    expect(
      clearedBudgetRating('ac', [connector()], [{ connectorId: 1, maxCurrentAmps: 16 }]),
    ).toBeNull();
    // Nothing was there to clear.
    expect(
      clearedBudgetRating('ac', [connector({ maxCurrentAmps: null })], [NO_CURRENT]),
    ).toBeNull();
  });

  it('never lets a box that may pass its budget drop out of the plan', () => {
    const currents = [null, 16, 32, 63];
    const powers = [null, '3.7', '7.4', '22'];
    const other = { stationId: 's', evseDbId: 'b', evseNumber: 2, unitId: 'u' };
    const mayPass = (rows: Row[], maxCurrentA: number): boolean =>
      boxMayPassBudget(
        {
          unitId: 'u',
          kind: 'ac',
          maxCurrentA,
          phases: 1,
          maxPowerKw: null,
          continuousPercent: 100,
        } as never,
        unitEvsesOf([
          ...rows.map((r) => ({ ...other, evseDbId: 'a', evseNumber: 1, ...r })),
          { ...other, ...connector({ maxCurrentAmps: 32 }) },
        ]).get('s') ?? [],
        { voltageV: 230, circuitPhases: 1 },
      );
    let accepted = 0;
    let atRisk = 0;
    for (const maxCurrentAmps of currents) {
      for (const maxPowerKw of powers) {
        for (const secondAmps of [undefined, ...currents]) {
          const stored = [
            connector({ maxCurrentAmps, maxPowerKw }),
            ...(secondAmps === undefined
              ? []
              : [connector({ connectorId: 2, maxCurrentAmps: secondAmps })]),
          ];
          const changes: ConnectorRatingChange[][] = [
            [NO_CURRENT],
            [{ connectorId: 1, maxPowerKw: null }],
            [{ ...NO_CURRENT, maxPowerKw: null }],
            stored.map((c) => ({ connectorId: c.connectorId, maxCurrentAmps: null })),
          ];
          for (const change of changes) {
            const after = stored.map((c) => {
              const x = change.find((v) => v.connectorId === c.connectorId);
              return {
                ...c,
                ...(x?.maxPowerKw === null ? { maxPowerKw: null } : {}),
                ...(x?.maxCurrentAmps === null ? { maxCurrentAmps: null } : {}),
              };
            });
            for (const budget of [40, 60, 80, 90, 100]) {
              const drops = mayPass(stored, budget) && !mayPass(after, budget);
              if (drops) atRisk += 1;
              if (clearedBudgetRating('ac', stored, change) != null) continue;
              accepted += 1;
              expect(drops, JSON.stringify({ stored, change, budget })).toBe(false);
            }
          }
        }
      }
    }
    // Both sides are really covered.
    expect(accepted).toBeGreaterThan(0);
    expect(atRisk).toBeGreaterThan(0);
  });
});
