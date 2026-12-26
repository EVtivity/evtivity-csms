// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The generated layout of a site: where its stations, spots and power
// equipment stand, and the floors the site layout designer opens from it. One
// implementation, for the browser (Layout tab, Dashboard card) and the server
// (the update that turns the layouts of earlier releases into designs). Pure
// and browser-safe.

export { arrangeStations } from './arrange.js';
export type {
  ArrangedStation,
  StationPlace,
  LayoutBase,
  ArrangeInput,
  ArrangedLayout,
} from './arrange.js';
export type {
  AvatarData,
  ScreenMessageSource,
  ScreenMessage,
  LayoutEvseSession,
  LayoutUnit,
  LayoutSessionDriver,
  LayoutSessionDeparture,
  LayoutSession,
  LayoutStation,
  LayoutUnitCharger,
} from './station.js';
export {
  BAY_STATION_Z,
  CURB_M,
  SIDEWALK_M,
  CURB_POST_BACK_M,
  CURB_POST_IN_M,
  US_LOT_DIMENSIONS,
  lotDimensions,
  depotStationPlacement,
  lotOf,
  isSpot,
  chargersAtBack,
  rowFrontZ,
  parkingRowGaps,
  chargerOnIsland,
  bayTurn,
  bayToWorld,
  spotRect,
  FACADE_Z,
  BUILDING_DEPTH_M,
  BUILDING_HEIGHT_M,
  BUILDING_RIGHT_M,
  BUILDING_LEFT_M,
  wallMounted,
  chargerBehindStallHead,
  stationBackShift,
  buildingBox,
} from './lot.js';
export type { LotDimensions, Lot, Point, RowGap, Box } from './lot.js';
export {
  unitChargerViewId,
  layoutStationIdOf,
  inServiceLayoutEvses,
  layoutUnitChargers,
  layoutKindOfStation,
  layoutStationFreeSpots,
  unitChargerStatus,
  expandUnitStations,
  unitPartnerCol,
} from './unit-chargers.js';
export {
  freeStationPlaces,
  stationLayoutKindOf,
  layoutStationCountsOf,
  customSplitDispenserXs,
  freeCarStalls,
  layoutViewStations,
} from './free-places.js';
export type { FreeStationPlace } from './free-places.js';
export { curbPairStalls, lotPairPartner, accessibleSpaceBoxes, stationStalls } from './stalls.js';
export type { Stall, StationStalls, AccessibleSpaceBoxes } from './stalls.js';
export {
  stationBays,
  unitChargersOf,
  unitRunSpansOf,
  unitPartnersOf,
  sharesPairOf,
  splitSpansOf,
  depotSpansOf,
  kindsOf,
  placedSlotsOf,
  pairIdsOf,
  accessOf,
  stallsOfStation,
  freePlacesOf,
  customDispenserXsOf,
  depotPlacesOf,
  visibleTransformersOf,
  visibleEnergyAssetsOf,
  stationPlaceOf,
  normalized,
  placedPoseOf,
  sitePlacement,
} from './placement.js';
export type { PlacedSlots, AccessibleHolders, Access, StationPose } from './placement.js';
export { templateStall, GARAGE_CONCRETE, templateCounts, designTemplate } from './templates.js';
export type { TemplateCounts, TemplateResult, TemplateStall } from './templates.js';
export { STREET_RUN_OUT_M, convertGenerated } from './convert-generated.js';
export { ownTypeOf, layoutForType } from './type-layout.js';
export type { DrawnSite, TypeLayout, HeldDesign } from './type-layout.js';
