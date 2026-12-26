// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The fixture sites as the designer reads them, by the name of the type each is drawn as.

import { NO_POWER_EQUIPMENT } from '@evtivity/lib/site-layout';
import { isCaliforniaSite, siteRegion } from '@evtivity/lib/site-region';
import type { FixtureSite } from './fixture-site';
import harbor from '../fixtures/harbor-point.json';
import lakeside from '../fixtures/lakeside-retail.json';
import maple from '../fixtures/maple-street.json';
import northgate from '../fixtures/northgate-depot.json';
import parkhaus from '../fixtures/parkhaus-lindenhof.json';
import willow from '../fixtures/willow-creek.json';
import type { LayoutStation } from '../../../StationCard';
import { ownTypeOf } from '@evtivity/lib/site-layout-generate';
import type { DesignerSite } from '../../designer-site';

export function designerSiteOf(fixture: unknown): DesignerSite {
  const f = fixture as FixtureSite;
  return {
    stations: f.layout,
    stored: f.site.layoutSettings,
    equipment: f.site.powerEquipment ?? NO_POWER_EQUIPMENT,
    hierarchy: f.loadManagement?.hierarchy ?? null,
    region: siteRegion(f.site),
    california: isCaliforniaSite(f.site),
    logoUrl: null,
    ownType: ownTypeOf(f.site.layoutSettings),
  };
}

/** One site of each current type, and a German parking lot. */
export const SITES: Readonly<Record<string, DesignerSite>> = {
  'parking lot': designerSiteOf(harbor),
  'office or retail': designerSiteOf(lakeside),
  curbside: designerSiteOf(maple),
  depot: designerSiteOf(northgate),
  custom: designerSiteOf(willow),
  'German parking lot': designerSiteOf(parkhaus),
};

/** The site with a station more, a copy of its station `like` that was never placed: past the lot, as the API answers for a full one. */
export function withNewStation(site: DesignerSite, id = 'sta_new', like = 0): DesignerSite {
  const base = site.stations[like];
  if (base == null) throw new Error('the site has no station to copy');
  const added: LayoutStation = {
    ...structuredClone(base),
    id,
    stationId: 'CS-NEW',
    positionX: 20 + 200 * site.stations.length,
    positionY: 6020,
    placed: false,
    freePosition: null,
  };
  return { ...site, stations: [...site.stations, added] };
}
