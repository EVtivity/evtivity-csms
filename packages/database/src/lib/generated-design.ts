// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Saves the generated layout of a site as its design, the document the
// designer's first Save would send: for the layouts of earlier releases
// (site-layout-conversion.ts) and the demo sites (seed-demo-layout.ts).

import { and, eq, inArray, isNull } from 'drizzle-orm';
import { siteTypeOf } from '@evtivity/lib/site-layout';
import { DESIGN_VERSION } from '@evtivity/lib/site-layout-design';
import {
  layoutForType,
  type LayoutBase,
  type LayoutStation,
  type StationPlace,
} from '@evtivity/lib/site-layout-generate';
import type { db } from '../config.js';
import { isOperatorStation } from './conformance-stations.js';
import { chargingStations, connectors, evses, stationUnits } from '../schema/assets.js';
import { saveSiteLayoutDesign, type SavedSiteLayoutDesign } from './site-layout-design.js';
import { readSiteLayout, type SiteLayout } from './station-layout.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The site's stations as the generated layout draws them, without their live state. */
async function readDrawnStations(
  tx: Tx,
  layout: Pick<SiteLayout, 'stations'>,
  places: Readonly<Record<string, StationPlace>>,
): Promise<LayoutStation[]> {
  const ids = layout.stations.map((s) => s.id);
  if (ids.length === 0) return [];
  const [stationRows, evseRows, connectorRows, unitRows] = await Promise.all([
    tx
      .select({
        id: chargingStations.id,
        stationId: chargingStations.stationId,
        model: chargingStations.model,
        securityProfile: chargingStations.securityProfile,
      })
      .from(chargingStations)
      .where(and(inArray(chargingStations.id, ids), isOperatorStation())),
    tx
      .select({
        id: evses.id,
        stationId: evses.stationId,
        evseId: evses.evseId,
        unitId: evses.unitId,
      })
      .from(evses)
      .where(and(inArray(evses.stationId, ids), isNull(evses.retiredAt)))
      .orderBy(evses.stationId, evses.evseId),
    tx
      .select({
        evseId: connectors.evseId,
        connectorId: connectors.connectorId,
        connectorType: connectors.connectorType,
        maxPowerKw: connectors.maxPowerKw,
      })
      .from(connectors)
      .innerJoin(evses, eq(evses.id, connectors.evseId))
      .where(and(inArray(evses.stationId, ids), isNull(connectors.retiredAt)))
      .orderBy(connectors.evseId, connectors.connectorId),
    tx
      .select({ id: stationUnits.id, stationId: stationUnits.stationId, name: stationUnits.name })
      .from(stationUnits)
      .where(inArray(stationUnits.stationId, ids))
      .orderBy(stationUnits.sortOrder, stationUnits.name, stationUnits.id),
  ]);
  const rowOf = new Map(stationRows.map((r) => [r.id, r]));
  return layout.stations.flatMap(({ id, kind }): LayoutStation[] => {
    const row = rowOf.get(id);
    const at = places[id];
    if (row == null || at == null) return [];
    const own = evseRows.filter((e) => e.stationId === id);
    return [
      {
        id,
        stationId: row.stationId,
        model: row.model,
        status: 'available',
        isOnline: true,
        securityProfile: row.securityProfile,
        positionX: at.x,
        positionY: at.y,
        freePosition: at.free,
        placed: true,
        chargingKind: kind?.charging ?? 'ac',
        cellular: false,
        inMaintenance: false,
        displayMessage: null,
        units: unitRows
          .filter((u) => u.stationId === id)
          .map((u) => ({
            id: u.id,
            name: u.name,
            evseIds: own.filter((e) => e.unitId === u.id).map((e) => e.evseId),
          })),
        evses: own.map((e) => ({
          evseId: e.evseId,
          unitId: e.unitId,
          status: 'available',
          connectors: connectorRows
            .filter((c) => c.evseId === e.id)
            .map((c) => ({
              connectorId: c.connectorId,
              connectorType: c.connectorType,
              maxPowerKw: c.maxPowerKw == null ? null : Number(c.maxPowerKw),
              status: 'available',
              isPluggedIn: false,
              energyDeliveredWh: null,
            })),
        })),
      },
    ];
  });
}

/** Saves the drawing of `base` (its settings and station places) as the site's first design. */
export async function saveGeneratedDesign(
  tx: Tx,
  input: { siteId: string; base: LayoutBase; userId: string },
): Promise<SavedSiteLayoutDesign> {
  const { siteId, base, userId } = input;
  const layout = await readSiteLayout(siteId, tx);
  if (layout == null) throw new Error(`Site ${siteId} not found`);
  const siteType = siteTypeOf(base.settings ?? {});
  const { floors } = layoutForType(
    {
      stations: await readDrawnStations(tx, layout, base.places),
      stored: base.settings,
      equipment: layout.equipment,
      region: layout.region,
    },
    siteType,
  );
  return saveSiteLayoutDesign(tx, {
    siteId,
    revision: 0,
    document: { v: DESIGN_VERSION, siteType, floors },
    userId,
    base,
  });
}
