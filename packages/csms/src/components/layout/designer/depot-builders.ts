// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The 3D builders of the depot set: the gatehouse with its entry barrier,
// the bus wash bay, the maintenance bay building, the staff parking row and
// the depot fence with its sliding gate. Each builds its model kit in the
// element's own frame and places it like the other rectangle and point kinds.

import * as THREE from 'three';
import type { BuildingSlot } from '../site-layout-model-building-parts';
import { createBarrierGateKit, type BarrierSlot } from '../site-layout-model-barrier';
import {
  createGatehouseKit,
  gatehouseBarrierAt,
  gatehouseBollards,
} from '../site-layout-model-gatehouse';
import {
  busWashBollards,
  createBusWashBuildingKit,
  createBusWashEquipmentKit,
} from '../site-layout-model-bus-wash';
import { createMaintenanceBayKit, maintenanceBollards } from '../site-layout-model-maintenance-bay';
import { pickAlongLine, pickShape, unpickable } from './pick-shapes';
import { createChainLinkFenceKit } from '../site-layout-model-chain-link';
import {
  createSlideGateKit,
  slideGateFabric,
  slideGateLeaf,
} from '../site-layout-model-slide-gate';
import { createGateChainKit, createGateOperatorKit } from '../site-layout-model-gate-operator';
import { SCENE_COLORS } from '../site-layout-colors';
import type { Palette } from '../site-layout-scene-types';
import type { BuilderScene } from './builders';
import {
  DEPOT_FENCE,
  GATE_OPERATOR,
  SLIDE_GATE,
  type RectGeometry,
  type ElementOf,
} from '@evtivity/lib/site-layout-design';

/** The paint and metal of an entry barrier (`createBarrierGateKit`). */
export function barrierMaterials(
  scn: Pick<BuilderScene, 'M'>,
  palette: Palette,
): Record<BarrierSlot, THREE.Material> {
  return {
    cabinet: scn.M(palette.shell, { roughness: 0.45, metalness: 0.2 }),
    boom: scn.M(SCENE_COLORS.coneBand, { roughness: 0.5 }),
    stripe: scn.M(SCENE_COLORS.signRegulatoryRed, { roughness: 0.5 }),
    metal: scn.M(SCENE_COLORS.chargerMetal, { roughness: 0.4, metalness: 0.45 }),
    dark: scn.M(SCENE_COLORS.dark1, { roughness: 0.7 }),
  };
}

/** A rectangle element's group: at its center, turned like a free placement. */
export function rectFrame(g: RectGeometry): THREE.Group {
  const group = new THREE.Group();
  group.position.set(g.center.x, 0, g.center.z);
  group.rotation.y = (-g.angleDeg * Math.PI) / 180;
  return group;
}

/** The paint of a depot building's slots: walls, base, roof, trim, frames, glass, doors, steel, fascia, lights. */
export function depotMaterials(
  scn: BuilderScene,
  palette: Palette,
  look: { wall: string; accent: string; door: string; walls: 'ribs' | 'stone' | 'panel' },
): Record<BuildingSlot, THREE.Material> {
  return {
    wall: scn.M(look.wall, {
      roughness: look.walls === 'stone' ? 0.85 : 0.5,
      metalness: look.walls === 'ribs' ? 0.3 : 0,
      // Insulated metal panels are plain.
      surface: look.walls === 'panel' ? undefined : look.walls,
    }),
    accent: scn.M(look.accent, { roughness: 0.9, metalness: 0, surface: 'concrete' }),
    roof: scn.M(palette.roofMembrane, { roughness: 0.95, metalness: 0, surface: 'membrane' }),
    trim: scn.M(palette.buildingTrim, { roughness: 0.6 }),
    frame: scn.M(palette.buildingTrim, { roughness: 0.5, metalness: 0.3 }),
    glass: scn.M(palette.window, {
      roughness: 0.05,
      metalness: 0.25,
      surface: 'rooms',
      emissive: scn.theme.dark ? SCENE_COLORS.windowLight : SCENE_COLORS.dark1,
      emissiveIntensity: scn.theme.dark ? 0.35 : 0,
    }),
    door: scn.M(look.door, { roughness: 0.6, metalness: 0.3 }),
    metal: scn.M(SCENE_COLORS.chargerMetal, { roughness: 0.45, metalness: 0.45 }),
    fascia: scn.M(scn.theme.primary, { roughness: 0.4 }),
    light: scn.M(SCENE_COLORS.headlight, {
      emissive: SCENE_COLORS.headlight,
      emissiveIntensity: scn.theme.dark ? 1 : 0.2,
    }),
  };
}

