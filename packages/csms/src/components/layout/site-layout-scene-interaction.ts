// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Picking, hovering, clicks and taps in the 3D site scene. Moving things is the
// site layout designer's (`designer/use-canvas-editing.ts`).

import * as THREE from 'three';
import type { Point } from './site-layout-grid';

import { isDoubleTap } from './site-layout-camera-nav';
import type { SceneSlice } from './site-layout-scene-context';
import { pickEvsePlate } from './site-layout-scene-evse-plates';
import { pickUnitPlate } from './site-layout-scene-unit-plates';
import { pickParkingSign } from './site-layout-parking-sign-hover';
import { pickChargerScreen } from './site-layout-scene-screen-text';
import type { PickKind } from './site-layout-scene-types';

/** The distance from `p` to the segment from `a` to `b`, on the ground. */
export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz));
}

type InteractionCtx = SceneSlice<
  | 'batteryObjects'
  | 'built'
  | 'callbacks'
  | 'energyLabels'
  | 'focusAt'
  | 'layout'
  | 'linkLabels'
  | 'objects'
  | 'options'
  | 'renderer'
  | 'site'
  | 'solarObjects'
  | 'transformerObjects'
  | 'viewCamera'
  | 'virtualSprites',
  | 'canvas'
  | 'onDoubleClick'
  | 'onPointerDown'
  | 'onPointerLeave'
  | 'onPointerMove'
  | 'onPointerUp'
  | 'pointUnder'
>;

