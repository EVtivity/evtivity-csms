// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Camera framing, zoom limits, fog and the screen points of labels in the 3D site scene.

import { unitPlateAnchor } from './site-layout-scene-unit-plates';
import { parkingSignAnchor } from './site-layout-parking-sign-hover';
import { evsePlateAnchor } from './site-layout-scene-evse-plates';
import { planMarkerLiftPx } from './designer/plan-symbols';
import * as THREE from 'three';
import {
  FRONT_CAMERA_OFFSET,
  NARROW_STAGE_PX,
  OVERVIEW_CAMERA_OFFSET,
  denseFrameBox,
  clampTarget,
  fitFrame,
  cameraNearM,
  fogRange,
  frontCamera,
  maxZoomDistance,
  pixelsPerMeter,
  planFrameDistance,
  rotateBox,
  type Box,
} from './site-layout-grid';

import {
  FOCUS_EASE_MS,
  MAX_TARGET_Y,
  cameraEaseAt,
  easeOutCubic,
  focusDistance,
  wholeDistance,
  type CameraEase,
} from './site-layout-camera-nav';
import type { OrbitState } from './site-layout-keyboard-nav';
import type { SceneSlice } from './site-layout-scene-context';
import { VIRTUAL_SIGN_WIDTH_M, type ScreenPoint } from './site-layout-scene-types';

type CameraCtx = SceneSlice<
  | 'built'
  | 'camera'
  | 'container'
  | 'controls'
  | 'energyLabels'
  | 'fog'
  | 'frameBox'
  | 'layout'
  | 'linkLabels'
  | 'lotBox'
  | 'objects'
  | 'options'
  | 'pan'
  | 'planCamera'
  | 'poseOf'
  | 'renderer'
  | 'site'
  | 'siteBox'
  | 'sun'
  | 'transformerObjects'
  | 'virtualSprites',
  | 'applyZoomLimit'
  | 'avatarPoint'
  | 'cancelCameraEase'
  | 'focusAt'
  | 'energyLabelPoint'
  | 'fit'
  | 'focusStation'
  | 'labelPoint'
  | 'lastFitDense'
  | 'linkLabelPoint'
  | 'planView'
  | 'resize'
  | 'setLeftDrag'
  | 'setFreeArea'
  | 'setPlanView'
  | 'stepCameraEase'
  | 'syncPlanCamera'
  | 'transformerLabelPoint'
  | 'updateFog'
  | 'viewCamera'
  | 'virtualSignPoint'
  | 'evsePlatePoint'
  | 'unitPlatePoint'
  | 'parkingSignPoint'
  | 'viewSize'
>;

