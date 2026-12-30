// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The three.js scene of the 3D site layout: a paved lot with painted parking
// spots and a curb on an endless grass ground, a concrete pad per station
// with a DC fast charger or AC pedestal model built in code, pad-mounted
// transformers on the grass (parking lot), the building with AC wall boxes on
// its facade (office or retail), one panel model per load management panel
// (a switchboard cabinet on a pad, or a panel on the facade) with the links to
// its circuits and stations, a glow on the front of every charging station,
// and the company logo on the back of every charger.
// Only SiteLayout3D imports this module, and SiteLayout loads SiteLayout3D
// with React.lazy, so three.js stays out of every other chunk.
//
// Spot (col, row) is grid slot (col, row) of the layout grid
// (@evtivity/lib/site-layout). The lot geometry, framing, zoom limit and fog
// live in site-layout-grid.ts, the links in site-layout-links.ts. Everything
// on the site is a child of one group turned by the facing.
//
// A custom site has no lot, street or building: each station stands at its
// free position (`SceneStation.free`) on grass, with its own parking spots on
// a paved apron; the active display message shows on every lit charger
// screen (`SceneStation.message`). Moving things is the site layout designer's
// (`designer/`), which gives a moved charger its place (`SceneStation.pose`).
//
// A depot is a paved yard (`buildDepotYard`): the bus bays with their lines
// and the head strip, the truck pull-through lanes with their islands, edge
// lines and arrows, the one-way roads into and out of them and the two-way
// drive lane. Each station stands in its slot's bay or lane
// (`SceneStation.free` from `depotSlotPlacement`): a
// depot pantograph pole or dispenser in a bus bay, a megawatt dispenser on a
// truck lane island.

import { DEFAULT_THEME_COLOR } from '@evtivity/lib/charger-plate-colors';
import * as THREE from 'three';
import { coarsePointer } from './site-layout-device';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { chargeFlowOffset } from './site-layout-cable';
import {
  CAMERA_FOV,
  MAX_POLAR_ANGLE,
  MIN_DISTANCE,
  bayToWorld as bayToLot,
  bayTurn,
  chargingGlowLevel,
  clampCameraHeight,
  clampTarget,
  faultLightLevel,
  fitFrame,
  panBox,
  rotateBox,
  US_LOT_DIMENSIONS,
  type Point,
} from './site-layout-grid';
import { zoomTowardPoint } from './site-layout-camera-nav';
import { nudgeOrbit } from './site-layout-keyboard-nav';
import { ENGLISH_SIGN_TEXTS } from './regions/us/site-layout-sign-faces';

import { installCables } from './site-layout-scene-cables';
import { installCamera } from './site-layout-scene-camera';
import { installConnectors } from './site-layout-scene-connectors';
import type { SceneCtx } from './site-layout-scene-context';
import { installDressing, loadLogoCanvas } from './site-layout-scene-dressing';
import { installFreeSpots } from './site-layout-scene-free-spots';
import { installGround } from './site-layout-scene-ground';
import { installInteraction } from './site-layout-scene-interaction';
import { installKit } from './site-layout-scene-kit';
import { installLargeChargers } from './site-layout-scene-large-chargers';
import { installChargerModel } from './site-layout-scene-charger-model';
import { installStyledChargers } from './site-layout-scene-styled-chargers';
import { installControllers } from './site-layout-scene-controllers';
import { installLinks } from './site-layout-scene-links';
import { installDesigned } from './site-layout-scene-designed';
import { designerSceneApi } from './designer/scene-api';
import { installMerge } from './site-layout-scene-merge';
import { installStations } from './site-layout-scene-stations';
import { createPageScroll } from './site-layout-page-scroll';
import { installRebuild } from './site-layout-scene-rebuild';
import { createDaylight } from './site-layout-daylight';
import { evsePlateLights, installEvsePlates } from './site-layout-scene-evse-plates';
import { emitSceneViewDrawn } from './site-layout-frame-signal';
import { installUnitPlates } from './site-layout-scene-unit-plates';
import { installRfidPads } from './site-layout-scene-rfid';
import { installConnectorLabels } from './site-layout-scene-connector-labels';
import { installBillingDisplays } from './site-layout-scene-billing-displays';
import { installScreenText } from './site-layout-scene-screen-text';
import { installSigns } from './site-layout-scene-signs';
import { installSolar } from './site-layout-scene-solar';
import { installStationModel } from './site-layout-scene-station-model';
import { installTemplates } from './site-layout-scene-templates';
import {
  type LinkMeshes,
  type SceneCallbacks,
  type SceneOptions,
  type SceneStation,
  type SiteScene,
  type StationObject,
} from './site-layout-scene-types';

