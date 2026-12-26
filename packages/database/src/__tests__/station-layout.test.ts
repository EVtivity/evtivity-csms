// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => ({ db: {} }));

import type { db } from '../config.js';
import {
  ChargerPlacementSiteTypeError,
  setSiteType,
  transformerStationIds,
} from '../lib/station-layout.js';

type Tx = Parameters<typeof setSiteType>[0];
type Site = {
  siteType: 'parking_lot' | 'office_retail' | 'curbside' | 'depot' | 'custom';
  chargerPlacement: 'islands' | 'lot_edge';
};

function fakeTx(site: Site | null): { tx: Tx; writes: Array<Record<string, unknown>> } {
  const writes: Array<Record<string, unknown>> = [];
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({ for: () => Promise.resolve(site == null ? [] : [site]) }),
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        writes.push(values);
        return { where: () => Promise.resolve() };
      },
    }),
  };
  return { tx: tx as unknown as Pick<typeof db, 'select' | 'update'>, writes };
}

const LOT: Site = { siteType: 'parking_lot', chargerPlacement: 'islands' };

describe('setSiteType', () => {
  it('stores a new type and says what it was', async () => {
    const { tx, writes } = fakeTx(LOT);
    expect(await setSiteType(tx, 'sit_1', 'depot')).toEqual({
      changed: true,
      typeChanged: true,
      placementChanged: false,
      before: LOT,
      after: { siteType: 'depot', chargerPlacement: 'islands' },
    });
    expect(writes).toEqual([
      {
        siteType: 'depot',
        chargerPlacement: 'islands',
        layoutConvertedAt: expect.anything() as unknown,
        updatedAt: expect.any(Date) as Date,
      },
    ]);
  });

  it('writes nothing when the site already has the type', async () => {
    const { tx, writes } = fakeTx(LOT);
    expect((await setSiteType(tx, 'sit_1', 'parking_lot')).changed).toBe(false);
    expect((await setSiteType(tx, 'sit_1', undefined)).changed).toBe(false);
    expect(writes).toEqual([]);
  });

  it('changes the charger placement of a parking lot and drops it when the site leaves the type', async () => {
    const edge = fakeTx(LOT);
    const change = await setSiteType(edge.tx, 'sit_1', undefined, { chargerPlacement: 'lot_edge' });
    expect(change).toMatchObject({ typeChanged: false, placementChanged: true });
    const left = fakeTx({ ...LOT, chargerPlacement: 'lot_edge' });
    await setSiteType(left.tx, 'sit_1', 'curbside');
    expect(left.writes[0]).toMatchObject({ siteType: 'curbside', chargerPlacement: 'islands' });
  });

  it('refuses a charger placement on another site type, and an unknown site', async () => {
    const office = fakeTx({ siteType: 'office_retail', chargerPlacement: 'islands' });
    await expect(
      setSiteType(office.tx, 'sit_1', undefined, { chargerPlacement: 'lot_edge' }),
    ).rejects.toThrow(ChargerPlacementSiteTypeError);
    expect(office.writes).toEqual([]);
    await expect(setSiteType(fakeTx(null).tx, 'sit_x', 'depot')).rejects.toThrow('not found');
  });
});

describe('transformerStationIds', () => {
  it('follows panels, sub-panels and step-down transformers', () => {
    const fed = transformerStationIds({
      transformers: [
        { id: 'main', fedFromPanelId: null },
        { id: 'step', fedFromPanelId: 'p1' },
        { id: 'idle', fedFromPanelId: null },
      ],
      panels: [
        { id: 'p1', parentPanelId: null, transformerId: 'main' },
        { id: 'p1a', parentPanelId: 'p1', transformerId: null },
        { id: 'p2', parentPanelId: null, transformerId: 'step' },
      ],
      circuits: [
        { id: 'c1', panelId: 'p1a' },
        { id: 'c2', panelId: 'p2' },
      ],
      stations: [
        { id: 's1', circuitId: 'c1' },
        { id: 's2', circuitId: 'c2' },
        { id: 's3', circuitId: null },
      ],
    });
    expect(fed.get('main')).toEqual(['s1', 's2']);
    expect(fed.get('step')).toEqual(['s2']);
    expect(fed.has('idle')).toBe(false);
  });
});
