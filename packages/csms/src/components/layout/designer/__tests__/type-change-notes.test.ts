// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import type { SiteLayoutSettings } from '@evtivity/lib/site-layout';
import { typeChangeNotes } from '../type-change-notes';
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

  it('says nothing for a site that gives nothing up', () => {
    const curb = SITES.curbside;
    if (curb == null) throw new Error('no site');
    expect(typeChangeNotes(curb, 'campus')).toEqual([]);
  });
});
