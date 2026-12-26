// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The designer's style picker against the API's save check. The CSMS cannot
// import `@evtivity/database`, so the server side here is the same lib calls
// its `stationStyleFit`, `designDrawing` and `stationStyleProblem` make
// (`packages/database/src/lib/site-layout-design.ts`): the station's
// in-service EVSEs and connectors, the drawn type from the design's type and
// the stored settings, and no spot (the API does not know where a template
// places a station).

import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { layoutStationKind, type SiteLayoutSettings } from '@evtivity/lib/site-layout';
import {
  chargerConfigOf,
  designWallMount,
  drawnTypeSettings,
  fittingStyleIds,
  isGeneratedSiteType,
  stationFixedModel,
  type DesignDraft,
} from '@evtivity/lib/site-layout-design';
import { NO_POWER_EQUIPMENT } from '@evtivity/lib/site-layout';
import type { LayoutStation } from '../../StationCard';
import type { FixtureSite } from './helpers/fixture-site';
import { layoutForType, ownTypeOf } from '@evtivity/lib/site-layout-generate';
import { DESIGNER_SITE_TYPES, isDesignerSiteType } from '@evtivity/lib/site-layout-design';
import type { DesignerSite } from '../designer-site';
import { fittingStylesOf, useComponentStyles, withFittingStyles } from '../use-component-styles';
import { siteRegion } from '@evtivity/lib/site-region';

const fixtures = import.meta.glob<FixtureSite>('./fixtures/*.json', {
  import: 'default',
  eager: true,
});

/** The fit rule as the API's save check runs it for one station. */
function serverFitting(
  station: LayoutStation,
  designType: string,
  stored: SiteLayoutSettings | null,
): string[] {
  const evses = station.evses
    .filter((e) => e.retired !== true)
    .map((e) => ({ ...e, connectors: e.connectors.filter((c) => c.retired !== true) }));
  const all = evses.flatMap((e) => e.connectors);
  const kind = layoutStationKind(all);
  const units = evses.some((e) => e.unitId != null);
  const drawn = drawnTypeSettings(designType, stored);
  return fittingStyleIds({
    config: chargerConfigOf(kind.charging, evses),
    units,
    fixedModel: stationFixedModel(
      {
        kind: kind.charging,
        depot: kind.depot,
        connectorTypes: all.map((c) => c.connectorType),
        ports: evses.length || 1,
        units,
      },
      drawn.siteType,
    ),
    facade: designWallMount(drawn),
  });
}

const siteOf = (f: FixtureSite, stored: SiteLayoutSettings | null): DesignerSite => ({
  stations: f.layout,
  stored,
  equipment: f.site.powerEquipment ?? NO_POWER_EQUIPMENT,
  hierarchy: f.loadManagement?.hierarchy ?? null,
  region: siteRegion(f.site),
  california: false,
  logoUrl: null,
  ownType: ownTypeOf(stored),
  controllers: [],
});