/** The part of the stage no panel covers, as the space each edge gives up, in px. */
export interface StageInsets {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** At least this share of the stage counts as free, whatever covers it. */
const MIN_FREE_SHARE = 0.4;

/** The free area of a stage: its size, and how far its middle lies from the stage's. */
export function freeAreaOf(
  stage: { width: number; height: number },
  insets: StageInsets,
): { width: number; height: number; shiftX: number; shiftY: number } {
  const along = (size: number, before: number, after: number) => {
    const covered = before + after;
    const most = size * (1 - MIN_FREE_SHARE);
    const k = covered > most ? most / covered : 1;
    return { size: Math.max(1, size - covered * k), shift: ((before - after) * k) / 2 };
  };
  const x = along(stage.width, insets.left, insets.right);
  const y = along(stage.height, insets.top, insets.bottom);
  return { width: x.size, height: y.size, shiftX: x.shift, shiftY: y.shift };
}

export function installCamera(scn: CameraCtx): void {
  // What panels cover, and how far the view's middle is moved for it, in px.
  let insets: StageInsets = { left: 0, top: 0, right: 0, bottom: 0 };
  let shift = { x: 0, y: 0 };
  const freeArea = () =>
    freeAreaOf(
      { width: scn.container.clientWidth || 1, height: scn.container.clientHeight || 1 },
      insets,
    );
  scn.setFreeArea = (next) => {
    insets = next;
  };
  /** Draws the point the camera looks at in the middle of the free area. */
  function applyShift(next: { x: number; y: number }): void {
    if (next.x === shift.x && next.y === shift.y && scn.camera.view != null) return;
    shift = next;
    const { width, height } = scn.viewSize;
    if (next.x === 0 && next.y === 0) scn.camera.clearViewOffset();
    else scn.camera.setViewOffset(width, height, -next.x, -next.y, width, height);
  }
  // `toggle`: an explicit Fit to View; on a narrow stage it alternates the
  // densest part and the whole site. Otherwise a narrow stage frames the
  // densest part of a wide site (denseFrameBox) and a wide stage the whole.
  function fit(toggle = false): void {
    ease = null;
    const width = scn.container.clientWidth || 1;
    const height = scn.container.clientHeight || 1;
    const free = freeArea();
    const aspect = free.width / free.height;
    applyZoomLimit();
    const narrow = scn.container.clientWidth > 0 && width < NARROW_STAGE_PX;
    const wantDense = narrow && !(toggle && scn.lastFitDense);
    const points = scn.layout.stations.map((s) => scn.poseOf(s).point);
    const framed = (box: Box): Box => (wantDense ? denseFrameBox(box, points, width) : box);
    const viewBox = scn.options.view === 'front' ? scn.lotBox : scn.siteBox;
    scn.lastFitDense = wantDense && framed(viewBox) !== viewBox;
    // The front camera, and the overview of an office or retail site (the
    // building stays behind the lot), turn with the facing.
    if (scn.planView) {
      const box = rotateBox(framed(scn.siteBox), scn.layout.lot.facing);
      const x = (box.minX + box.maxX) / 2;
      const z = (box.minZ + box.maxZ) / 2;
      scn.controls.target.set(x, 0.5, z);
      scn.camera.position.set(x, 0.5 + planFrameDistance(box, aspect), z);
    } else if (scn.options.view === 'front' || scn.layout.lot.siteType === 'office_retail') {
      const front = frontCamera(
        framed(viewBox),
        scn.layout.lot.facing,
        aspect,
        scn.options.view === 'front' ? FRONT_CAMERA_OFFSET : OVERVIEW_CAMERA_OFFSET,
      );
      scn.controls.target.set(front.target.x, front.target.y, front.target.z);
      scn.camera.position.set(front.position.x, front.position.y, front.position.z);
    } else {
      const { target, distance } = fitFrame(
        rotateBox(framed(scn.siteBox), scn.layout.lot.facing),
        aspect,
      );
      scn.controls.target.set(target.x, target.y, target.z);
      scn.camera.position.set(
        target.x + distance * 0.22,
        distance * 0.62,
        target.z - 0.6 + distance * 0.86,
      );
    }
    // Framed for the free area, the whole stage shows as much more.
    offset
      .subVectors(scn.camera.position, scn.controls.target)
      .multiplyScalar(height / free.height);
    scn.camera.position.copy(scn.controls.target).add(offset);
    applyShift({ x: free.shiftX, y: free.shiftY });
    scn.controls.update();
    updateFog();
  }
  scn.fit = fit;

  // The zoom-out limit and the far plane follow the site, so a large site can
  // be seen whole and the fogged ground never ends inside the view.
  function applyZoomLimit(): void {
    scn.controls.maxDistance = maxZoomDistance(scn.frameBox);
    scn.camera.far = fogRange(scn.controls.maxDistance).far + 100;
    scn.camera.updateProjectionMatrix();
  }
  scn.applyZoomLimit = applyZoomLimit;

  function updateFog(): void {
    const distance = scn.camera.position.distanceTo(scn.controls.target);
    const range = fogRange(distance);
    scn.fog.near = range.near;
    scn.fog.far = range.far;
    // The near plane follows the view distance, so a close-up is never cut.
    const near = cameraNearM(distance);
    if (Math.abs(scn.camera.near - near) > 1e-3) {
      scn.camera.near = near;
      scn.camera.updateProjectionMatrix();
    }
  }
  scn.updateFog = updateFog;

  function resize(): void {
    const width = scn.container.clientWidth || 1;
    const height = scn.container.clientHeight || 1;
    scn.viewSize = { width, height };
    scn.renderer.setSize(width, height, false);
    scn.camera.aspect = width / height;
    // The offset is measured on the stage's size.
    if (shift.x !== 0 || shift.y !== 0) {
      scn.camera.setViewOffset(width, height, -shift.x, -shift.y, width, height);
    }
    scn.camera.updateProjectionMatrix();
  }
  scn.resize = resize;

  // The designer's 2D plan view: an orthographic camera straight above the
  // orbit target, north up. A perspective camera looking straight down maps the
  // ground plane by one scale, so the plan camera framing the same ground height
  // keeps every ground point where it was, and the orbit controls, the wheel and
  // the keys keep driving the view.
  scn.planView = false;
  const planControls = {
    minPolar: 0,
    maxPolar: 0,
    minAzimuth: -Infinity,
    maxAzimuth: Infinity,
    left: THREE.MOUSE.ROTATE as THREE.MOUSE,
    one: THREE.TOUCH.ROTATE as THREE.TOUCH,
  };
  function viewCamera(): THREE.Camera {
    return scn.planView ? scn.planCamera : scn.camera;
  }
  scn.viewCamera = viewCamera;

  function syncPlanCamera(): void {
    const target = scn.controls.target;
    const distance = scn.camera.position.distanceTo(target);
    const halfHeight = distance * Math.tan((scn.camera.fov * Math.PI) / 360);
    const halfWidth = halfHeight * scn.camera.aspect;
    const cam = scn.planCamera;
    const mPerPx = (2 * halfHeight) / scn.viewSize.height;
    const dx = shift.x * mPerPx;
    const dy = shift.y * mPerPx;
    cam.left = -halfWidth - dx;
    cam.right = halfWidth - dx;
    cam.top = halfHeight + dy;
    cam.bottom = -halfHeight + dy;
    cam.near = 0.1;
    // Deep enough for the tallest model and the ground below the target.
    cam.far = distance + 200;
    cam.position.set(target.x, target.y + distance, target.z);
    cam.up.set(0, 0, -1);
    cam.lookAt(target);
    cam.updateProjectionMatrix();
  }
  scn.syncPlanCamera = syncPlanCamera;

  // The plan view holds the orbit straight down and north up, a left drag pans,
  // and the sun casts no shadows (a flat drawing).
  function setPlanView(on: boolean): void {
    if (on === scn.planView) return;
    const c = scn.controls;
    if (on) {
      planControls.minPolar = c.minPolarAngle;
      planControls.maxPolar = c.maxPolarAngle;
      planControls.minAzimuth = c.minAzimuthAngle;
      planControls.maxAzimuth = c.maxAzimuthAngle;
      planControls.left = c.mouseButtons.LEFT ?? THREE.MOUSE.ROTATE;
      planControls.one = c.touches.ONE ?? THREE.TOUCH.ROTATE;
      c.minPolarAngle = 0;
      c.maxPolarAngle = 0;
      c.minAzimuthAngle = 0;
      c.maxAzimuthAngle = 0;
      c.mouseButtons.LEFT = THREE.MOUSE.PAN;
      c.touches.ONE = THREE.TOUCH.PAN;
    } else {
      c.minPolarAngle = planControls.minPolar;
      c.maxPolarAngle = planControls.maxPolar;
      c.minAzimuthAngle = planControls.minAzimuth;
      c.maxAzimuthAngle = planControls.maxAzimuth;
      c.mouseButtons.LEFT = planControls.left;
      c.touches.ONE = planControls.one;
    }
    scn.planView = on;
    scn.sun.castShadow = !on;
    ease = null;
    c.update();
    syncPlanCamera();
  }
  scn.setPlanView = setPlanView;

  // A left drag orbits or pans (the designer's navigation bar). The plan view
  // always pans and gives the choice back when it ends.
  function setLeftDrag(mode: 'orbit' | 'pan'): void {
    const button = mode === 'pan' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    const touch = mode === 'pan' ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
    if (scn.planView) {
      planControls.left = button;
      planControls.one = touch;
      return;
    }
    scn.controls.mouseButtons.LEFT = button;
    scn.controls.touches.ONE = touch;
  }
  scn.setLeftDrag = setLeftDrag;

  function project(v: THREE.Vector3): ScreenPoint {
    const cam = viewCamera();
    const distance = v.distanceTo(cam.position);
    v.project(cam);
    const { width, height } = scn.viewSize;
    return {
      x: (v.x * 0.5 + 0.5) * width,
      y: (-v.y * 0.5 + 0.5) * height,
      depth: v.z,
      distance,
      pxPerMeter: scn.planView
        ? height / (scn.planCamera.top - scn.planCamera.bottom)
        : pixelsPerMeter(distance, scn.camera.fov, height),
      visible: v.z < 1,
    };
  }

  function labelPoint(stationId: string): ScreenPoint | null {
    const obj = scn.objects.get(stationId);
    if (obj == null) return null;
    // The label point in the station's own frame (a wall box hangs behind its spot).
    const v = new THREE.Vector3(0, obj.top + 0.45, obj.labelZ);
    obj.group.localToWorld(v);
    const p = project(v);
    // The 2D plan view looks straight down on the station: its marker sits above its symbol.
    return scn.planView ? { ...p, y: p.y - planMarkerLiftPx(p.pxPerMeter) } : p;
  }
  scn.labelPoint = labelPoint;

  function avatarPoint(stationId: string, stall?: number): ScreenPoint | null {
    const obj = scn.objects.get(stationId);
    if (obj == null) return null;
    if (stall != null) {
      // Above one stall's vehicle of a charger serving two or more stalls.
      const anchor = obj.stallAvatarAnchors[stall];
      if (anchor == null) return null;
      const at = anchor.clone();
      obj.group.localToWorld(at);
      return project(at);
    }
    // Above the car roof while charging (the car parks nose to the charger), else above the charger.
    const v =
      obj.avatarAnchor != null
        ? obj.avatarAnchor.clone()
        : new THREE.Vector3(0, obj.top + 1.1, obj.labelZ);
    obj.group.localToWorld(v);
    return project(v);
  }
  scn.avatarPoint = avatarPoint;

  function virtualSignPoint(stationId: string): ScreenPoint | null {
    const sprite = scn.virtualSprites.get(stationId);
    if (sprite == null) return null;
    const v = new THREE.Vector3(0, (VIRTUAL_SIGN_WIDTH_M * 176) / 512 / 2 + 0.1, 0);
    sprite.localToWorld(v);
    return project(v);
  }
  scn.virtualSignPoint = virtualSignPoint;

  function evsePlatePoint(stationId: string, index: number): ScreenPoint | null {
    const v = evsePlateAnchor(scn, scn.built, stationId, index);
    return v == null ? null : project(v);
  }
  scn.evsePlatePoint = evsePlatePoint;

  function unitPlatePoint(stationId: string): ScreenPoint | null {
    const v = unitPlateAnchor(scn, scn.built, stationId);
    return v == null ? null : project(v);
  }
  scn.unitPlatePoint = unitPlatePoint;

  function parkingSignPoint(stationId: string): ScreenPoint | null {
    const v = parkingSignAnchor(scn, scn.built, stationId);
    return v == null ? null : project(v);
  }
  scn.parkingSignPoint = parkingSignPoint;

  // A camera move in progress (a double click, a station picked from the
  // list or Enter on its marker): eased over FOCUS_EASE_MS in the frame loop,
  // at once under reduced motion. Any wheel, drag or key input ends it.
  let ease: CameraEase | null = null;
  const offset = new THREE.Vector3();
  const sph = new THREE.Spherical();
  function orbitNow(): OrbitState {
    offset.subVectors(scn.camera.position, scn.controls.target);
    sph.setFromVector3(offset);
    const t = scn.controls.target;
    return {
      target: { x: t.x, y: t.y, z: t.z },
      azimuth: sph.theta,
      polar: sph.phi,
      distance: sph.radius,
    };
  }
  function applyOrbit(o: OrbitState): void {
    scn.controls.target.set(o.target.x, o.target.y, o.target.z);
    sph.set(o.distance, o.polar, o.azimuth);
    scn.camera.position.copy(scn.controls.target).add(offset.setFromSpherical(sph));
    scn.controls.update();
    updateFog();
  }
  let shiftEase: { from: { x: number; y: number }; to: { x: number; y: number } } | null = null;
  function moveTo(to: OrbitState): void {
    const free = freeArea();
    const next = { x: free.shiftX, y: free.shiftY };
    if (scn.options.reducedMotion) {
      ease = null;
      applyShift(next);
      applyOrbit(to);
      return;
    }
    shiftEase = { from: shift, to: next };
    ease = { from: orbitNow(), to, startMs: performance.now(), durationMs: FOCUS_EASE_MS };
  }
  /** One frame of the camera move; true while it runs. */
  function stepCameraEase(nowMs: number): boolean {
    if (ease == null) return false;
    const { state, done } = cameraEaseAt(ease, nowMs);
    if (shiftEase != null) {
      const { from, to } = shiftEase;
      const k = easeOutCubic((nowMs - ease.startMs) / ease.durationMs);
      applyShift({ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k });
    }
    applyOrbit(state);
    if (done) ease = null;
    return true;
  }
  scn.stepCameraEase = stepCameraEase;
  scn.cancelCameraEase = () => {
    ease = null;
  };

  /**
   * Makes `point` the orbit center, keeping the camera's angles; `heightM`
   * (the object there) also eases the camera in to frame it (`focusDistance`),
   * and `whole` (points of the object) backs it off until each of them shows.
   */
  function focusAt(
    point: THREE.Vector3,
    heightM: number | null,
    whole: readonly THREE.Vector3[] = [],
  ): void {
    const now = orbitNow();
    const c = clampTarget(point.x, point.z, scn.pan);
    const target = { x: c.x, y: Math.min(MAX_TARGET_Y, Math.max(0, point.y)), z: c.z };
    const near =
      heightM == null ? now.distance : focusDistance(heightM, now.distance, scn.camera.fov);
    const least = wholeDistance(
      whole.map((p) => ({ x: p.x - target.x, y: p.y - target.y, z: p.z - target.z })),
      now,
      freeArea(),
      scn.viewSize.height,
      scn.camera.fov,
      scn.planView,
    );
    moveTo({ ...now, target, distance: Math.max(near, least) });
  }
  scn.focusAt = focusAt;

  function focusStation(stationId: string, sizeM: number | null = null): void {
    const obj = scn.objects.get(stationId);
    if (obj == null) {
      focusController(stationId, sizeM);
      return;
    }
    const p = new THREE.Vector3(0, 0.8, 0);
    obj.group.localToWorld(p);
    focusAt(p, sizeM);
  }
  scn.focusStation = focusStation;

  /** A Local Controller stands beside the power equipment, or on a charger (`buildControllers`). */
  function focusController(id: string, sizeM: number | null): void {
    const model = scn.site.children.find((o) => o.userData['controllerId'] === id);
    if (model == null) return;
    model.updateWorldMatrix(true, true);
    focusAt(new THREE.Box3().setFromObject(model).getCenter(new THREE.Vector3()), sizeM);
  }

  function transformerLabelPoint(id: string): ScreenPoint | null {
    const g = scn.transformerObjects.get(id);
    if (g == null) return null;
    const v = g.position.clone();
    v.y = 2.3;
    return project(scn.site.localToWorld(v));
  }
  scn.transformerLabelPoint = transformerLabelPoint;

  function energyLabelPoint(id: string): ScreenPoint | null {
    const p = scn.energyLabels.get(id);
    return p == null ? null : project(scn.site.localToWorld(p.clone()));
  }
  scn.energyLabelPoint = energyLabelPoint;

  function linkLabelPoint(id: string): ScreenPoint | null {
    const p = scn.linkLabels.get(id);
    return p == null ? null : project(scn.site.localToWorld(p.clone()));
  }
  scn.linkLabelPoint = linkLabelPoint;
}