/** Frames per second of the live animations (glow, flows, pulses) while nothing else moves. */
const ANIMATION_FPS = 30;
/** The same on a phone or tablet: a gentle pulse reads at this rate and the battery lasts. */
const TOUCH_ANIMATION_FPS = 20;
/**
 * The highest device pixel ratio the canvas draws at on a touch screen: a phone
 * at 2.6 to 3.5 would draw up to three times the pixels of 1.5 for no visible gain
 * at arm's length.
 */
const TOUCH_MAX_PIXEL_RATIO = 1.5;
/** The sun's shadow map size on a touch screen (2048 elsewhere). */
const TOUCH_SHADOW_MAP_PX = 1024;

export function createSiteScene(
  container: HTMLElement,
  options: SceneOptions,
  callbacks: SceneCallbacks,
): SiteScene {
  const scn = {} as SceneCtx;
  scn.container = container;
  scn.options = options;
  scn.callbacks = callbacks;
  // A logarithmic depth buffer keeps surfaces a few millimeters apart (paint on
  // paving, glass in a frame, a sign face on its plate) apart at any zoom; with
  // the plain buffer and a 0.5 m near plane they flicker from about 100 m away.
  const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
  scn.renderer = renderer;
  const touch = coarsePointer();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, touch ? TOUCH_MAX_PIXEL_RATIO : 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // The sun and its shadow camera stand still, so the shadow map is drawn again
  // only when the scene changed (`invalidate`), never for a camera move alone.
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.domElement.style.display = 'block';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  renderer.domElement.setAttribute('data-testid', 'site-layout-3d-canvas');
  container.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  scn.scene = scene;
  const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.5, 2000);
  scn.camera = camera;
  scn.planCamera = new THREE.OrthographicCamera();
  const controls = new OrbitControls(camera, renderer.domElement);
  scn.controls = controls;
  controls.enableDamping = !options.reducedMotion;
  controls.maxPolarAngle = MAX_POLAR_ANGLE;
  controls.minDistance = MIN_DISTANCE;
  // A touchscreen pinch (the orbit controls' own zoom) zooms toward the fingers, like a map.
  controls.zoomToCursor = true;
  // Panning moves along the ground, like a map, so the view never lifts off the site.
  controls.screenSpacePanning = false;
  controls.maxDistance = 400;
  const pageScroll = createPageScroll(controls, renderer.domElement);
  const fog = new THREE.Fog(0xffffff, 100, 400);
  scn.fog = fog;
  scene.fog = fog;

  // The sun, the sky it reflects and the tone curve (site-layout-daylight.ts).
  const daylight = createDaylight(renderer, scene, true);
  scn.daylight = daylight;
  const sun = daylight.sun;
  scn.sun = sun;
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(touch ? TOUCH_SHADOW_MAP_PX : 2048);
  sun.shadow.bias = -0.0005;
  // A softer shadow edge (PCF filter radius).
  sun.shadow.radius = 3;
  scene.add(sun.target);

  scn.theme = {
    dark: false,
    signs: ENGLISH_SIGN_TEXTS,
    virtualColors: { reserved: '#f59e0b', maintenance: '#f59e0b' },
    primary: '#2563eb',
    destructive: '#ef4444',
    plateColors: { ac: DEFAULT_THEME_COLOR, dc: DEFAULT_THEME_COLOR },
  };
  scn.layout = {
    lot: {
      siteType: 'parking_lot',
      dims: US_LOT_DIMENSIONS,
      rowLengths: [10, 10],
      cols: 10,
      rows: 2,
      spotW: 2.6,
      spotD: 5.5,
      lane: 7,
      pitch: 12.5,
      width: 26,
      depth: 18,
      facing: 0,
      mounting: 'wall',
      depot: null,
    },
    stations: [],
    transformers: [],
    batteries: [],
    solar: [],
    panels: [],
    links: { segments: [], labels: [] },
    region: 'us',
  };
  scn.frameBox = { minX: 0, maxX: 26, minZ: 0, maxZ: 18 };
  // The same box before the facing turns it (the front camera frames it).
  scn.siteBox = scn.frameBox;
  // The lot and its stations only (lot coordinates): the front camera frames
  // the chargers, not the transformers and panels on the grass beside them.
  scn.lotBox = scn.frameBox;
  scn.pan = panBox(scn.frameBox);
  scn.selected = null;
  // Fit to View on a narrow stage alternates the densest part and the whole site.
  scn.lastFitDense = false;
  scn.logo = null;
  let logoUrl: string | null = null;
  const objects = new Map<string, StationObject>();
  scn.objects = objects;
  const transformerObjects = new Map<string, THREE.Group>();
  scn.transformerObjects = transformerObjects;
  const batteryObjects = new Map<string, THREE.Group>();
  scn.batteryObjects = batteryObjects;
  const solarObjects = new Map<string, THREE.Group>();
  scn.solarObjects = solarObjects;
  // Scrolling display messages on charger screens (texture and its speed per second).
  const screenScrolls: Array<{ texture: THREE.Texture; speed: number }> = [];
  scn.screenScrolls = screenScrolls;
  // Label points of the batteries and solar canopies (lot coordinates).
  const energyLabels = new Map<string, THREE.Vector3>();
  scn.energyLabels = energyLabels;
  // The virtual status signs by station (hover shows their time window).
  const virtualSprites = new Map<string, THREE.Sprite>();
  scn.virtualSprites = virtualSprites;
  const linkLabels = new Map<string, THREE.Vector3>();
  scn.linkLabels = linkLabels;
  const flowTextures: THREE.Texture[] = [];
  scn.flowTextures = flowTextures;
  // The charge flow on the cables of charging vehicles (`CHARGE_FLOW`).
  const chargeFlowTextures: THREE.Texture[] = [];
  scn.chargeFlowTextures = chargeFlowTextures;
  // The link meshes by segment id, so the live flow restyles them without a rebuild.
  const linkMeshes = new Map<string, LinkMeshes>();
  scn.linkMeshes = linkMeshes;
  scn.linkFlow = new Map();
  const site = new THREE.Group();
  scn.site = site;
  const ground = new THREE.Group();
  scn.ground = ground;
  scene.add(ground, site);

  const lotPoint = (p: Point, y = 0) => new THREE.Vector3(p.x, y, p.z);
  scn.lotPoint = lotPoint;

  // Where a station stands and its turn about the vertical axis: its free
  // position on a custom site, where the designer moved it, else its spot (a turned row faces back).
  function poseOf(s: SceneStation): { point: Point; turn: number } {
    if (s.pose != null) return { point: { x: s.pose.x, z: s.pose.z }, turn: s.pose.turn };
    if (s.free != null) {
      return { point: { x: s.free.x, z: s.free.z }, turn: (-s.free.rotationDeg * Math.PI) / 180 };
    }
    const point = bayToLot(s.bay, scn.layout.lot);
    const turn = bayTurn(s.bay, scn.layout.lot);
    // Back along its own -z (a turned row: +z in lot meters).
    return {
      point: { x: point.x + (s.shiftX ?? 0), z: point.z - (s.backShift ?? 0) * Math.cos(turn) },
      turn,
    };
  }
  scn.poseOf = poseOf;
  installKit(scn);
  installCables(scn);
  installConnectors(scn);
  installRfidPads(scn);
  installConnectorLabels(scn);
  installBillingDisplays(scn);
  installEvsePlates(scn);
  installUnitPlates(scn);
  installScreenText(scn);
  installFreeSpots(scn);
  installGround(scn);
  installTemplates(scn);
  installSigns(scn);
  installDressing(scn);
  installLargeChargers(scn);
  installStyledChargers(scn);
  installChargerModel(scn);
  installControllers(scn);
  installStationModel(scn);
  installSolar(scn);
  installLinks(scn);
  installDesigned(scn);
  installStations(scn);
  installRebuild(scn);
  installMerge(scn);
  installCamera(scn);
  installInteraction(scn);
  scn.canvas.addEventListener('pointerdown', scn.onPointerDown);
  scn.canvas.addEventListener('pointermove', scn.onPointerMove);
  scn.canvas.addEventListener('pointerleave', scn.onPointerLeave);
  scn.canvas.addEventListener('pointerup', scn.onPointerUp);
  scn.canvas.addEventListener('dblclick', scn.onDoubleClick);
  // A drag of the view takes over from a camera move in progress.
  const endEase = (): void => {
    scn.cancelCameraEase();
  };
  scn.canvas.addEventListener('pointerdown', endEase);

  // Render on demand: a frame is drawn when the view or the scene changed, and
  // for the live animations at ANIMATION_FPS (TOUCH_ANIMATION_FPS on a phone),
  // never at the display rate while nothing moves.
  let sceneDirty = true;
  let overlayDirty = true;
  /** The scene changed (a rebuild, a live update, an edit): draw it and its shadows again. */
  function invalidate(): void {
    sceneDirty = true;
  }
  scn.invalidate = invalidate;
  const rebuildScene = scn.rebuild;
  scn.rebuild = () => {
    rebuildScene();
    invalidate();
  };
  // The camera controls hold the drag: it moves the view and no object.
  let turningView = false;
  controls.addEventListener('start', () => {
    turningView = true;
  });
  controls.addEventListener('end', () => {
    turningView = false;
  });
  // A pointer over the canvas can highlight, drag or pick: draw the next frame. A
  // hover only restyles and a turn of the view draws by itself, with the same
  // shadows; a press, a drag of an object and its release may move objects.
  const onCanvasPointer = (e: PointerEvent): void => {
    if (e.type === 'pointermove' && (e.buttons === 0 || turningView)) overlayDirty = true;
    else invalidate();
  };
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointerleave'] as const) {
    scn.canvas.addEventListener(type, onCanvasPointer);
  }

  const observer = new ResizeObserver(() => {
    scn.resize();
    invalidate();
  });
  observer.observe(container);
  scn.resize();

  const t0 = performance.now();
  let animationFrame = 0;
  let disposed = false;
  let lastAnimationFrame = -Infinity;
  const animationIntervalMs = 1000 / (touch ? TOUCH_ANIMATION_FPS : ANIMATION_FPS);
  // The view the last frame drew (camera matrices and plan view), to tell a camera move.
  const lastView = new Float32Array(33);
  const view = new Float32Array(33);
  function viewChanged(): boolean {
    const cam = scn.viewCamera();
    cam.updateMatrixWorld();
    view.set(cam.matrixWorld.elements, 0);
    view.set(cam.projectionMatrix.elements, 16);
    view[32] = scn.planView ? 1 : 0;
    let changed = false;
    for (let i = 0; i < view.length; i++) {
      if (view[i] !== lastView[i]) {
        changed = true;
        break;
      }
    }
    if (changed) lastView.set(view);
    return changed;
  }
  /** Whether a live animation is running (a charging glow, a flow, a pulse, a blink, a scroll). */
  function animating(): boolean {
    if (options.reducedMotion) return false;
    if (flowTextures.length > 0 || chargeFlowTextures.length > 0 || screenScrolls.length > 0) {
      return true;
    }
    for (const obj of objects.values()) {
      if (obj.station.pulsing || obj.station.blinking || obj.glow != null) return true;
    }
    for (const plate of evsePlateLights(scn, scn.built)) {
      const lamp = plate.station.evseLamps?.[plate.index];
      if (lamp != null && plate.station.lit && (lamp.blinking || lamp.pulsing)) return true;
    }
    return false;
  }
  // The point orbits turn around when it is not the orbit target (the designer's Set Pivot).
  let pivot: THREE.Vector3 | null = null;
  const lastOffset = new THREE.Vector3();

  /**
   * After the view turned (an orbit drag, the view cube, keys), moves the camera
   * and its target as if the turn had gone round the pivot: the pivot keeps its
   * place relative to the camera, so it stays where it is on screen.
   */
  function turnAroundPivot(): void {
    const offset = new THREE.Vector3().subVectors(camera.position, controls.target);
    if (pivot != null && lastOffset.lengthSq() > 0) {
      const a = new THREE.Spherical().setFromVector3(lastOffset);
      const b = new THREE.Spherical().setFromVector3(offset);
      if (Math.abs(a.theta - b.theta) > 1e-7 || Math.abs(a.phi - b.phi) > 1e-7) {
        // The target's place from the pivot, in the camera's orbit frame before and after.
        const frame = (sph: THREE.Spherical) => ({
          r: new THREE.Vector3().setFromSpherical(new THREE.Spherical(1, sph.phi, sph.theta)),
          t: new THREE.Vector3(Math.cos(sph.theta), 0, -Math.sin(sph.theta)),
          p: new THREE.Vector3(
            Math.cos(sph.phi) * Math.sin(sph.theta),
            -Math.sin(sph.phi),
            Math.cos(sph.phi) * Math.cos(sph.theta),
          ),
        });
        const f0 = frame(a);
        const f1 = frame(b);
        const v = new THREE.Vector3().subVectors(controls.target, pivot);
        const moved = f1.r
          .clone()
          .multiplyScalar(v.dot(f0.r))
          .addScaledVector(f1.t, v.dot(f0.t))
          .addScaledVector(f1.p, v.dot(f0.p));
        controls.target.copy(pivot).add(moved);
        camera.position.copy(controls.target).add(offset);
        camera.lookAt(controls.target);
      }
    }
    lastOffset.copy(offset);
  }
  let active = true;
  const panned = new THREE.Vector3();
  // Panning stops at the grass around the site.
  function keepTargetOnSite(): void {
    const target = controls.target;
    const c = clampTarget(target.x, target.z, scn.pan);
    if (c.x === target.x && c.z === target.z) return;
    panned.set(c.x - target.x, 0, c.z - target.z);
    target.add(panned);
    camera.position.add(panned);
  }

  // Orbit, zoom and pan keep the camera at eye height or above (MIN_CAMERA_HEIGHT),
  // so a low orbit looks across the lot and never goes under the ground.
  function keepCameraAboveGround(): void {
    camera.position.y = clampCameraHeight(camera.position.y);
  }

  function loop(now: number): void {
    if (disposed || !active) return;
    scn.stepCameraEase(now);
    controls.update();
    turnAroundPivot();
    keepTargetOnSite();
    keepCameraAboveGround();
    if (scn.planView) scn.syncPlanCamera();
    const moved = viewChanged();
    const changed = moved || sceneDirty;
    const animate = !changed && now - lastAnimationFrame >= animationIntervalMs && animating();
    if (!changed && !animate) {
      if (overlayDirty) {
        overlayDirty = false;
        callbacks.onFrame();
      }
      animationFrame = requestAnimationFrame(loop);
      return;
    }
    if (sceneDirty) renderer.shadowMap.needsUpdate = true;
    sceneDirty = false;
    lastAnimationFrame = now;
    scn.updateFog();
    if (!options.reducedMotion) {
      const time = (now - t0) / 1000;
      const level = chargingGlowLevel(time);
      for (const obj of objects.values()) {
        if (obj.station.pulsing) obj.light.emissiveIntensity = 0.55 + 0.4 * Math.sin(time * 3);
        if (obj.glow != null) {
          obj.glow.strip.emissiveIntensity = level.intensity;
          obj.glow.halo.opacity = level.halo;
        }
      }
      // A gentle flow from the transformer toward the stations.
      for (const tex of flowTextures) tex.offset.x = -time * 0.35;
      // Energy flowing along each charging cable toward its vehicle.
      const flowOffset = chargeFlowOffset(time);
      for (const tex of chargeFlowTextures) tex.offset.x = flowOffset;
      // Long display messages scroll across the charger screens.
      for (const scroll of screenScrolls) scroll.texture.offset.x = time * scroll.speed;
      // A faulted station's status light blinks in its red state color.
      const fault = faultLightLevel(time);
      for (const obj of objects.values()) {
        if (obj.station.blinking) obj.light.emissiveIntensity = fault;
      }
      // Each EVSE's own light on its plate: pulsing while it charges, blinking while faulted.
      for (const plate of evsePlateLights(scn, scn.built)) {
        const lamp = plate.station.evseLamps?.[plate.index];
        if (lamp == null || !plate.station.lit) continue;
        if (lamp.blinking) plate.light.emissiveIntensity = fault;
        else if (lamp.pulsing) plate.light.emissiveIntensity = 0.55 + 0.4 * Math.sin(time * 3);
      }
    }
    renderer.render(scene, scn.viewCamera());
    // An animation step moves nothing the overlays follow.
    if (changed || overlayDirty) {
      overlayDirty = false;
      callbacks.onFrame();
      emitSceneViewDrawn();
    }
    animationFrame = requestAnimationFrame(loop);
  }
  animationFrame = requestAnimationFrame(loop);

  let hasFitted = false;
  const sceneApi: SiteScene = {
    setLayout(next) {
      // Lot coordinates are anchored at spot (0, 0), so a move never shifts the
      // view; only the first stations to arrive, a new lot or a new site type refit it.
      const lotChanged =
        next.lot.width !== scn.layout.lot.width ||
        next.lot.depth !== scn.layout.lot.depth ||
        next.lot.facing !== scn.layout.lot.facing ||
        next.lot.siteType !== scn.layout.lot.siteType ||
        next.lot.rowLengths.join(',') !== scn.layout.lot.rowLengths.join(',');
      const first = !hasFitted && next.stations.length > 0;
      scn.layout = next;
      scn.rebuild();
      scn.applyZoomLimit();
      if (first || (hasFitted && lotChanged)) {
        hasFitted = true;
        scn.fit();
      }
    },
    setTheme(next) {
      scn.theme = next;
      scn.rebuild();
    },
    setSelected(id) {
      scn.selected = id;
      scn.applySelection();
    },
    setLogo(url) {
      if (url === logoUrl) return;
      logoUrl = url;
      if (url == null) {
        scn.logo?.texture.dispose();
        scn.logo = null;
        scn.rebuild();
        return;
      }
      void loadLogoCanvas(url).then((canvasImage) => {
        if (disposed || logoUrl !== url) return;
        scn.logo?.texture.dispose();
        if (canvasImage == null) {
          scn.logo = null;
        } else {
          const texture = new THREE.CanvasTexture(canvasImage);
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
          scn.logo = { texture, width: canvasImage.width, height: canvasImage.height };
        }
        scn.rebuild();
      });
    },
    fit(toggle) {
      hasFitted = true;
      // Fit to View frames the whole site: orbits turn around its middle again.
      pivot = null;
      scn.fit(toggle === true);
    },
    nudgeCamera(n) {
      if (disposed) return;
      scn.cancelCameraEase();
      const offset = new THREE.Vector3().subVectors(camera.position, controls.target);
      const sph = new THREE.Spherical().setFromVector3(offset);
      const next = nudgeOrbit(
        {
          target: { x: controls.target.x, y: controls.target.y, z: controls.target.z },
          azimuth: sph.theta,
          polar: sph.phi,
          distance: sph.radius,
        },
        n,
        {
          pan: scn.pan,
          maxDistance: controls.maxDistance,
          minDistance: MIN_DISTANCE,
          minPolar: controls.minPolarAngle,
          maxPolar: MAX_POLAR_ANGLE,
        },
      );
      controls.target.set(next.target.x, next.target.y, next.target.z);
      sph.set(next.distance, next.polar, next.azimuth);
      camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(sph));
      keepTargetOnSite();
      keepCameraAboveGround();
      controls.update();
    },
    zoomAt(zoom, at) {
      if (disposed || zoom === 0) return;
      scn.cancelCameraEase();
      const point = scn.pointUnder(at);
      const offset = new THREE.Vector3().subVectors(camera.position, controls.target);
      const sph = new THREE.Spherical().setFromVector3(offset);
      const state = {
        target: { x: controls.target.x, y: controls.target.y, z: controls.target.z },
        azimuth: sph.theta,
        polar: sph.phi,
        distance: sph.radius,
      };
      const limits = { pan: scn.pan, maxDistance: controls.maxDistance, minDistance: MIN_DISTANCE };
      // Above the horizon there is no point under the pointer: zoom at the center.
      const next = zoomTowardPoint(state, point ?? state.target, zoom, limits);
      controls.target.set(next.target.x, next.target.y, next.target.z);
      sph.set(next.distance, next.polar, next.azimuth);
      camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(sph));
      keepTargetOnSite();
      keepCameraAboveGround();
      controls.update();
    },
    setActive(next) {
      if (next === active || disposed) return;
      active = next;
      cancelAnimationFrame(animationFrame);
      if (next) {
        invalidate();
        animationFrame = requestAnimationFrame(loop);
      }
    },
    setLinkFlow(next) {
      scn.linkFlow = next;
      for (const entry of linkMeshes.values()) scn.styleLink(entry, next.get(entry.flowId) ?? null);
    },
    focus: scn.focusStation,
    setFreeArea: scn.setFreeArea,
    setPlanView: scn.setPlanView,
    setLeftDrag: scn.setLeftDrag,
    setPageScroll: pageScroll.set,
    orbitAngles() {
      const sph = new THREE.Spherical().setFromVector3(
        new THREE.Vector3().subVectors(camera.position, controls.target),
      );
      return { azimuthDeg: (sph.theta * 180) / Math.PI, polarDeg: (sph.phi * 180) / Math.PI };
    },
    pivotPoint() {
      const v = (pivot ?? controls.target).clone().project(scn.viewCamera());
      if (v.z > 1) return null;
      return {
        x: (v.x * 0.5 + 0.5) * scn.viewSize.width,
        y: (-v.y * 0.5 + 0.5) * scn.viewSize.height,
      };
    },
    setPivot(at) {
      if (disposed) return;
      // The view stays still: only the point the next orbits turn around changes.
      if (at != null) {
        pivot = scn.site.localToWorld(new THREE.Vector3(at.x, 0, at.z));
        return;
      }
      // The layout's center: the middle Fit to View frames.
      const aspect = (container.clientWidth || 1) / (container.clientHeight || 1);
      const { target } = fitFrame(rotateBox(scn.siteBox, scn.layout.lot.facing), aspect);
      pivot = new THREE.Vector3(target.x, target.y, target.z);
    },
    setOrbit(azimuthDeg, polarDeg) {
      if (disposed) return;
      scn.cancelCameraEase();
      const sph = new THREE.Spherical().setFromVector3(
        new THREE.Vector3().subVectors(camera.position, controls.target),
      );
      const lowest = Math.min(controls.maxPolarAngle, MAX_POLAR_ANGLE);
      sph.theta = (azimuthDeg * Math.PI) / 180;
      sph.phi = Math.min(lowest, Math.max(1e-3, (polarDeg * Math.PI) / 180));
      camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(sph));
      keepCameraAboveGround();
      controls.update();
    },
    viewDistance: () => camera.position.distanceTo(controls.target),
    stats: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }),
    avatarPoint: scn.avatarPoint,
    labelPoint: scn.labelPoint,
    energyLabelPoint: scn.energyLabelPoint,
    transformerLabelPoint: scn.transformerLabelPoint,
    linkLabelPoint: scn.linkLabelPoint,
    virtualSignPoint: scn.virtualSignPoint,
    evsePlatePoint: scn.evsePlatePoint,
    unitPlatePoint: scn.unitPlatePoint,
    designer: designerSceneApi({
      site: scn.site,
      viewCamera: scn.viewCamera,
      focusAt: scn.focusAt,
      controls,
      canvas: renderer.domElement,
      container,
      viewSize: () => scn.viewSize,
      builder: scn,
    }),
    parkingSignPoint: scn.parkingSignPoint,
    dispose() {
      disposed = true;
      cancelAnimationFrame(animationFrame);
      observer.disconnect();
      scn.canvas.removeEventListener('pointerdown', scn.onPointerDown);
      scn.canvas.removeEventListener('pointermove', scn.onPointerMove);
      scn.canvas.removeEventListener('pointerleave', scn.onPointerLeave);
      scn.canvas.removeEventListener('pointerup', scn.onPointerUp);
      scn.canvas.removeEventListener('dblclick', scn.onDoubleClick);
      scn.canvas.removeEventListener('pointerdown', endEase);
      for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointerleave'] as const) {
        scn.canvas.removeEventListener(type, onCanvasPointer);
      }
      pageScroll.dispose();
      controls.dispose();
      scn.disposeBuild();
      for (const kit of scn.carKits.values()) for (const g of kit.geometries) g.dispose();
      scn.carKits.clear();
      for (const kit of scn.connectorKits.values()) for (const g of kit.geometries) g.dispose();
      scn.connectorKits.clear();
      for (const kit of scn.modelKits.values()) for (const g of kit.geometries) g.dispose();
      scn.modelKits.clear();
      daylight.dispose();
      for (const texture of scn.surfaceTextures.values()) texture.dispose();
      scn.logo?.texture.dispose();
      scn.logo = null;
      renderer.dispose();
      renderer.forceContextLoss();
      scn.canvas.remove();
    },
  };
  // Every call that changes the scene or the view draws the next frame (render on demand).
  return withInvalidation(sceneApi, invalidate);
}

/** The scene calls that change what it draws: the setters and the camera moves. */
const CHANGING_CALL = /^(set|fit|focus|nudge|zoom|hold)/;

/** `target` with each changing call (CHANGING_CALL), its designer calls too, followed by `invalidate`. */
function withInvalidation<T extends object>(target: T, invalidate: () => void): T {
  const record = target as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if (key === 'designer' && value != null && typeof value === 'object') {
      record[key] = withInvalidation(value, invalidate);
    } else if (typeof value === 'function' && CHANGING_CALL.test(key)) {
      const call = value as (...args: unknown[]) => unknown;
      record[key] = (...args: unknown[]) => {
        const result = call(...args);
        invalidate();
        return result;
      };
    }
  }
  return target;
}