/** The gatehouse: the booth on its island, the barrier at the front nose, a bollard at each nose. */
export function buildGatehouse(
  scn: BuilderScene,
  e: ElementOf<'gatehouse'>,
  palette: Palette,
): THREE.Group {
  const out = rectFrame(e.geometry);
  out.add(
    scn.modelOf(
      scn.modelKit('gatehouse', createGatehouseKit),
      'gatehouse',
      depotMaterials(scn, palette, {
        wall: palette.shell,
        accent: palette.concrete,
        door: palette.buildingTrim,
        walls: 'panel',
      }),
    ),
  );
  const at = gatehouseBarrierAt();
  const barrier = scn.modelOf(
    scn.modelKit(`barrier:${e.armM.toFixed(2)}`, () => createBarrierGateKit(e.armM)),
    'barrier',
    barrierMaterials(scn, palette),
  );
  barrier.position.set(at.x, at.y, at.z);
  out.add(barrier);
  for (const b of gatehouseBollards()) {
    out.add(scn.pipeBollard(b.x, b.z, undefined, at.y));
  }
  return out;
}

/** The bus wash bay: the building with both doors open, the wash inside, bollards at the door jambs. */
export function buildBusWashBay(
  scn: BuilderScene,
  e: ElementOf<'bus_wash_bay'>,
  palette: Palette,
): THREE.Group {
  const g = e.geometry;
  const w = Math.round(g.widthM * 100) / 100;
  const l = Math.round(g.depthM * 100) / 100;
  const out = rectFrame(g);
  // The kits are built in the front facade's frame: x from 0, the bay back to z = -length.
  const inner = new THREE.Group();
  inner.position.set(-w / 2, 0, l / 2);
  out.add(inner);
  inner.add(
    scn.modelOf(
      scn.modelKit(`bus-wash:${String(w)}:${String(l)}`, () => createBusWashBuildingKit(w, l)),
      'bus-wash',
      depotMaterials(scn, palette, {
        wall: palette.building,
        accent: palette.concrete,
        door: palette.rollDoor,
        walls: 'stone',
      }),
    ),
    scn.modelOf(
      scn.modelKit(`bus-wash-equipment:${String(w)}:${String(l)}`, () =>
        createBusWashEquipmentKit(w, l),
      ),
      'bus-wash-equipment',
      {
        steel: scn.M(SCENE_COLORS.galvanizedSteel, { roughness: 0.5, metalness: 0.6 }),
        brush: scn.M(SCENE_COLORS.washBrush, { roughness: 1 }),
        drain: scn.M(SCENE_COLORS.dark1, { roughness: 0.8 }),
        nozzle: scn.M(SCENE_COLORS.chargerMetal, { roughness: 0.4, metalness: 0.45 }),
      },
    ),
  );
  for (const b of busWashBollards(w, l)) inner.add(scn.pipeBollard(b.x, b.z));
  return out;
}

/** The maintenance bay building: drive-through bays with doors at both ends, bollards at every door. */
export function buildMaintenanceBuilding(
  scn: BuilderScene,
  e: ElementOf<'maintenance_building'>,
  palette: Palette,
): THREE.Group {
  const g = e.geometry;
  const w = Math.round(g.widthM * 100) / 100;
  const l = Math.round(g.depthM * 100) / 100;
  const out = rectFrame(g);
  const inner = new THREE.Group();
  inner.position.set(-w / 2, 0, l / 2);
  out.add(inner);
  inner.add(
    scn.modelOf(
      scn.modelKit(`maintenance-bay:${String(w)}:${String(l)}`, () =>
        createMaintenanceBayKit(w, l),
      ),
      'maintenance-bay',
      depotMaterials(scn, palette, {
        wall: palette.metalCladding,
        accent: palette.concrete,
        door: palette.rollDoor,
        walls: 'ribs',
      }),
    ),
  );
  for (const b of maintenanceBollards(w, l)) inner.add(scn.pipeBollard(b.x, b.z));
  return out;
}

/** The chain link fabric: a black vinyl coated diamond mesh, one texture tile `MESH_TILE_M` square. */
const MESH_TILE_M = 6 * DEPOT_FENCE.meshM;

function chainLinkTexture(scn: BuilderScene): THREE.CanvasTexture {
  const px = 192;
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d');
  if (ctx != null) {
    ctx.strokeStyle = SCENE_COLORS.dark1;
    ctx.lineWidth = 2.5;
    const n = 6;
    const step = px / n;
    // Two families of diagonal wires make the diamonds of the woven mesh.
    for (let i = -n; i <= 2 * n; i += 1) {
      ctx.beginPath();
      ctx.moveTo(i * step, 0);
      ctx.lineTo(i * step + px, px);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(i * step, px);
      ctx.lineTo(i * step + px, 0);
      ctx.stroke();
    }
  }
  const texture = scn.track(new THREE.CanvasTexture(canvas));
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = scn.renderer.capabilities.getMaxAnisotropy();
  return texture;
}

function chainLinkMaterial(scn: BuilderScene): THREE.Material {
  return scn.M(SCENE_COLORS.dark1, {
    map: chainLinkTexture(scn),
    transparent: true,
    alphaTest: 0.25,
    side: THREE.DoubleSide,
    roughness: 0.6,
  });
}

