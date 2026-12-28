// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type postgres from 'postgres';

const mocks = vi.hoisted(() => ({
  kinds: vi.fn(),
  tariff: vi.fn(),
  stationsKinds: vi.fn(),
  tariffs: vi.fn(),
}));

vi.mock('../lib/charging-kind.js', () => ({
  loadStationEvseKinds: mocks.kinds,
  loadStationsEvseKinds: mocks.stationsKinds,
}));
vi.mock('../lib/tariff-resolution.js', () => ({
  resolveStationTariff: mocks.tariff,
  resolveTariffsOfStations: mocks.tariffs,
}));

import {
  resolveStationDisplayPricing,
  resolveStationsDisplayPricing,
} from '../lib/station-display-pricing.js';

const sql = {} as postgres.Sql;

function tariff(id: string, pricePerKwh: string): Record<string, unknown> {
  return {
    id,
    pricePerKwh,
    pricePerMinute: null,
    pricePerSession: null,
    idleFeePricePerMinute: null,
    taxRate: '0',
  };
}

let byKind: Record<string, Record<string, unknown> | null> = {};

beforeEach(() => {
  byKind = {};
  mocks.tariff.mockImplementation((q: { chargingKind: string | null }) =>
    Promise.resolve(byKind[q.chargingKind ?? 'both'] ?? null),
  );
});

describe('resolveStationDisplayPricing', () => {
  it('shows the only kind of a DC-only station', async () => {
    mocks.kinds.mockResolvedValue(new Map([['e1', 'dc']]));
    byKind['dc'] = tariff('t_dc', '0.55');
    byKind['both'] = tariff('t_both', '0.30');
    const out = await resolveStationDisplayPricing(sql, 'sta');
    expect(out).toEqual({ tariff: byKind['dc'], byKind: null });
  });

  it('shows one price when AC and DC agree', async () => {
    mocks.kinds.mockResolvedValue(
      new Map([
        ['e1', 'ac'],
        ['e2', 'dc'],
      ]),
    );
    byKind['ac'] = tariff('t_ac', '0.40');
    byKind['dc'] = tariff('t_dc', '0.40');
    const out = await resolveStationDisplayPricing(sql, 'sta');
    expect(out).toEqual({ tariff: byKind['ac'], byKind: null });
  });

  it('shows AC and DC side by side when they differ, also for a mixed EVSE', async () => {
    mocks.kinds.mockResolvedValue(new Map([['e1', 'mixed']]));
    byKind['ac'] = tariff('t_ac', '0.30');
    byKind['dc'] = tariff('t_dc', '0.55');
    const out = await resolveStationDisplayPricing(sql, 'sta', 'drv');
    expect(out).toEqual({ tariff: byKind['ac'], byKind: { ac: byKind['ac'], dc: byKind['dc'] } });
    expect(mocks.tariff).toHaveBeenCalledWith(
      { stationUuid: 'sta', driverUuid: 'drv', chargingKind: 'dc' },
      sql,
    );
  });

  it('shows the Both tariff for a station without typed connectors', async () => {
    mocks.kinds.mockResolvedValue(new Map([['e1', null]]));
    byKind['both'] = tariff('t_both', '0.30');
    const out = await resolveStationDisplayPricing(sql, 'sta');
    expect(out).toEqual({ tariff: byKind['both'], byKind: null });
  });
});

describe('resolveStationsDisplayPricing', () => {
  it('shows each station what it shows alone, from one read of the kinds and the tariffs', async () => {
    const kinds: Record<string, Map<string, string | null>> = {
      dcOnly: new Map([['e1', 'dc']]),
      agree: new Map([
        ['e2', 'ac'],
        ['e3', 'dc'],
      ]),
      mixed: new Map([['e4', 'mixed']]),
      untyped: new Map([['e5', null]]),
    };
    const tariffs: Record<string, Record<string, Record<string, unknown> | null>> = {
      dcOnly: { dc: tariff('t_dc', '0.55') },
      agree: { ac: tariff('t_ac', '0.40'), dc: tariff('t_dc', '0.40') },
      mixed: { ac: tariff('t_ac', '0.30'), dc: tariff('t_dc', '0.55') },
      untyped: { both: tariff('t_both', '0.30') },
      noEvse: { both: null },
    };
    const ids = Object.keys(tariffs);
    mocks.stationsKinds.mockResolvedValue(new Map(Object.entries(kinds)));
    mocks.tariffs.mockImplementation(
      (q: { kindsByStation: Map<string, (string | null)[]>; driverUuid: null }) =>
        Promise.resolve(
          new Map(
            [...q.kindsByStation].map(([id, of]) => [
              id,
              new Map(of.map((kind) => [kind, tariffs[id]?.[kind ?? 'both'] ?? null])),
            ]),
          ),
        ),
    );
    const out = await resolveStationsDisplayPricing(sql, ids);
    expect(mocks.stationsKinds).toHaveBeenCalledTimes(1);
    expect(mocks.tariffs).toHaveBeenCalledTimes(1);
    expect([...out.keys()]).toEqual(ids);
    for (const id of ids) {
      mocks.kinds.mockResolvedValue(kinds[id] ?? new Map());
      byKind = tariffs[id] ?? {};
      expect(out.get(id)).toEqual(await resolveStationDisplayPricing(sql, id));
    }
  });

  it('reads nothing for no station', async () => {
    mocks.stationsKinds.mockClear();
    expect((await resolveStationsDisplayPricing(sql, [])).size).toBe(0);
    expect(mocks.stationsKinds).not.toHaveBeenCalled();
  });
});
