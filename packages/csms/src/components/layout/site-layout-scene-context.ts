// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The shared state and helpers of the 3D site scene, passed to each scene module.

import type { EvsePlateMount } from './regions/generic/site-layout-model-evse-plate';
import { type DepotLayout, type FreePlacement, type FreeSpotRect } from '@evtivity/lib/site-layout';
import type { VehicleBodyType } from '@evtivity/lib/vehicle-appearance';
import type { StageInsets } from './site-layout-scene-camera';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { type CarPort, type Point3 } from './site-layout-cable';
import { type SurfaceAt } from './site-layout-cable-surface';
import type { CarKit } from './site-layout-car-geometry';
import { type ConnectorKit, type ConnectorMaterials } from './site-layout-connector-geometry';
import { type CableEntry, type ConnectorKind } from './site-layout-connectors';
import type { FreeChargerModel } from './site-layout-free';
import type { VehicleInletKind } from './site-layout-vehicle-inlet';
import {
  SCREEN_MESSAGE,
  type Box,
  type ChargerLogoModel,
  type LogoPanelSpec,
  type Point,
  type VirtualSign,
} from './site-layout-grid';
import { type RaisedRect } from './site-layout-ground';
import type { LinkKind } from './site-layout-links';
import { type CableHookSpec } from './regions/generic/site-layout-model-cable-hook';
import type { WallBoxRingReader } from './regions/generic/site-layout-model-wall-box';
import type { ChargerKit, ChargerSlot } from './regions/generic/site-layout-model-charger-parts';
import type { ModelKit } from './site-layout-model-kit';
import type { BowGuardSlot } from './regions/de/site-layout-model-bow-guard';
import type { En17186Role } from './regions/eu/site-layout-model-en17186-label';
import type { EichrechtMount } from './regions/de/site-layout-model-eichrecht-display';
import type { PriceDisplayTexts } from './regions/eu/site-layout-model-price-display';
import { type PierCircle, type RowCarport } from './site-layout-solar';
import type { Daylight } from './site-layout-daylight';
import type { SurfaceLook } from './site-layout-surface';
import type { StallMarking, StallMarkingStyle } from './site-layout-stall-marking';

import {
  type Disposable,
  type LinkMeshes,
  type MaterialOptions,
  type Palette,
  type Point3Tuple,
  type SceneCallbacks,
  type SceneOptions,
  type SceneLayout,
  type SceneStation,
  type SceneTheme,
  type ScreenPoint,
  type StationMaterials,
  type StationObject,
  type Templates,
} from './site-layout-scene-types';

