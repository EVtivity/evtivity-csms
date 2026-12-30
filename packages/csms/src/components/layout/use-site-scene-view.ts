// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the 3D view of a site draws, from its stations, settings and equipment:
// the place of every charger and its stalls, the power equipment, the cable runs
// with their live power, and the scene built from them (`SceneLayout`).

import { useCallback, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { isVehicleBodyType, type VehicleBodyType } from '@evtivity/lib/vehicle-appearance';
import { type RoadSignSet, type SiteRegion } from '@evtivity/lib/site-region';
import {
  freeSolarPlacement,
  freeSpotRects,
  showsLoadPanels,
  solarCanopySize,
  spotVehicleBodyType,
  usesDepotSpots,
  usesFreePositions,
} from '@evtivity/lib/site-layout';
import { stationDisplayState, stationStateColor } from '@evtivity/lib/charger-status';
import { resolveCssColor } from '@/lib/css-color';
import type { SceneStation } from './site-layout-scene-types';
import type { LayoutStation } from './StationCard';
import {
  FACADE_Z,
  rowFrontZ,
  lotOf,
  stationBackShift,
  stationProp,
  virtualSignOf,
  wallMounted,
} from './site-layout-grid';
import { carPortOf, evseFlows } from './site-layout-cable';
import { evseLampState } from './site-layout-evse-lamp';
import { connectorKindOf } from './site-layout-connectors';
import {
  assetConnections,
  loadFlows,
  linkHierarchy,
  supplyLinks,
  transformerLoads,
  withSplitCabinets,
  loadLinks,
  facadeLinks,
  placeFacadePanels,
  placePanels,
  withUnitChargers,
  type AssetConnection,
  type SupplyAsset,
} from './site-layout-links';
import { sceneCar } from './site-layout-car';
import { drawnEvseConnectors, sessionEvseIndex, stationPlugs } from './site-layout-station-plugs';
import { terminalSide } from './layout-terminals';
import { stationMaxPowerKw } from './StationLayoutPopup';
import {
  accessOf,
  customDispenserXsOf,
  depotPlacesOf,
  depotSpansOf,
  equipmentPadsOf,
  freeGroundOf,
  freePlacesOf,
  kindsOf,
  linkGroundOf,
  linkPointsOf,
  movedLinkPoints,
  movedPlaces,
  movedScenePose,
  onFacade,
  pairIdsOf,
  placedPoseOf,
  placedSlotsOf,
  samePose,
  sharesPairOf,
  splitSpansOf,
  stallsOfStation,
  stationBays,
  stationPlaceOf,
  unitChargersOf,
  unitPartnersOf,
  unitRunSpansOf,
  visibleEnergyAssetsOf,
  visibleTransformersOf,
  type MovedStation,
} from './site-layout-placement';
import {
  freeCarStalls,
  freePropOffset,
  freePropSpot,
  freeChargerModel,
  stationConnectorTypes,
  layoutViewStations,
  type FreeStationPlace,
} from './site-layout-free';
import { lotDimensions, regionProfile } from './regions';
import { priceDisplayTexts } from './regions/eu/site-layout-model-price-display';
import { chargerEvseNumber, viewStationTerminals } from './site-layout-units';
import { accessibleSpaceBoxes } from '@evtivity/lib/site-layout-generate';
import { chargerStyle } from './site-layout-charger-styles';
import type { SiteLayout3DProps } from './SiteLayout3D';

/** The body type of a station's session vehicle, null when it names none or an unknown one. */
function sessionBodyType(s: LayoutStation): VehicleBodyType | null {
  const bodyType = s.session?.vehicle?.bodyType;
  return isVehicleBodyType(bodyType) ? bodyType : null;
}

type SceneViewInput = Pick<
  SiteLayout3DProps,
  | 'stations'
  | 'settings'
  | 'terminals'
  | 'hierarchy'
  | 'equipment'
  | 'loadManaged'
  | 'currentDrawKw'
  | 'panelPoints'
  | 'onPanels'
  | 'designed'
  | 'chargerStyles'
  | 'stationPoses'
  | 'accessibleHolders'
  | 'groundSettings'
  | 'controllers'
> & { region: SiteRegion; roadSigns?: RoadSignSet | undefined; california: boolean };

export type SiteSceneView = ReturnType<typeof useSiteSceneView>;

export function useSiteSceneView({
  stations: layoutStations,
  settings,
  terminals: stationTerminals,
  hierarchy,
  equipment,
  loadManaged,
  region,
  roadSigns,
  california,
  currentDrawKw,
  panelPoints,
  onPanels,
  designed,
  chargerStyles,
  stationPoses,
  accessibleHolders,
  groundSettings,
  controllers,
}: SceneViewInput) {
  const { i18n } = useTranslation();
  // A station with units draws one charger per unit (`layoutViewStations`,
  // site-layout-units.ts): every view below works on these view stations, a
  // station without units is the same object as given.
  const stations = useMemo(
    () => layoutViewStations(layoutStations, settings),
    [layoutStations, settings],
  );
  // The payment terminals of each view station: a unit charger shows the
  // terminals paired to its own EVSEs (`viewStationTerminals`).
  const terminals = useMemo(
    () => viewStationTerminals(stations, stationTerminals),
    [stations, stationTerminals],
  );
  // The unit charger of each view id and the run spans of the stations with
  // units (`stationSpanCount`): placement, drags and the accessible space
  // read the station as one run of spots.
  const unitOf = useMemo(() => unitChargersOf(stations), [stations]);
  const unitRunSpans = useMemo(
    () => unitRunSpansOf(layoutStations, settings),
    [layoutStations, settings],
  );
  // The partner column of each two-spot unit charger (`unitPartnerCol`).
  const unitPartners = useMemo(() => unitPartnersOf(stations), [stations]);
  // The stall, aisle and accessible space of the site's region (stored positions stay slots).
  const lot = useMemo(() => lotOf(settings, lotDimensions(region)), [settings, region]);
  // The lot the equipment stands beside: a design's own, without spots added for new stations.
  const groundLot = useMemo(
    () => (groundSettings == null ? lot : lotOf(groundSettings, lotDimensions(region))),
    [groundSettings, lot, region],
  );
  const bays = useMemo(() => stationBays(stations, settings), [stations, settings]);
  // Dual-port AC pedestals and dual-outlet DC dispensers (two spots each) and the accessible charging space.
  const sharesPair = useMemo(() => sharesPairOf(stations, settings), [stations, settings]);
  // DC split systems: a dispenser per EVSE, one spot each (`splitDispenserCount`).
  const splitSpans = useMemo(() => splitSpansOf(stations, settings), [stations, settings]);
  // A depot's dual-outlet bus chargers (`dualOutletBusCharger`) and a street's two-port
  // curb posts (`twoPortCurbPost`): two adjacent bays or parallel spots, held only while
  // the next one is on the layout and no other station's (a stored position from before
  // the rule stays valid and serves its own spot).
  const depotSpans = useMemo(
    () => depotSpansOf(stations, bays, settings),
    [stations, bays, settings],
  );
  // AC or DC by station, for where its charger stands in its spot.
  const kinds = useMemo(() => kindsOf(stations), [stations]);
  // A pair holds only while its partner spot is free (`settlePairs`): a stored
  // position from before a kind paired stays valid.
  const placedSlots = useMemo(
    () => placedSlotsOf(stations, bays, sharesPair, splitSpans, depotSpans, unitRunSpans, settings),
    [stations, bays, sharesPair, splitSpans, depotSpans, unitRunSpans, settings],
  );
  const pairIds = useMemo(() => pairIdsOf(placedSlots), [placedSlots]);
  const access = useMemo(
    () => accessOf(placedSlots, settings, accessibleHolders),
    [placedSlots, settings, accessibleHolders],
  );
  const custom = usesFreePositions(settings);
  const depot = usesDepotSpots(settings);
  const freePlaces = useMemo(
    () => movedPlaces(freePlacesOf(custom, stations), stationPoses),
    [custom, stations, stationPoses],
  );
  // A custom site's DC split systems: a dispenser at the head of each car spot.
  const stationById = useMemo(() => new Map(stations.map((s) => [s.id, s])), [stations]);
  const customDispenserXs = useCallback(
    (id: string, place: FreeStationPlace): number[] | null =>
      customDispenserXsOf(stationById, id, place),
    [stationById],
  );
  // A depot: each station in its slot's bus bay or truck lane, one spot each; a
  // dual-outlet bus charger on the line between its two bays (`depotSpans`).
  const depotPlaces = useMemo(
    () => movedPlaces(depotPlacesOf(depot, bays, lot, depotSpans), stationPoses),
    [depot, bays, lot, depotSpans, stationPoses],
  );
  // Where each station stands and its stalls, then the chargers the designer moved
  // off their spot of the lot (a custom site and a depot: in their places above).
  const stationPlaces = useMemo(
    () =>
      new Map(
        stations.map((s) => [
          s.id,
          stationPlaceOf(s, bays, freePlaces, depotPlaces, depotSpans, lot, (id, bay) =>
            stallsOfStation(id, bay, lot, pairIds, unitPartners, access, splitSpans),
          ),
        ]),
      ),
    [
      stations,
      bays,
      freePlaces,
      depotPlaces,
      depotSpans,
      lot,
      pairIds,
      unitPartners,
      access,
      splitSpans,
    ],
  );
  const movedStations = useMemo(() => {
    const out = new Map<string, MovedStation>();
    if (stationPoses == null) return out;
    for (const s of stations) {
      const place = stationPlaces.get(s.id);
      const to = stationPoses.get(s.id);
      if (place == null || to == null || place.place != null) continue;
      const from = placedPoseOf(s, place, lot);
      if (!samePose(from, to)) out.set(s.id, { from, to });
    }
    return out;
  }, [stations, stationPlaces, stationPoses, lot]);
  // The ground the equipment stands beside: a custom site's stations' spots, a depot's bays and lanes.
  const freeGround = useMemo(
    () => freeGroundOf(custom, depot, freePlaces, groundLot),
    [custom, depot, freePlaces, groundLot],
  );
  // Transformers, batteries, solar canopies and load management panels show on
  // a parking lot only; the other site types keep them stored, hidden.
  const transformers = useMemo(() => visibleTransformersOf(settings), [settings]);
  const energyAssets = useMemo(() => visibleEnergyAssetsOf(settings), [settings]);
  // The transformer and battery pads the feeders keep outside of.
  const equipmentPads = useMemo(
    () => equipmentPadsOf(transformers, energyAssets),
    [transformers, energyAssets],
  );
  // One panel model per load management panel, whether or not load management is on.
  const drawsPanels = hierarchy != null && showsLoadPanels(settings);
  // The ground the cable runs keep to (the lot, the yard, a custom site's
  // stations' spots) and the transformer the switchboards stand beside.
  const linkGround = useMemo(() => linkGroundOf(freeGround, groundLot), [freeGround, groundLot]);
  // The switchboards stand at the transformers (one equipment group per transformer).
  const linkTransformers = transformers;
  // Where each station's cables end: its charger and the back of it.
  const linkPoints = useMemo(
    () =>
      movedLinkPoints(
        linkPointsOf({
          drawsPanels,
          custom,
          depot,
          freePlaces,
          depotPlaces,
          bays,
          lot,
          pairIds,
          unitPartners,
          kinds,
          splitSpans,
          depotSpans,
          customDispenserXs,
        }),
        movedStations,
      ),
    [
      drawsPanels,
      custom,
      depot,
      freePlaces,
      depotPlaces,
      bays,
      lot,
      pairIds,
      unitPartners,
      kinds,
      splitSpans,
      depotSpans,
      customDispenserXs,
      movedStations,
    ],
  );
  // The AC stations: their panelboards stand beside them (placePanels).
  const acStationIds = useMemo(
    () => new Set([...kinds].filter(([, kind]) => kind === 'ac').map(([id]) => id)),
    [kinds],
  );
  // An office or retail site hangs its AC panelboards on the facade.
  const office = lot.siteType === 'office_retail';
  // The hierarchy as the view routes it: a split system's circuit feeds its
  // power cabinet on the equipment pad, which feeds its dispensers.
  // The panels as the view routes them: each top-level switchboard at the
  // service transformer that names it, a step-down transformer between its
  // switchboard and the panelboard it feeds (inside the building at an
  // office or retail site, so not drawn there).
  const linked = useMemo(() => {
    if (hierarchy == null) return null;
    const kva = new Map((equipment?.transformers ?? []).map((tr) => [tr.id, tr.ratedKva]));
    // No step-down in an office building or a region supplied at 230/400 V (`RegionProfile.stepDowns`).
    return linkHierarchy(hierarchy, {
      stepDowns: !office && regionProfile(region).stepDowns,
      kvaOf: (id) => kva.get(id) ?? null,
    });
  }, [hierarchy, office, equipment, region]);
  // The view ids of each station with units, in order: its circuit runs on to every unit charger.
  const unitChargerIds = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const s of stations) {
      const unit = s.unitCharger;
      if (unit == null) continue;
      const list = out.get(unit.stationUuid) ?? [];
      list.push(s.id);
      out.set(unit.stationUuid, list);
    }
    return out;
  }, [stations]);
  const routed = useMemo(() => {
    if (linked == null) return null;
    if (office) return withUnitChargers(linked, unitChargerIds);
    const spans = new Map(splitSpans);
    for (const [id, place] of freePlaces) {
      const xs = customDispenserXs(id, place);
      if (xs != null) spans.set(id, xs.length);
    }
    return withUnitChargers(withSplitCabinets(linked, spans), unitChargerIds);
  }, [linked, office, splitSpans, freePlaces, customDispenserXs, unitChargerIds]);
  // The load of each transformer and the supply of each battery and solar
  // asset, as the load management reply has them.
  const transformerLoadsById = useMemo(
    () =>
      hierarchy == null
        ? new Map<string, { drawKw: number; capacityKw: number }>()
        : transformerLoads(hierarchy),
    [hierarchy],
  );
  const connections = useMemo(
    () => (hierarchy == null ? new Map<string, AssetConnection>() : assetConnections(hierarchy)),
    [hierarchy],
  );
  const placedPanels = useMemo(
    () =>
      routed == null || !drawsPanels
        ? []
        : office
          ? placeFacadePanels(routed, linkPoints, acStationIds, FACADE_Z, lot.spotW)
          : placePanels(
              routed,
              linkGround,
              linkTransformers,
              linkPoints,
              acStationIds,
              equipmentPads,
              settings.wholeRows === true,
            ),
    [
      routed,
      drawsPanels,
      office,
      lot,
      linkGround,
      linkTransformers,
      linkPoints,
      acStationIds,
      equipmentPads,
      settings,
    ],
  );
  // Where the designer moved a panel, it stands there and its links follow.
  const panels = useMemo(
    () =>
      panelPoints == null || panelPoints.size === 0
        ? placedPanels
        : placedPanels.map((p) => {
            const at = panelPoints.get(p.id);
            return at == null ? p : { ...p, point: { x: at.x, z: at.z } };
          }),
    [placedPanels, panelPoints],
  );
  useEffect(() => {
    onPanels?.(placedPanels.map((p) => ({ id: p.id, name: p.name, x: p.point.x, z: p.point.z })));
  }, [placedPanels, onPanels]);
  const routedLinks = useMemo(
    () =>
      routed == null || !drawsPanels
        ? { segments: [], labels: [] }
        : office
          ? facadeLinks(routed, panels, linkPoints)
          : loadLinks(
              routed,
              panels,
              linkPoints,
              linkGround,
              linkTransformers,
              acStationIds,
              equipmentPads,
              settings.wholeRows === true,
            ),
    [
      routed,
      drawsPanels,
      office,
      panels,
      linkPoints,
      linkGround,
      linkTransformers,
      acStationIds,
      equipmentPads,
      settings,
    ],
  );

  // The battery and solar runs to their connection points (switchboard,
  // panelboard or service transformer), with the green flow while the asset
  // gives supply (a fresh reading).
  const supply = useMemo(() => {
    if (!drawsPanels || office) return [];
    const targets = new Map<string, { x: number; z: number }>([
      ...panels.map((p): [string, { x: number; z: number }] => [p.id, p.point]),
      ...transformers.map((tr): [string, { x: number; z: number }] => [tr.id, tr]),
    ]);
    const assets: SupplyAsset[] = energyAssets.map((a) => {
      if (a.type === 'battery') return { id: a.id, point: { x: a.x, z: a.z } };
      if (custom || depot) {
        const at = freeSolarPlacement(a, settings, lot.dims);
        return { id: a.id, point: { x: at.x, z: at.z } };
      }
      return { id: a.id, rowZ: rowFrontZ(a.row, lot) + lot.spotD / 2 };
    });
    return supplyLinks(assets, connections, targets, linkGround);
  }, [
    drawsPanels,
    office,
    panels,
    transformers,
    energyAssets,
    custom,
    depot,
    settings,
    lot,
    connections,
    linkGround,
  ]);

  // Without load management: no cable runs and no circuit or station labels;
  // each panel keeps a label with its name and breaker rating, no kW limit.
  const links = useMemo(
    () =>
      loadManaged
        ? { segments: [...routedLinks.segments, ...supply], labels: routedLinks.labels }
        : {
            segments: [],
            labels: routedLinks.labels
              .filter((l) => l.kind === 'panel')
              .map((l) => ({ ...l, kw: null })),
          },
    [loadManaged, routedLinks, supply],
  );

  // The live power on the links and the panels' draw against their limits.
  const flows = useMemo(
    () => (routed == null || !loadManaged ? null : loadFlows(routed, currentDrawKw)),
    [routed, loadManaged, currentDrawKw],
  );

  const sceneLayout = useMemo(() => {
    const sceneStations: SceneStation[] = stations.map((s) => {
      const state = stationDisplayState(s);
      const at =
        stationPlaces.get(s.id) ??
        stationPlaceOf(s, bays, freePlaces, depotPlaces, depotSpans, lot, () => null);
      const { bay, place, spotType, curbPair, stalls } = at;
      const moved = movedStations.get(s.id);
      // What the charger screen shows: the layout reply's screen text, else the display message.
      const message = s.screenMessage?.text ?? s.displayMessage ?? '';
      // The charge port of the session's car (stable per session, else per station).
      const look = {
        ...sceneCar(
          s.session?.vehicle != null ? { ...s.session.vehicle, bodyType: null } : null,
          spotVehicleBodyType(spotType, sessionBodyType(s)),
        ),
        port: carPortOf(s.session?.id ?? s.id),
      };
      // A charger serving two or more stalls: a vehicle in the stall of each
      // EVSE with a plug in (the session's vehicle in the first, a default
      // sedan in another; a unit charger each EVSE's own session's vehicle).
      // A custom site's charger with a car spot per EVSE serves them the same way.
      const evses = [...s.evses].sort((a, b) => a.evseId - b.evseId);
      const freeStalls = place != null ? freeCarStalls(place) : null;
      // A dual-outlet bus charger: a bus in the bay of each outlet (EVSE) with a plug in.
      const busStalls =
        place != null &&
        spotType === 'bus_bay' &&
        place.spots > 1 &&
        freeChargerModel(spotType, s.chargingKind, stationConnectorTypes(s)) === 'bus_dispenser'
          ? freeSpotRects(place.spots, 'bus_bay').map((r) => ({ x: (r.minX + r.maxX) / 2 }))
          : null;
      const dispensers =
        stalls?.dispensers === true
          ? stalls.stalls.map((st) => st.x)
          : place != null
            ? customDispenserXs(s.id, place)
            : null;
      const split = dispensers != null && dispensers.length > 1;
      // The style the designer picked (a station with units keeps its automatic models).
      const picked = s.unitCharger == null ? chargerStyles?.get(s.id) : undefined;
      // A wall box style hangs on the facade; any other style stands at the spot, and so
      // does the post of a charger the designer moved off the facade.
      const offFacade = moved != null && !onFacade(moved);
      const style =
        picked != null && offFacade && chargerStyle(picked).facadeOnly ? undefined : picked;
      const wallHere =
        wallMounted(bay, lot, s.chargingKind) &&
        !offFacade &&
        (style == null || chargerStyle(style).facadeOnly);
      // The connectors drawn per EVSE: a split system per satellite, else up to CHARGER_PORT_LIMITS.
      const drawn = drawnEvseConnectors(s.chargingKind, evses, split);
      const stallList = stalls?.stalls ?? freeStalls ?? busStalls;
      const anyPlugged = evses.some((e) => e.connectors.some((c) => c.isPluggedIn));
      // Each stall's car is the car of that EVSE's own session.
      const evseCar = (i: number) => {
        const own = evses[i]?.session;
        // A bus bay or truck lane takes its own vehicle type, a car spot the default sedan.
        const body = spotType === 'car' ? undefined : spotVehicleBodyType(spotType, null);
        return own != null
          ? {
              ...sceneCar(own.vehicle != null ? { ...own.vehicle, bodyType: null } : null, body),
              port: carPortOf(own.id),
            }
          : { ...sceneCar(null, body), port: carPortOf(`${s.id}:${String(i)}`) };
      };
      const plugs = stationPlugs({
        evses,
        drawn,
        stallCount: stallList?.length ?? 1,
        carShown: stationProp(state, anyPlugged) === 'car',
        homeEvse: sessionEvseIndex(s.session, evses),
        // The station's session car on its own EVSE's stall (else the first plugged one);
        // every other stall the car of its EVSE's own session.
        carOf: (i, first) => (i === first ? look : evseCar(i)),
      });
      const { pluggedIn, firstPlugged, plugged, stallCars } = plugs;
      // The charge flow: on the cable of each EVSE that delivers energy now.
      const flows = evses.map(evseFlows);
      // The connector type of each drawn connector (holsters and the plug in
      // the car) and, per EVSE, the connector that is plugged in.
      const dc = s.chargingKind === 'dc';
      const connectorKinds = evses.map((e) =>
        e.connectors.map((c) => connectorKindOf(c.connectorType, dc)),
      );
      return {
        cableFlow: flows.some(Boolean),
        connectorKinds,
        pluggedSlot: { evse: firstPlugged, connector: plugged[firstPlugged] ?? 0 },
        stallPlugged: plugged,
        ...(stalls != null
          ? {
              stalls: stalls.stalls,
              shiftX: stalls.shiftX,
              carOffsetX: stalls.stalls[firstPlugged]?.x ?? stalls.stalls[0]?.x ?? 0,
            }
          : {}),
        ...(place != null
          ? {
              free: place.placement,
              spots: place.spots,
              carOffsetX: freePropOffset(s, place.spots),
              propSpot: freePropSpot(s, place.spots),
              charger: freeChargerModel(spotType, s.chargingKind, stationConnectorTypes(s)),
              ...(freeStalls != null ? { stalls: freeStalls } : {}),
            }
          : {}),
        ...(stallCars != null ? { stallCars, stallFlows: flows } : {}),
        ...(curbPair ? { curbPair: true } : {}),
        // A DC split system's dispensers, and the holstered cables of each
        // dispenser: one per connector (a split system per EVSE, else all of
        // the station's connectors on its one dispenser).
        ...(split
          ? { dispensers, cables: drawn.slice(0, dispensers.length) }
          : style === 'dc_slim_post'
            ? // The slim single-cable post: one satellite class body at the spot.
              { dispensers: [0], cables: [drawn[0] ?? 1] }
            : // One unit: its EVSEs and connectors up to CHARGER_PORT_LIMITS.
              { cables: [drawn.reduce((n, c) => n + c, 0)], evseConnectors: drawn }),
        ...(style != null ? { style } : {}),
        message: message === '' ? null : message,
        // The station's tariff on its price display, in the viewer's language.
        ...(s.priceDisplay != null
          ? { priceTexts: priceDisplayTexts(s.priceDisplay, i18n.language) }
          : {}),
        id: s.id,
        kind: s.chargingKind,
        bay,
        backShift: place == null ? stationBackShift(bay, lot, s.chargingKind, wallHere) : 0,
        ...(moved != null ? { pose: movedScenePose(s, bay, lot, moved, wallHere) } : {}),
        lightColor: resolveCssColor(stationStateColor(state)),
        // Each EVSE's number and own light (the plates of a charger with more than one EVSE).
        evseLamps: evses.map((e) => {
          const lamp = evseLampState(
            { status: s.status, statusReason: s.statusReason, state, evses: s.evses },
            e,
          );
          return {
            number: e.evseId,
            color: resolveCssColor(stationStateColor(lamp.state)),
            pulsing: lamp.pulsing,
            blinking: lamp.blinking,
          };
        }),
        // A unit charger's box number plate (site-layout-model-unit-plate.ts).
        ...(s.unitCharger?.number != null ? { unitPlate: { number: s.unitCharger.number } } : {}),
        lit: state !== 'offline',
        pulsing: state === 'charging',
        glow: state === 'charging',
        wall: wallHere,
        // A car stands wherever a connector is plugged in, after a fault too.
        prop: stationProp(state, pluggedIn.includes(true)),
        virtualSign: virtualSignOf(state),
        // No known vehicle: a sedan, a bus in a bus bay, a semi truck in a truck lane;
        // a vehicle that does not fit a bus bay or truck lane (a car) draws that default.
        car: look,
        blinking: state === 'faulted',
        // The AFIR price display threshold reads the station's top power.
        maxPowerKw: stationMaxPowerKw(s),
        terminals: (terminals.get(s.id) ?? []).map((term) => ({
          id: term.id,
          // A unit charger's reader stands at the port of its EVSE within the unit.
          side: terminalSide(chargerEvseNumber(s, term.evseNumber)),
          evse: chargerEvseNumber(s, term.evseNumber),
          hasDisplay: term.hasDisplay,
          online: term.online,
        })),
      };
    });
    return {
      lot,
      stations: sceneStations,
      transformers: transformers.map((tr) => ({ id: tr.id, x: tr.x, z: tr.z })),
      batteries: energyAssets.flatMap((a) =>
        a.type === 'battery' ? [{ id: a.id, x: a.x, z: a.z }] : [],
      ),
      solar: energyAssets.flatMap((a) =>
        a.type === 'solar'
          ? [
              {
                id: a.id,
                row: a.row,
                ...(custom || depot
                  ? {
                      free: {
                        ...freeSolarPlacement(a, settings, lot.dims),
                        ...solarCanopySize(a.capacityKwp),
                      },
                    }
                  : {}),
              },
            ]
          : [],
      ),
      panels: panels.map((p) => ({
        id: p.id,
        x: p.point.x,
        z: p.point.z,
        model: p.model,
        ...(p.kva !== undefined ? { kva: p.kva } : {}),
        turn: p.turn,
      })),
      links,
      region,
      ...(roadSigns != null ? { roadSigns } : {}),
      california,
      accessible: access != null ? accessibleSpaceBoxes(access, lot) : null,
      designed: designed ?? null,
      ...(controllers != null ? { controllers } : {}),
    };
  }, [
    access,
    pairIds,
    unitPartners,
    region,
    roadSigns,
    california,
    stations,
    bays,
    stationPlaces,
    movedStations,
    lot,
    transformers,
    energyAssets,
    panels,
    terminals,
    links,
    freePlaces,
    depotPlaces,
    custom,
    depot,
    settings,
    designed,
    chargerStyles,
    controllers,
    i18n.language,
  ]);
  return {
    /** The view stations: one per charger (a station with units draws one per unit). */
    stations,
    terminals,
    unitOf,
    depot,
    transformers,
    energyAssets,
    transformerLoadsById,
    connections,
    links,
    flows,
    sceneLayout,
  };
}