export function installInteraction(scn: InteractionCtx): void {
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let downAt: { x: number; y: number } | null = null;
  const canvas = scn.renderer.domElement;
  scn.canvas = canvas;
  function setRay(e: { clientX: number; clientY: number }): void {
    const rect = canvas.getBoundingClientRect();
    ndc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    ray.setFromCamera(ndc, scn.viewCamera());
  }
  /** The groups a pointer can hit: stations, transformers, batteries and canopies. */
  function pickGroups(): THREE.Object3D[] {
    const groups: THREE.Object3D[] = [...scn.objects.values()].map((o) => o.group);
    groups.push(
      ...scn.transformerObjects.values(),
      ...scn.batteryObjects.values(),
      ...scn.solarObjects.values(),
    );
    return groups;
  }
  function pick(e: { clientX: number; clientY: number }): { kind: PickKind; id: string } | null {
    setRay(e);
    const groups = pickGroups();
    const hits = ray
      .intersectObjects(groups, true)
      .filter((h) => h.object.type === 'Mesh' && h.object.userData['ring'] !== true);
    // A station under a solar canopy wins over the roof above it.
    const hit = hits.find((h) => typeof h.object.userData['stationId'] === 'string') ?? hits[0];
    if (hit == null) return null;
    const stationId: unknown = hit.object.userData['stationId'];
    if (typeof stationId === 'string') return { kind: 'station', id: stationId };
    const transformerId: unknown = hit.object.userData['transformerId'];
    if (typeof transformerId === 'string') {
      return { kind: 'transformer', id: transformerId };
    }
    const batteryId: unknown = hit.object.userData['batteryId'];
    if (typeof batteryId === 'string') return { kind: 'battery', id: batteryId };
    const solarId: unknown = hit.object.userData['solarId'];
    if (typeof solarId === 'string') return { kind: 'solar', id: solarId };
    return null;
  }
  /** The station whose virtual status sign is under the pointer, or null. */
  function pickVirtualSign(e: PointerEvent): string | null {
    if (scn.virtualSprites.size === 0) return null;
    setRay(e);
    const hit = ray.intersectObjects([...scn.virtualSprites.values()], false)[0];
    const id: unknown = hit?.object.userData['virtualSign'];
    return typeof id === 'string' ? id : null;
  }

  /** How near the pointer's ground point must be to a cable run to hover it, in meters. */
  const LINK_HOVER_M = 0.45;
  /**
   * The power equipment under the pointer (its label key, `onEquipmentHover`):
   * a transformer, battery, solar canopy or switchboard model, else a cable
   * run within `LINK_HOVER_M` of the pointer's ground point.
   */
  function pickEquipment(e: PointerEvent): string | null {
    setRay(e);
    const groups: THREE.Object3D[] = [
      ...scn.transformerObjects.values(),
      ...scn.batteryObjects.values(),
      ...scn.solarObjects.values(),
    ];
    scn.site.traverse((o) => {
      if (
        o !== scn.site &&
        (o.userData['panelId'] != null || o.userData['solarRowIds'] != null) &&
        o.parent === scn.site
      ) {
        groups.push(o);
      }
    });
    const hit = ray.intersectObjects(groups, true).find((h) => h.object.type === 'Mesh');
    if (hit != null) {
      const d = hit.object.userData;
      if (typeof d['transformerId'] === 'string') return `transformer:${d['transformerId']}`;
      if (typeof d['batteryId'] === 'string') return `energy:${d['batteryId']}`;
      if (typeof d['solarId'] === 'string') return `energy:${d['solarId']}`;
      if (typeof d['panelId'] === 'string') return `panel:${d['panelId']}`;
      const rowIds: unknown = d['solarRowIds'];
      if (Array.isArray(rowIds) && rowIds.length > 0) {
        const at = scn.site.worldToLocal(hit.point.clone());
        let best: string | null = null;
        let bestD = Infinity;
        for (const id of rowIds as string[]) {
          const p = scn.energyLabels.get(id);
          const dist = p == null ? Infinity : Math.abs(p.z - at.z);
          if (dist < bestD) {
            bestD = dist;
            best = id;
          }
        }
        return best != null ? `energy:${best}` : null;
      }
    }
    if (ray.ray.intersectPlane(floor, new THREE.Vector3()) == null) return null;
    const ground = groundPoint(e);
    if (ground == null) return null;
    let best: string | null = null;
    let bestD = LINK_HOVER_M;
    for (const seg of scn.layout.links.segments) {
      for (let i = 1; i < seg.points.length; i++) {
        const a = seg.points[i - 1];
        const b = seg.points[i];
        if (a == null || b == null) continue;
        const d = distanceToSegment({ x: ground.x, z: ground.z }, a, b);
        if (d < bestD) {
          bestD = d;
          best = seg.flowId;
        }
      }
    }
    // A run whose label is a link label (a station branch without an allocated limit has none).
    return best != null && scn.linkLabels.has(best) ? best : null;
  }

  // The pointer on the ground, in lot coordinates.
  function groundPoint(e: PointerEvent): THREE.Vector3 | null {
    setRay(e);
    const p = new THREE.Vector3();
    if (ray.ray.intersectPlane(floor, p) == null) return null;
    return scn.site.worldToLocal(p);
  }
  function onPointerDown(e: PointerEvent): void {
    // A second finger makes it a pinch: no finger of it picks or taps.
    downAt = e.isPrimary ? { x: e.clientX, y: e.clientY } : null;
  }
  scn.onPointerDown = onPointerDown;
  // The station under a mouse or pen pointer, reported once per change.
  let hovered: string | null = null;
  function hoverStation(id: string | null): void {
    if (id === hovered) return;
    hovered = id;
    scn.callbacks.onHover?.(id);
  }
  // The equipment whose label shows, reported once per change.
  let hoveredEquipment: string | null = null;
  function hoverEquipment(key: string | null): void {
    if (key === hoveredEquipment) return;
    hoveredEquipment = key;
    scn.callbacks.onEquipmentHover?.(key);
  }
  function onPointerLeave(e: PointerEvent): void {
    // A finger leaves with every lift, right after the tap that showed a label.
    if (e.pointerType === 'touch') return;
    hoverStation(null);
    hoverEquipment(null);
  }
  scn.onPointerLeave = onPointerLeave;
  function onPointerMove(e: PointerEvent): void {
    if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    // A drag turns the view over the chargers without hovering them.
    if (e.buttons > 0) return;
    const hit = pick(e);
    canvas.style.cursor = hit != null ? 'pointer' : 'default';
    // A virtual status sign shows its time window instead of the station tooltip.
    const sign = pickVirtualSign(e);
    // A charger screen shows its zoom instead of the station tooltip.
    // An EVSE plate shows its EVSE label instead.
    const screen =
      sign == null && hit?.kind === 'station'
        ? (pickChargerScreen(scn, ray, hit.id) ??
          pickEvsePlate(scn, scn.built, ray, hit.id) ??
          pickUnitPlate(scn, scn.built, ray, hit.id) ??
          pickParkingSign(scn, scn.built, scn.objects.get(hit.id)?.group, ray, hit.id))
        : null;
    hoverStation(sign == null && screen == null && hit?.kind === 'station' ? hit.id : null);
    hoverEquipment(
      sign != null
        ? `virtual:${sign}`
        : screen != null
          ? screen
          : hit?.kind === 'station'
            ? null
            : pickEquipment(e),
    );
  }
  scn.onPointerMove = onPointerMove;
  function onPointerUp(e: PointerEvent): void {
    trackTap(e);
    if (downAt == null || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 5) return;
    const hit = pick(e);
    scn.callbacks.onPick(hit?.kind === 'station' ? hit.id : null);
    // A tap (touch) shows the label of the equipment under it; a tap elsewhere hides it.
    if (e.pointerType === 'touch') {
      const sign = pickVirtualSign(e);
      hoverEquipment(
        sign != null ? `virtual:${sign}` : hit?.kind === 'station' ? null : pickEquipment(e),
      );
    }
  }
  scn.onPointerUp = onPointerUp;

  /** The load management panels (switchboards, panelboards) on the site. */
  function panelGroups(): THREE.Object3D[] {
    return scn.site.children.filter((o) => typeof o.userData['panelId'] === 'string');
  }
  /**
   * The 3D point under the pointer: the model it is over (a charger, its car,
   * equipment), else the ground; null when it points above the horizon.
   */
  function pointUnder(e: { clientX: number; clientY: number }): THREE.Vector3 | null {
    setRay(e);
    const hit = ray
      .intersectObjects([...pickGroups(), ...panelGroups()], true)
      .find((h) => h.object.type === 'Mesh' && h.object.userData['ring'] !== true);
    if (hit != null) return hit.point.clone();
    return ray.ray.intersectPlane(floor, new THREE.Vector3());
  }
  scn.pointUnder = pointUnder;

  /**
   * What a double click or double tap focuses: the charger or equipment under
   * the pointer, its center and height in world meters (null: nothing there).
   */
  function focusTarget(e: { clientX: number; clientY: number }): {
    point: THREE.Vector3;
    heightM: number;
  } | null {
    const hit = pick(e);
    let root: THREE.Object3D | null = null;
    if (hit?.kind === 'station') {
      const obj = scn.objects.get(hit.id);
      if (obj == null) return null;
      // The charger at the station's own point (merged sites keep the group's place).
      const point = new THREE.Vector3(0, Math.max(0.5, obj.top / 2), 0);
      obj.group.localToWorld(point);
      return { point, heightM: Math.max(1.2, obj.top) };
    }
    if (hit?.kind === 'transformer') root = scn.transformerObjects.get(hit.id) ?? null;
    else if (hit?.kind === 'battery') root = scn.batteryObjects.get(hit.id) ?? null;
    else if (hit?.kind === 'solar') root = scn.solarObjects.get(hit.id) ?? null;
    if (root == null) {
      setRay(e);
      const panel = ray.intersectObjects(panelGroups(), true).find((h) => h.object.type === 'Mesh');
      let o: THREE.Object3D | null = panel?.object ?? null;
      while (o != null && o.parent !== scn.site) o = o.parent;
      root = o;
    }
    if (root == null) return null;
    const box = new THREE.Box3().setFromObject(root);
    if (box.isEmpty()) return null;
    const size = box.getSize(new THREE.Vector3());
    return { point: box.getCenter(new THREE.Vector3()), heightM: Math.max(1, size.y) };
  }

  // A double click (mouse, pen) or a double tap (touch) on a charger or
  // equipment eases the camera in and makes it the orbit center (map apps).
  let lastTap: { x: number; y: number; timeMs: number } | null = null;
  let lastPointerType = 'mouse';
  function focusUnder(e: { clientX: number; clientY: number }): void {
    if (scn.options.doubleClickFocus === false) return;
    const target = focusTarget(e);
    if (target != null) scn.focusAt(target.point, target.heightM);
  }
  function onDoubleClick(e: MouseEvent): void {
    // A touch double tap is handled on its taps (browsers differ on dblclick for touch).
    if (lastPointerType === 'touch') return;
    focusUnder(e);
  }
  scn.onDoubleClick = onDoubleClick;
  function trackTap(e: PointerEvent): void {
    lastPointerType = e.pointerType;
    if (e.pointerType !== 'touch') return;
    if (downAt == null || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 5) {
      lastTap = null;
      return;
    }
    const tap = { x: e.clientX, y: e.clientY, timeMs: e.timeStamp };
    if (isDoubleTap(lastTap, tap)) {
      lastTap = null;
      focusUnder(e);
      return;
    }
    lastTap = tap;
  }
}