export interface SceneCtx {
  chargerBody: (
    g: THREE.Group,
    s: SceneStation,
    palette: Palette,
    m: StationMaterials,
  ) => { top: number; labelZ: number; glow: StationObject['glow'] };
  /** Adds the site's Local Controllers (after the stations, before their merge). */
  buildControllers: (palette: Palette) => void;
  /** The charger of a designer style with a body of its own; null for the standard chargers. */
  styledChargerBody: (
    g: THREE.Group,
    s: SceneStation,
    palette: Palette,
    m: StationMaterials,
  ) => { top: number; labelZ: number; glow: StationObject['glow'] } | null;
  container: HTMLElement;
  options: SceneOptions;
  callbacks: SceneCallbacks;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** The straight-down orthographic camera of the designer's 2D plan view. */
  planCamera: THREE.OrthographicCamera;
  /** True while the frame draws and picks through `planCamera`. */
  planView: boolean;
  controls: OrbitControls<THREE.PerspectiveCamera>;
  fog: THREE.Fog;
  daylight: Daylight;
  sun: THREE.DirectionalLight;
  carKits: Map<string, CarKit>;
  carKit: (
    bodyType: VehicleBodyType,
    port?: CarPort,
    inlet?: VehicleInletKind,
    plug?: ConnectorKind | null,
  ) => CarKit;
  /** What the scene's parts share; a new list means a scene built anew. */
  built: Disposable[];
  /** The list of the part being built (one station, or all but the stations); null: shared. */
  owner: Disposable[] | null;
  /** Runs `make` for something several parts use: it stays until the scene is built anew. */
  shared: <T>(make: () => T) => T;
  track: <T extends Disposable>(item: T) => T;
  M: (color: string, extra?: MaterialOptions) => THREE.MeshStandardMaterial;
  /** Lays a surface on a material made without `M` (site-layout-surface.ts). */
  addSurface: (material: THREE.MeshStandardMaterial, look: SurfaceLook) => void;
  /** The surface textures in use (site-layout-surface.ts), for the scene's life. */
  surfaceTextures: Map<SurfaceLook, THREE.Texture>;
  shadowed: <T extends THREE.Mesh>(mesh: T) => T;
  box: (
    w: number,
    h: number,
    d: number,
    material: THREE.Material | THREE.Material[],
  ) => THREE.Mesh<THREE.BoxGeometry>;
  cylinder: (
    r: number,
    h: number,
    segments: number,
    material: THREE.Material,
  ) => THREE.Mesh<THREE.CylinderGeometry, THREE.Material>;
  roundedPrism: (
    w: number,
    d: number,
    h: number,
    r: number,
    material: THREE.Material,
  ) => THREE.Mesh<THREE.ExtrudeGeometry, THREE.Material>;
  /**
   * The number plate of EVSE `index` of a station (site-layout-scene-evse-plates.ts)
   * and the material of its status light, which the EVSE's own port lights share.
   */
  addEvsePlate: (
    g: THREE.Object3D,
    s: SceneStation,
    index: number,
    mount: EvsePlateMount,
  ) => { plate: THREE.Group; light: THREE.MeshStandardMaterial };
  /**
   * A port's own status light (a pedestal lens, a wall box ring) in the
   * material of its EVSE's plate light (`addEvsePlate`), so it shows that
   * EVSE's state and pulses and blinks with it; kept out of the station merge.
   */
  addEvsePortLight: (
    g: THREE.Object3D,
    light: THREE.MeshStandardMaterial,
    geometry: THREE.BufferGeometry,
    at: readonly [number, number, number],
    tiltX?: number,
  ) => THREE.Mesh;
  /** The box number plate of a unit charger (site-layout-scene-unit-plates.ts); null without one. */
  addUnitPlate: (g: THREE.Object3D, s: SceneStation, mount: EvsePlateMount) => THREE.Group | null;
  /** A wall box port's ring reader: the tap pictogram in its status ring and the tap line under it. */
  addRingReader: (g: THREE.Object3D, reader: WallBoxRingReader, dz?: number) => THREE.Group;
  /**
   * The EN 17186 label of a connector (site-layout-scene-connector-labels.ts):
   * only in a region that labels connectors and for a kind with a letter.
   */
  addConnectorLabel: (
    g: THREE.Object3D,
    kind: ConnectorKind,
    role: En17186Role,
    at: readonly [number, number, number],
    turnY?: number,
    tiltX?: number,
  ) => THREE.Group | null;
  /** The AFIR price display of a DC charger (site-layout-scene-billing-displays.ts). */
  addPriceDisplay: (
    g: THREE.Object3D,
    at: readonly [number, number, number],
    texts?: PriceDisplayTexts,
  ) => THREE.Group;
  /** Each EVSE's Eichrecht meter display and public key label, in a region that asks for them. */
  addEichrechtDisplays: (g: THREE.Object3D, mounts: readonly EichrechtMount[]) => THREE.Group[];
  /** An RFID reader pad with its tap label (site-layout-scene-rfid.ts). */
  addRfidPad: (
    g: THREE.Object3D,
    at: readonly [number, number, number],
    o?: { windowM?: number; tiltX?: number; turnY?: number },
  ) => THREE.Group;
  cableHook: (
    spec: CableHookSpec,
    at: readonly [number, number, number],
    turnY: number,
  ) => THREE.Group;
  cable: (
    points: Array<[number, number, number]>,
    material: THREE.Material,
    radius?: number,
  ) => THREE.Mesh<THREE.TubeGeometry, THREE.Material>;
  chargingCable: (
    points: Array<[number, number, number]>,
    material: THREE.Material,
    radius?: number,
    flowing?: boolean,
  ) => THREE.Group;
  /** The charge flow alone (light tube and halo) along a path that carries energy but no cable. */
  chargeFlowPath: (points: Array<[number, number, number]>, radius?: number) => THREE.Group;
  /** A soft green glow where a pantograph head meets its contact rails, `radiusM` across. */
  chargeContactGlow: (at: readonly [number, number, number], radiusM: number) => THREE.Mesh;
  connectorKits: Map<string, ConnectorKit>;
  modelKits: Map<string, ModelKit<string>>;
  modelKit: <S extends string>(key: string, make: () => ModelKit<S>) => ModelKit<S>;
  chargerKit: (key: string, make: () => ChargerKit) => ChargerKit;
  connectorMaterialSet: { handle: ConnectorMaterials; holster: ConnectorMaterials } | null;
  handleTemplates: Map<string, THREE.Group>;
  connectorHandle: (kind: ConnectorKind) => THREE.Group;
  sideHolsterCable: (
    gland: { at: Point3Tuple; axis: Point3Tuple },
    side: number,
    entry: CableEntry,
    kind: ConnectorKind,
  ) => THREE.Mesh;
  holsteredConnector: (
    parent: THREE.Object3D,
    kind: ConnectorKind,
    mount: Point3,
    facing: { x: number; z: number },
    plugged: boolean,
    noseUp?: number,
  ) => CableEntry;
  theme: SceneTheme;
  layout: SceneLayout;
  frameBox: Box;
  siteBox: Box;
  lotBox: Box;
  pan: Box;
  selected: string | null;
  lastFitDense: boolean;
  logo: { texture: THREE.CanvasTexture; width: number; height: number } | null;
  objects: Map<string, StationObject>;
  transformerObjects: Map<string, THREE.Group>;
  batteryObjects: Map<string, THREE.Group>;
  solarObjects: Map<string, THREE.Group>;
  screenScrolls: { texture: THREE.Texture; speed: number }[];
  energyLabels: Map<string, THREE.Vector3>;
  virtualSprites: Map<string, THREE.Sprite>;
  linkLabels: Map<string, THREE.Vector3>;
  flowTextures: THREE.Texture[];
  chargeFlowTextures: THREE.Texture[];
  linkMeshes: Map<string, LinkMeshes>;
  linkFlow: ReadonlyMap<string, number>;
  site: THREE.Group;
  ground: THREE.Group;
  lotPoint: (p: Point, y?: number) => THREE.Vector3;
  poseOf: (s: SceneStation) => { point: Point; turn: number };
  addScreenMessage: (
    g: THREE.Group,
    s: SceneStation,
    kind: keyof typeof SCREEN_MESSAGE,
    position: [number, number, number],
  ) => void;
  addFreeSpots: (g: THREE.Group, s: SceneStation, palette: Palette) => void;
  arrowGeometry: () => THREE.BufferGeometry;
  spotTexture: (asphalt: string, paint: string, withLane?: boolean) => THREE.CanvasTexture;
  /** A drive aisle tile: asphalt with a dashed center line (`lot.spotW` by `lot.lane`). */
  aisleTexture: (asphalt: string, paint: string) => THREE.CanvasTexture;
  /** The elements of a designed floor (`layout.designed`) on the site, built by `designer/builders.ts`. */
  buildDesigned: (palette: Palette) => void;
  buildParkingRows: (palette: Palette) => void;
  addAccessibleSpace: (palette: Palette) => void;
  addStallMarkings: (palette: Palette) => void;
  stallMarkingMesh: (
    mark: StallMarking,
    style: StallMarkingStyle,
    paint: string,
    y: number,
    textures: Map<string, THREE.CanvasTexture>,
  ) => THREE.Mesh;
  flowTexture: () => THREE.CanvasTexture;
  haloTexture: THREE.CanvasTexture | null;
  glowTexture: () => THREE.CanvasTexture;
  templates: (palette: Palette) => Templates;
  evSignTexture: (kind: 'chargingOnly' | 'towAway', arrows?: 'both') => THREE.CanvasTexture;
  /** A European parking sign face: the blue P, the German plate 1050-32 or the EU text panel. */
  parkingSignTexture: (face: 'sign' | 'de-plate' | 'eu-plate') => THREE.CanvasTexture;
  virtualSignSprite: (kind: VirtualSign, stationId: string) => THREE.Sprite;
  warningTexture: () => THREE.CanvasTexture;
  logoPanel: (
    model: ChargerLogoModel | LogoPanelSpec,
    palette: Palette,
    at?: { x: number; z: number },
  ) => THREE.Group;
  addGlow: (
    g: THREE.Group,
    s: SceneStation,
    strips: Array<{ geometry: THREE.BufferGeometry; position: [number, number, number] }>,
    halo: { size: number; position: [number, number, number] },
  ) => StationObject['glow'];
  socketRing: (radius: number) => THREE.TorusGeometry;
  cabinetGlow: (
    g: THREE.Group,
    s: SceneStation,
    c: [number, number, number],
  ) => StationObject['glow'];
  buildLargeCharger: (
    g: THREE.Group,
    s: SceneStation,
    model: Exclude<FreeChargerModel, 'standard'>,
    palette: Palette,
    m: StationMaterials,
  ) => { top: number; glow: StationObject['glow'] };
  placeLargeSpotProp: (
    g: THREE.Group,
    s: SceneStation,
    t: Templates,
    rect: FreeSpotRect,
    model: FreeChargerModel,
    palette: Palette,
  ) => THREE.Vector3 | null;
  signPosts: Point[];
  /** The sign posts of other stations that the station being built uses as its own. */
  sharedSignPosts: Point[];
  chargerShared: Pick<
    Record<
      'light' | 'shell' | 'trim' | 'accent' | 'glass' | 'metal' | 'rubber' | 'stop' | 'warn',
      THREE.Material
    >,
    'metal' | 'rubber' | 'stop' | 'warn'
  > | null;
  chargerMaterials: (
    shell: THREE.Material,
    trim: THREE.Material,
    accent: THREE.Material,
    glass: THREE.Material,
    light: THREE.Material,
  ) => Record<ChargerSlot, THREE.Material>;
  bollardMaterials: Record<'paint' | 'band' | 'concrete' | 'sleeve', THREE.Material> | null;
  pipeBollard: (x: number, z: number, heightM?: number, baseY?: number) => THREE.Group;
  bowGuardMaterials: Record<BowGuardSlot, THREE.Material> | null;
  /** A U-bow guard standing on y = 0 at (x, z), its plane turned `turnY` about y. */
  bowGuard: (x: number, z: number, turnY: number) => THREE.Group;
  modelOf: <S extends string>(
    kit: ModelKit<S>,
    model: string,
    materials: Readonly<Record<S, THREE.Material>>,
  ) => THREE.Group;
  marker: (feature: string, at: [number, number, number]) => THREE.Object3D;
  cableGround: SurfaceAt | null;
  siteRaisedRects: RaisedRect[];
  buildModel: (s: SceneStation, palette: Palette, t: Templates) => StationObject;
  buildFreeSolarCanopy: (
    free: FreePlacement & { lengthM: number; depthM: number },
    palette: Palette,
  ) => THREE.Group;
  rowCenterZ: (row: number) => number;
  solarRowCarport: (row: number) => RowCarport;
  /** The solar carport piers of the site in lot meters (`solarPierCircles`), set before the stations build. */
  solarPiers: PierCircle[];
  solarPierCircles: () => PierCircle[];
  buildSolarCanopy: (carport: RowCarport, palette: Palette) => THREE.Group;
  buildBuilding: (palette: Palette) => void;
  buildDepotYard: (palette: Palette, depot: DepotLayout) => void;
  curbPiece: (w: number, h: number, d: number, material: THREE.Material) => THREE.Mesh;
  buildStreet: (palette: Palette, along: Box) => void;
  buildLink: (
    points: readonly THREE.Vector3[],
    kind: LinkKind,
    id: string,
    flowId: string,
    still?: boolean,
  ) => THREE.Group;
  styleLink: (entry: LinkMeshes, flow: number | null) => void;
  rebuild: () => void;
  /**
   * Starts a build: keeps what did not change since the last one (`placeStations`)
   * or, when all of it did (theme, logo, lot, region), frees everything.
   */
  beginBuild: (palette: Palette) => Templates;
  /** Puts every station on the site: the unchanged ones as they stand, the others built. */
  placeStations: (palette: Palette, t: Templates) => void;
  /** Frees everything the scene built. */
  disposeBuild: () => void;
  /** The scene changed outside a rebuild: draw the next frame and its shadows (render on demand). */
  invalidate: () => void;
  /**
   * The stage size in CSS px, kept by `resize`: per-frame code reads it instead of the
   * container's layout, which a style write earlier in the frame would force again.
   */
  viewSize: { width: number; height: number };
  applySelection: () => void;
  mergeStations: () => void;
  /** Takes a station's parts out of the merged meshes before it is built again. */
  unmergeStation: (stationId: string) => void;
  /** Frees every merged mesh. */
  disposeMerge: () => void;
  fit: (toggle?: boolean) => void;
  applyZoomLimit: () => void;
  updateFog: () => void;
  resize: () => void;
  /** The camera the frame draws and picks with: the plan camera in the 2D plan view. */
  viewCamera: () => THREE.Camera;
  /** Puts the plan camera over the orbit target, framing the ground as the orbit camera does. */
  syncPlanCamera: () => void;
  /** Turns the 2D plan view on or off. */
  setPlanView: (on: boolean) => void;
  /** What a left drag does outside the plan view: orbit (default) or pan. */
  setLeftDrag: (mode: 'orbit' | 'pan') => void;
  labelPoint: (stationId: string) => ScreenPoint | null;
  avatarPoint: (stationId: string, stall?: number) => ScreenPoint | null;
  virtualSignPoint: (stationId: string) => ScreenPoint | null;
  evsePlatePoint: (stationId: string, index: number) => ScreenPoint | null;
  unitPlatePoint: (stationId: string) => ScreenPoint | null;
  parkingSignPoint: (stationId: string) => ScreenPoint | null;
  focusStation: (stationId: string, sizeM?: number | null) => void;
  /** What panels cover of the stage: Fit to View and a focus use the rest. */
  setFreeArea: (insets: StageInsets) => void;
  /**
   * Makes a point the orbit center, easing in to frame `heightM` when given
   * (`site-layout-camera-nav.ts`), far enough off to show every point of `whole`.
   */
  focusAt: (point: THREE.Vector3, heightM: number | null, whole?: readonly THREE.Vector3[]) => void;
  /** One frame of a camera move in progress; true while it runs. */
  stepCameraEase: (nowMs: number) => boolean;
  /** Ends a camera move in progress (wheel, drag or key input took over). */
  cancelCameraEase: () => void;
  /** The 3D point under a pointer position: the model there, else the ground. */
  pointUnder: (e: { clientX: number; clientY: number }) => THREE.Vector3 | null;
  transformerLabelPoint: (id: string) => ScreenPoint | null;
  energyLabelPoint: (id: string) => ScreenPoint | null;
  linkLabelPoint: (id: string) => ScreenPoint | null;
  canvas: HTMLCanvasElement;
  onDoubleClick: (e: MouseEvent) => void;
  onPointerDown: (e: PointerEvent) => void;
  onPointerLeave: (e: PointerEvent) => void;
  onPointerMove: (e: PointerEvent) => void;
  onPointerUp: (e: PointerEvent) => void;
}

/**
 * The part of the scene context one scene module receives: `R` the members it
 * only reads (read-only here), `W` the members it installs or writes. A module
 * sees no other member, so it cannot come to depend on one unnoticed
 * (`site-layout-scene-slices.test.ts` checks each list matches the module).
 */
export type SceneSlice<
  R extends Exclude<keyof SceneCtx, W>,
  W extends keyof SceneCtx = never,
> = Readonly<Pick<SceneCtx, R>> & Pick<SceneCtx, W>;