describe('station styles: picker and save check', () => {
  // The fixture with every station as one unit over all its EVSEs (the units rule).
  const withUnits = (f: FixtureSite): FixtureSite => ({
    ...f,
    layout: f.layout.map((s) => ({
      ...s,
      units: [{ id: `unt_${s.id}`, name: 'Box 1', evseIds: s.evses.map((e) => e.evseId) }],
      evses: s.evses.map((e) => ({ ...e, unitId: `unt_${s.id}` })),
    })),
  });
  // Each fixture as stored, with units, and with office retail wall mounting (the facade rule).
  const cases = Object.values(fixtures).flatMap((f) => [
    { f, stored: f.site.layoutSettings },
    { f: withUnits(f), stored: f.site.layoutSettings },
    {
      f,
      stored: {
        ...(f.site.layoutSettings ?? {}),
        siteType: 'office_retail',
        mounting: 'wall',
      } as SiteLayoutSettings,
    },
  ]);

  it('offers exactly the styles the save check accepts on generated types, a subset on templates', () => {
    let offered = 0;
    let wallBoxes = 0;
    let compared = 0;
    let unitStations = 0;
    for (const { f, stored } of cases) {
      const site = siteOf(f, stored);
      for (const type of DESIGNER_SITE_TYPES) {
        expect(isDesignerSiteType(type)).toBe(true);
        const layout = layoutForType(site, type);
        for (const station of layout.stations) {
          const client = fittingStylesOf(station, layout.settings);
          const server = serverFitting(station, type, stored);
          compared += 1;
          if (station.evses.some((e) => e.unitId != null)) unitStations += 1;
          offered += client.length;
          wallBoxes += client.filter((id) => id.includes('wall_box')).length;
          if (isGeneratedSiteType(type)) {
            expect({ station: station.id, type, styles: client }).toEqual({
              station: station.id,
              type,
              styles: server,
            });
          } else {
            // A custom site's spot type can keep a fixed model the API does not see.
            for (const id of client) expect(server).toContain(id);
          }
        }
      }
    }
    // The table reaches real choices: offered styles and wall boxes on a facade.
    expect(compared).toBeGreaterThan(50);
    expect(offered).toBeGreaterThan(0);
    expect(wallBoxes).toBeGreaterThan(0);
    expect(unitStations).toBeGreaterThan(0);
  });
});

describe('station styles: what Save sends', () => {
  const t = ((key: string) => key) as unknown as TFunction;

  it('drops a style the station cannot take and a style of a station not on the site', () => {
    const draft = {
      v: 1,
      siteKey: 'site:s',
      savedAt: '2026-12-17T00:00:00Z',
      floors: [],
      stationStyles: { a: 'ac_twin_post', b: 'ac_slim_post', gone: 'ac_slim_post' },
    } as unknown as DesignDraft;
    const fits = new Map<string, ReadonlySet<string>>([
      ['a', new Set(['ac_slim_post'])],
      ['b', new Set(['ac_slim_post'])],
    ]);
    const sent = withFittingStyles(draft, (id) => fits.get(id));
    expect(sent.stationStyles).toEqual({ b: 'ac_slim_post' });
    // Nothing to drop: the same draft.
    const fitting = { ...draft, stationStyles: { b: 'ac_slim_post' } } as DesignDraft;
    expect(withFittingStyles(fitting, (id) => fits.get(id))).toBe(fitting);
  });

  it('the hook keeps only the fitting styles of the site stations for Save', () => {
    const f = Object.values(fixtures).find((x) =>
      x.layout.some(
        (s) =>
          fittingStylesOf(
            s,
            layoutForType(siteOf(x, x.site.layoutSettings), 'parking_lot').settings,
          ).length > 0,
      ),
    );
    if (f == null) throw new Error('no fixture with a fitting style');
    const layout = layoutForType(siteOf(f, f.site.layoutSettings), 'parking_lot');
    const station = layout.stations.find((s) => fittingStylesOf(s, layout.settings).length > 0);
    if (station == null) throw new Error('no station');
    const fit = fittingStylesOf(station, layout.settings)[0];
    const misfit = ['ac_twin_post', 'ac_slim_post', 'dc_slim_dispenser'].find(
      (id) => !fittingStylesOf(station, layout.settings).includes(id as never),
    );
    const { result } = renderHook(() =>
      useComponentStyles(layout.stations, layout.settings, [], null, t),
    );
    const base = {
      v: 1,
      siteKey: 'site:s',
      savedAt: '2026-12-17T00:00:00Z',
      floors: [],
    } as unknown as DesignDraft;
    expect(
      result.current.forSave({ ...base, stationStyles: { [station.id]: fit ?? '' } }).stationStyles,
    ).toEqual({ [station.id]: fit });
    expect(
      result.current.forSave({ ...base, stationStyles: { [station.id]: misfit ?? '' } })
        .stationStyles,
    ).toEqual({});
  });
});
