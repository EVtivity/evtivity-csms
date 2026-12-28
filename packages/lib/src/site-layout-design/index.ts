// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The site layout design model, shared by the designer and the API. Browser-safe.

export {
  MAX_COORD_M,
  MAX_SIZE_M,
  MAX_POINTS,
  SHAPE_FAULT,
  angleDeg,
  pointSchema,
  rectGeometry,
  polygonGeometry,
  polylineGeometry,
  pointGeometry,
  normalizeDeg,
  polygonArea,
  polylineLength,
  segmentsIntersect,
  selfIntersects,
  rectCorners,
  convexOverlap,
} from './geometry.js';
export type {
  Point,
  RectGeometry,
  PolygonGeometry,
  PolylineGeometry,
  PointGeometry,
  Geometry,
  GeometryType,
} from './geometry.js';
export {
  STALL_ANGLES,
  ROAD_SIGN_FACES,
  BUILDING_STYLES,
  LAYERS,
  SURFACE_MATERIALS,
  SURFACE_KINDS,
  LABEL_TEXT_MAX,
  SPACE_NUMBER_MAX,
  SIGN_TEXT_MAX,
  ELEMENT_SCHEMAS,
  ELEMENT_KINDS,
  KINDS,
  isElementKind,
} from './kinds.js';
export type {
  StallAngle,
  BuildingStyle,
  Layer,
  SurfaceMaterial,
  Appearance,
  ElementKind,
  ElementOf,
  DesignElement,
  KindFacts,
} from './kinds.js';
export {
  CURRENT_VERSION,
  UPGRADERS,
  readElement,
  checkElementForWrite,
  elementFault,
  readElements,
} from './versions.js';
export type {
  Upgrader,
  UpgraderChains,
  SkipReason,
  ReadResult,
  ElementFault,
  WriteResult,
} from './versions.js';
export {
  scaleForDistance,
  fitToPoints,
  planToSite,
  siteToPlan,
  initialCalibration,
  rescaleAbout,
  moveCalibration,
  turnCalibration,
  planCenter,
} from './calibration.js';
export type { PixelPoint, Calibration } from './calibration.js';
export type {
  EquipmentKind,
  PlacedEquipment,
  EvseSpace,
  ItemGroup,
  FloorPlan,
  DesignFloor,
  ReportCode,
  ReportItem,
  Conversion,
} from './floor.js';
export { FLOOR_NAME_MAX, UNIT_VIEW_ID_SEPARATOR, stationIdOfViewId } from './floor.js';
export { POINT_MARK_RADIUS_M, PLAN_TEXT_M, PLAN_ROLES, planPrimitives } from './primitives.js';
export type { PlanRole, PlanPrimitive } from './primitives.js';
export {
  ANGLED_PARKING,
  STALL_90,
  GARAGE_GRID,
  CLEAR_HEIGHT,
  GARAGE_RAMP,
  TRUCK_BAY,
  CANOPY_CLEAR_HEIGHT_M,
  RESIDENTIAL,
  MARKINGS,
  WALKWAY_M,
  SPEED_BUMP,
  WALL_M,
  STAIR_CORE,
  ELEVATOR_CORE,
  BUILDING_FOOTPRINTS,
  WALL_SIGN,
  WALL_SIGN_TOP_GAP_M,
  WALL_SNAP_M,
  SURFACE_TILE,
  GATEHOUSE,
  gatehouseFootprint,
  BUS_WASH,
  MAINTENANCE_BAY,
  maintenanceBayWidths,
  STAFF_PARKING,
  DEPOT_FENCE,
  SLIDE_GATE,
  GATE_OPERATOR,
  slideGateCounterbalanceM,
  PLANTING_BED,
  POND,
  BENCH,
} from './standards.js';
export {
  CHARGER_STYLE_IDS,
  CHARGER_STYLES,
  chargerStyle,
  isChargerStyleId,
  isSocketConnectorType,
  stylesFor,
  CONTROLLER_STYLE_IDS,
  isControllerStyleId,
  chargerConfigOf,
  stationFixedModel,
  designWallMount,
  drawnTypeSettings,
  fittingStyleIds,
} from './charger-styles.js';
export type {
  FixedChargerModel,
  FixedModelStation,
  WallMountSettings,
  ChargerConfig,
  ChargerStyleId,
  ChargerStyle,
  ControllerStyleId,
  ChargerConfigEvse,
} from './charger-styles.js';
export {
  DESIGN_VERSION,
  designFields,
  readStoredFloors,
  readDesign,
  withSkippedElements,
  designToStored,
  checkDesignForWrite,
  skippedToStore,
  MAX_DESIGN_POINTS,
} from './design.js';
export type {
  SiteLayoutDesign,
  StoredSiteLayoutDesign,
  SkippedElement,
  DesignReadResult,
  DesignWriteResult,
  DesignRefusal,
  KeptElement,
} from './design.js';
export {
  DESIGN_SITE_TYPES,
  DESIGNER_SITE_TYPES,
  isDesignSiteType,
  isDesignerSiteType,
  isGeneratedSiteType,
  storedTypeOf,
} from './site-types.js';
export type { DesignSiteType, DesignerSiteType } from './site-types.js';
export { DRAFT_VERSION, readDraft, draftToJson } from './draft.js';
export {
  DESIGN_SETTING_FIELDS,
  designSettingsSchema,
  effectiveDesignSettings,
} from './settings.js';
export type { DesignSettingField, DesignSettings } from './settings.js';
export { canonicalJson } from '../canonical-json.js';
export type { DesignDraft, DraftReadResult } from './draft.js';