/** A fabric panel `w` by `h` meters, its texture tiled at the mesh's real size, standing on y0. */
function fabricPanel(
  scn: BuilderScene,
  material: THREE.Material,
  w: number,
  h: number,
): THREE.Mesh {
  const geometry = scn.track(new THREE.PlaneGeometry(w, h));
  const uv = geometry.getAttribute('uv');
  for (let i = 0; i < uv.count; i += 1) {
    uv.setXY(i, (uv.getX(i) * w) / MESH_TILE_M, (uv.getY(i) * h) / MESH_TILE_M);
  }
  return new THREE.Mesh(geometry, material);
}

function fenceMaterials(scn: BuilderScene): Record<'post' | 'wire', THREE.Material> {
  return {
    post: scn.M(SCENE_COLORS.dark1, { roughness: 0.6, metalness: 0.2 }),
    wire: scn.M(SCENE_COLORS.signPost, { roughness: 0.5, metalness: 0.25 }),
  };
}

/** The depot fence: its framework along the line and a fabric panel on every run. */
export function buildChainLinkFence(scn: BuilderScene, e: ElementOf<'fence'>): THREE.Group {
  const pts = e.geometry.points;
  const key = pts.map((p) => `${p.x.toFixed(2)},${p.z.toFixed(2)}`).join(';');
  const out = new THREE.Group();
  out.add(
    scn.modelOf(
      scn.modelKit(`chain-link:${key}`, () => createChainLinkFenceKit(pts)),
      'chain-link',
      fenceMaterials(scn),
    ),
  );
  const material = chainLinkMaterial(scn);
  const h = DEPOT_FENCE.fabricM - DEPOT_FENCE.clearM;
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1];
    const b = pts[i];
    if (a == null || b == null) continue;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 0.05) continue;
    const panel = fabricPanel(scn, material, len, h);
    panel.position.set((a.x + b.x) / 2, DEPOT_FENCE.clearM + h / 2, (a.z + b.z) / 2);
    panel.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
    out.add(panel);
  }
  // A click between the wires or on the line from above finds the fence.
  unpickable(out);
  out.add(pickAlongLine(scn, e.geometry, DEPOT_FENCE.fabricM));
  return out;
}

/** The sliding gate, closed across its opening, with the fabric over its opening part and its operator. */
export function buildSlidingGate(
  scn: BuilderScene,
  e: ElementOf<'sliding_gate'>,
  palette: Palette,
): THREE.Group {
  const out = new THREE.Group();
  out.position.set(e.geometry.at.x, 0, e.geometry.at.z);
  out.rotation.y = (-e.geometry.angleDeg * Math.PI) / 180;
  const m = fenceMaterials(scn);
  out.add(
    scn.modelOf(
      scn.modelKit(`slide-gate:${e.openingM.toFixed(2)}`, () => createSlideGateKit(e.openingM)),
      'slide-gate',
      {
        post: m.post,
        frame: m.post,
        wire: m.wire,
        roller: scn.M(SCENE_COLORS.chargerMetal, { roughness: 0.45, metalness: 0.45 }),
      },
    ),
  );
  const f = slideGateFabric(e.openingM);
  const panel = fabricPanel(scn, chainLinkMaterial(scn), f.x1 - f.x0, f.y1 - f.y0);
  panel.position.set((f.x0 + f.x1) / 2, (f.y0 + f.y1) / 2, f.z);
  out.add(panel);
  // The operator on its pad beside the front roller post, its sprocket 4 in off the leaf.
  const o = GATE_OPERATOR;
  const l = slideGateLeaf(e.openingM);
  const leafFace = l.z + SLIDE_GATE.frameM / 2;
  const opMaterials = {
    pad: scn.M(palette.concrete, { roughness: 0.95, surface: 'concrete' }),
    body: scn.M(SCENE_COLORS.dark1, { roughness: 0.55, metalness: 0.2 }),
    trim: scn.M(SCENE_COLORS.signPost, { roughness: 0.5, metalness: 0.25 }),
    metal: scn.M(SCENE_COLORS.chargerMetal, { roughness: 0.4, metalness: 0.45 }),
    chain: scn.M(SCENE_COLORS.rubber, { roughness: 0.6, metalness: 0.5 }),
  };
  const operator = scn.modelOf(
    scn.modelKit('gate-operator', createGateOperatorKit),
    'gate-operator',
    opMaterials,
  );
  operator.position.set(
    e.openingM / 2 + o.pastRollerM,
    0,
    leafFace + o.gateGapM + 0.03 + o.depthM / 2,
  );
  out.add(operator);
  out.add(
    scn.modelOf(
      scn.modelKit(`gate-chain:${e.openingM.toFixed(2)}`, () =>
        createGateChainKit(l.x0 + 0.1, l.x1 - 0.1, leafFace + 0.02),
      ),
      'gate-chain',
      opMaterials,
    ),
  );
  // The whole leaf catches the pointer, its open counterbalance end included.
  const leaf = pickShape(
    scn,
    new THREE.BoxGeometry(l.x1 - l.x0, DEPOT_FENCE.fabricM, 2 * SLIDE_GATE.frameM),
  );
  leaf.position.set((l.x0 + l.x1) / 2, DEPOT_FENCE.fabricM / 2, l.z);
  out.add(leaf);
  return out;
}
