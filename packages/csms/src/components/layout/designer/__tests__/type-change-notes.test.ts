// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import type { SiteLayoutSettings } from '@evtivity/lib/site-layout';
import { typeChangeNotes } from '../type-change-notes';
import { settingsForType } from '../site-layout-values';
import { SITES } from './helpers/designer-sites';

vi.mock('@/lib/api', () => ({ api: {} }));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

const lot = SITES['parking lot'];
const depot = SITES.depot;
if (lot == null || depot == null) throw new Error('no sites');
const carport = {
  ...lot,
  stored: { ...(lot.stored as SiteLayoutSettings), chargerPlacement: 'lot_edge' as const },
  equipment: {
    ...lot.equipment,
    energyAssets: [{ id: 'sea_1', name: 'Carport', type: 'solar' }],
  } as unknown as typeof lot.equipment,
};

describe('typeChangeNotes', () => {
  it('says what a depot gives up, for a type only a design has too', () => {
    expect(typeChangeNotes(depot, 'parking_lot')).toEqual(['typeDepot']);
    expect(typeChangeNotes(depot, 'truck_coach')).toEqual(['typeDepot']);
    expect(typeChangeNotes(depot, 'depot')).toEqual([]);
  });

  it('says what a parking lot gives up only when it has it', () => {
    expect(typeChangeNotes(carport, 'multifamily')).toEqual(['typeCarport', 'typeLotEdge']);
    expect(typeChangeNotes(carport, 'parking_lot')).toEqual([]);
    expect(
      typeChangeNotes(
        { ...carport, stored: { ...carport.stored, chargerPlacement: 'islands' } },
        'curbside',
      ),
    ).toEqual(['typeHidesPower', 'typeCarport']);
  });

  it('goes by the type the site has now, not by the one its first layout had', () => {
    // A parking lot saved as a depot since: its stored settings still name the lot.
    expect(typeChangeNotes({ ...lot, savedType: 'depot' }, 'parking_lot')).toEqual(['typeDepot']);
    expect(typeChangeNotes({ ...carport, savedType: 'curbside' }, 'parking_lot')).toEqual([]);
  });

  it('says so for Lot Edge chosen in the layout too', () => {
    const islands = {
      ...lot,
      stored: { ...(lot.stored as SiteLayoutSettings), chargerPlacement: 'islands' as const },
    };
    expect(typeChangeNotes(islands, 'multifamily', 'lot_edge')).toContain('typeLotEdge');
    expect(typeChangeNotes(islands, 'multifamily', 'islands')).not.toContain('typeLotEdge');
  });

  it('gives Lot Edge up with the parking lot, and nothing else', () => {
    const own = { rows: 4, chargerPlacement: 'lot_edge' as const };
    expect(settingsForType(own, 'parking_lot', 'curbside', 'lot_edge')).toEqual({
      rows: 4,
      chargerPlacement: 'islands',
    });
    expect(settingsForType(undefined, 'parking_lot', 'campus', 'lot_edge')).toEqual({
      chargerPlacement: 'islands',
    });
    expect(settingsForType(own, 'parking_lot', 'curbside', 'islands')).toBe(own);
    expect(settingsForType(own, 'curbside', 'parking_lot', 'islands')).toBe(own);
  });

  it('says nothing for a site that gives nothing up', () => {
    const curb = SITES.curbside;
    if (curb == null) throw new Error('no site');
    expect(typeChangeNotes(curb, 'campus')).toEqual([]);
  });
});
