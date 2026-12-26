// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The ground of the 3D site scene: grass, parking rows, the building, the depot yard and the street.

import { type DepotLayout } from '@evtivity/lib/site-layout';
import * as THREE from 'three';
import { SCENE_COLORS } from './site-layout-colors';
import { FACADE_LAYOUT, canopySoffitM, entranceX } from './site-layout-facade-openings';
import {
  BAY_LINE_GAP,
  BUILDING_HEIGHT_M,
  CURB_M,
  FACADE_BASE_PROUD_M,
  FACADE_Z,
  SIDEWALK_M,
  buildingBox,
  parkingRowGaps,
  rowFrontZ,
  type Box,
} from './site-layout-grid';
import { createFacadeCanopyKit } from './regions/generic/site-layout-model-facade-canopy';
import { createFacadeCorniceKit } from './regions/generic/site-layout-model-facade-cornice';
import {
  createFacadeDoorKit,
  facadeDoorSize,
} from './regions/generic/site-layout-model-facade-door';
import { createFacadeWindowKit } from './regions/generic/site-layout-model-facade-window';
import { drawEvPictogram } from './regions/de/site-layout-ev-pictogram';
import { regionProfile } from './regions';
import {
  chargingStalls,
  stallMarkingStyle,
  type StallMarking,
  type StallMarkingStyle,
} from './site-layout-stall-marking';

import { roundBoxG } from './site-layout-model-kit';
import { SITE_WORKS, walkwayParts } from './site-layout-model-site-works';
import type { SceneSlice } from './site-layout-scene-context';
import { TEXTURE_PX_PER_M, type Palette } from './site-layout-scene-types';

/** Pixels per meter of a stall marking texture: sharper than the paving, as the pictogram is read up close. */
const MARKING_PX_PER_M = 160;

/**
 * The office building's roof edge: a parapet of 0.6 m over the roof, 10 in
 * thick (derived: a plain edge parapet, no fire parapet).
 */
const PARAPET_M = 0.6;
const PARAPET_WALL_M = 0.254;

type GroundCtx = SceneSlice<
  | 'shared'
  | 'M'
  | 'arrowGeometry'
  | 'box'
  | 'layout'
  | 'modelKit'
  | 'modelOf'
  | 'pipeBollard'
  | 'renderer'
  | 'site'
  | 'theme'
  | 'track',
  | 'addAccessibleSpace'
  | 'aisleTexture'
  | 'addStallMarkings'
  | 'buildBuilding'
  | 'buildDepotYard'
  | 'buildParkingRows'
  | 'buildStreet'
  | 'curbPiece'
  | 'flowTexture'
  | 'glowTexture'
  | 'haloTexture'
  | 'spotTexture'
  | 'stallMarkingMesh'
>;

/**
 * A painted line in the current fill color, worn by tires: small gaps where the
 * paving shows through (`paving`, or nothing on a clear texture), the same on
 * every build. How much paint is gone has no source: about a tenth, by eye.
 */
export function wornRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  paving: string,
): void {
  ctx.fillRect(x, y, w, h);
  const paint = ctx.fillStyle;
  const alpha = ctx.globalAlpha;
  let seed = 7919 + Math.round(x * 31 + y * 17 + w * 7 + h);
  const rand = (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const gaps = Math.min(4000, Math.round(w * h * 0.045));
  for (let i = 0; i < gaps; i += 1) {
    const size = 1 + Math.floor(rand() * 2.4);
    const at = [x + Math.floor(rand() * (w - 1)), y + Math.floor(rand() * (h - 1))] as const;
    if (paving === 'transparent') {
      ctx.clearRect(at[0], at[1], size, size);
    } else {
      ctx.fillStyle = paving;
      ctx.globalAlpha = 0.35 + rand() * 0.55;
      ctx.fillRect(at[0], at[1], size, size);
    }
  }
  ctx.fillStyle = paint;
  ctx.globalAlpha = alpha;
}

export function installGround(scn: GroundCtx): void {
  // The painted stall line width of the site's region (US 4 in, Germany and the EU 12 cm).
  const lineWidthM = (): number => regionProfile(scn.layout.region).lineWidthM;

  // A curb: concrete with its exposed edges rounded.
  function curbPiece(w: number, h: number, d: number, material: THREE.Material): THREE.Mesh {
    const mesh = new THREE.Mesh(scn.track(roundBoxG(w, h, d, SITE_WORKS.curb.radiusM)), material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }
  scn.curbPiece = curbPiece;

  // A concrete sidewalk along x with its control joints, 0.12 m high on y = 0.
  function sidewalk(length: number, width: number, concrete: THREE.Material): THREE.Group {
    const kit = walkwayParts(length, 0.12, width).kit();
    for (const g of kit.geometries) scn.track(g);
    const seam = scn.M(SCENE_COLORS.signPost, { roughness: 1, metalness: 0 });
    return kit.build({ body: concrete, cap: concrete, seam });
  }

  // One spot of asphalt with its painted line on each side edge (half on each
  // side of the tile, so repeated tiles share one line) from the front gap to
  // the back gap, then the lane with a dashed center line.
  // `withLane` false: the spot alone (a parking lot row; its aisles and
  // islands are drawn apart, aisleTexture).
  function spotTexture(asphalt: string, paint: string, withLane = true): THREE.CanvasTexture {
    const { spotW, spotD, pitch } = scn.layout.lot;
    const lane = withLane ? scn.layout.lot.lane : 0;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(spotW * TEXTURE_PX_PER_M);
    canvas.height = Math.round((withLane ? pitch : spotD) * TEXTURE_PX_PER_M);
    const ctx = canvas.getContext('2d');
    if (ctx != null) {
      ctx.fillStyle = asphalt;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = paint;
      const half = Math.round((lineWidthM() / 2) * TEXTURE_PX_PER_M);
      const gap = Math.round(Math.min(BAY_LINE_GAP, spotD / 6) * TEXTURE_PX_PER_M);
      const lineEnd = Math.round(spotD * TEXTURE_PX_PER_M) - gap;
      wornRect(ctx, 0, gap, half, lineEnd - gap, asphalt);
      wornRect(ctx, canvas.width - half, gap, half, lineEnd - gap, asphalt);
      if (lane >= 3) {
        const y = Math.round((spotD + lane / 2) * TEXTURE_PX_PER_M);
        const dash = Math.round(Math.min(1.5, spotW / 2) * TEXTURE_PX_PER_M);
        ctx.globalAlpha = 0.7;
        wornRect(ctx, Math.round((canvas.width - dash) / 2), y - half, dash, half * 2, asphalt);
        ctx.globalAlpha = 1;
      }
    }
    const texture = scn.track(new THREE.CanvasTexture(canvas));
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = scn.renderer.capabilities.getMaxAnisotropy();
    return texture;
  }
  scn.spotTexture = spotTexture;

  // A drive aisle of a parking lot: asphalt with a dashed center line, one tile per spot width.
  function aisleTexture(asphalt: string, paint: string): THREE.CanvasTexture {
    const { spotW, lane } = scn.layout.lot;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(spotW * TEXTURE_PX_PER_M);
    canvas.height = Math.round(lane * TEXTURE_PX_PER_M);
    const ctx = canvas.getContext('2d');
    if (ctx != null) {
      ctx.fillStyle = asphalt;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = paint;
      const half = Math.round((lineWidthM() / 2) * TEXTURE_PX_PER_M);
      const dash = Math.round(Math.min(1.5, spotW / 2) * TEXTURE_PX_PER_M);
      ctx.globalAlpha = 0.7;
      wornRect(
        ctx,
        Math.round((canvas.width - dash) / 2),
        Math.round(canvas.height / 2) - half,
        dash,
        half * 2,
        asphalt,
      );
      ctx.globalAlpha = 1;
    }
    const texture = scn.track(new THREE.CanvasTexture(canvas));
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = scn.renderer.capabilities.getMaxAnisotropy();
    return texture;
  }
  scn.aisleTexture = aisleTexture;

  // A parking lot: each row of spots with its painted lines, the drive aisles
  // between rows facing each other with a dashed center line, and a raised
  // curbed concrete island between rows back to back, where both rows'
  // chargers stand (parkingRowGaps).
  function buildParkingRows(palette: Palette): void {
    const lot = scn.layout.lot;
    const plane = (w: number, d: number, material: THREE.Material, x: number, z: number) => {
      const geometry = scn.track(new THREE.PlaneGeometry(w, d));
      geometry.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, 0.012, z);
      mesh.receiveShadow = true;
      scn.site.add(mesh);
    };
    const rows = spotTexture(palette.asphalt, palette.paint, false);
    rows.repeat.set(lot.cols, 1);
    const rowMaterial = scn.M('#ffffff', {
      map: rows,
      roughness: 0.95,
      metalness: 0,
      surface: 'asphalt',
    });
    for (let r = 0; r < lot.rows; r++) {
      plane(lot.width, lot.spotD, rowMaterial, lot.width / 2, rowFrontZ(r, lot) + lot.spotD / 2);
    }
    const aisles = aisleTexture(palette.asphalt, palette.paint);
    aisles.repeat.set(lot.cols, 1);
    const aisleMaterial = scn.M('#ffffff', {
      map: aisles,
      roughness: 0.95,
      metalness: 0,
      surface: 'asphalt',
    });
    const curb = scn.M(palette.curb, { roughness: 0.9, surface: 'concrete' });
    const top = scn.M(palette.concrete, { roughness: 0.95, surface: 'concrete' });
    const ISLAND_H = 0.15;
    for (const gap of parkingRowGaps(lot)) {
      const depth = gap.maxZ - gap.minZ;
      const z = (gap.minZ + gap.maxZ) / 2;
      if (gap.kind === 'aisle') {
        plane(lot.width, depth, aisleMaterial, lot.width / 2, z);
        continue;
      }
      // The island: 6 in curbs on its four sides around a concrete top.
      const body = scn.box(lot.width, ISLAND_H, depth, top);
      body.position.set(lot.width / 2, ISLAND_H / 2, z);
      body.receiveShadow = true;
      scn.site.add(body);
      for (const [w, d, x, cz] of [
        [lot.width, CURB_M / 2, lot.width / 2, gap.minZ + CURB_M / 4],
        [lot.width, CURB_M / 2, lot.width / 2, gap.maxZ - CURB_M / 4],
        [CURB_M / 2, depth, CURB_M / 4, z],
        [CURB_M / 2, depth, lot.width - CURB_M / 4, z],
      ] as const) {
        const edge = curbPiece(w, ISLAND_H + 0.01, d, curb);
        edge.position.set(x, (ISLAND_H + 0.01) / 2, cz);
        scn.site.add(edge);
      }
    }
  }
  scn.buildParkingRows = buildParkingRows;

  // The accessible charging space at the site region's widths (`LotDimensions`;
  // US: `ACCESSIBLE_SPACE`, US Access Board EV charging guidance; Germany and
  // the EU: 3.65 m plus a 1.50 m movement area, DIN SPEC 91504:2024-11 through
  // the 2025 Commission accessibility guideline, Table 5; the movement area
  // marked so it is clearly not a parking area, BMDV CIAG 1.0 (03.2023)
  // 5.2.2.2.2): paint over its two spots, the widened vehicle space and beside
  // it the access aisle (movement area), its side lines and diagonal hatching
  // "to discourage parking", and the spot lines of both spots. No International Symbol of
  // Accessibility: the Access Board recommends against it at EV spaces unless
  // a state or local code requires one. Hatch spacing and line width follow
  // the spot lines (no source gives one).
  function addAccessibleSpace(palette: Palette): void {
    const space = scn.layout.accessible;
    if (space == null) return;
    const { minX, maxX } = space.area;
    const { minZ, maxZ } = space.vehicle;
    const w = maxX - minX;
    const d = maxZ - minZ;
    const px = (m: number): number => Math.round(m * TEXTURE_PX_PER_M);
    const canvas = document.createElement('canvas');
    canvas.width = px(w);
    canvas.height = px(d);
    const ctx = canvas.getContext('2d');
    if (ctx != null) {
      ctx.fillStyle = palette.asphalt;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = palette.paint;
      ctx.strokeStyle = palette.paint;
      const line = px(lineWidthM());
      const gap = px(Math.min(BAY_LINE_GAP, d / 6));
      const lineAt = (m: number): void => {
        const x = Math.min(canvas.width - line, Math.max(0, px(m - minX) - line / 2));
        ctx.fillRect(x, gap, line, canvas.height - 2 * gap);
      };
      const edges = [minX, maxX, space.vehicle.minX, space.vehicle.maxX];
      for (const edge of new Set([...edges, space.aisle.minX, space.aisle.maxX])) lineAt(edge);
      // Diagonal hatching across the aisle.
      ctx.save();
      ctx.beginPath();
      ctx.rect(
        px(space.aisle.minX - minX),
        gap,
        px(space.aisle.maxX - space.aisle.minX),
        canvas.height - 2 * gap,
      );
      ctx.clip();
      ctx.lineWidth = line;
      const step = px(0.6);
      for (let y = -canvas.width; y < canvas.height + canvas.width; y += step) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(canvas.width, y + canvas.width);
        ctx.stroke();
      }
      ctx.restore();
    }
    const texture = scn.track(new THREE.CanvasTexture(canvas));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = scn.renderer.capabilities.getMaxAnisotropy();
    const geometry = scn.track(new THREE.PlaneGeometry(w, d));
    geometry.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(
      geometry,
      scn.M('#ffffff', { map: texture, roughness: 0.95, metalness: 0, surface: 'asphalt' }),
    );
    mesh.position.set((minX + maxX) / 2, 0.014, (minZ + maxZ) / 2);
    mesh.receiveShadow = true;
    scn.site.add(mesh);
  }
  scn.addAccessibleSpace = addAccessibleSpace;

  // Ground marking of a charging stall (`stallMarkingStyle`): a fill between
  // its side lines with the EV pictogram centered, or the pictogram alone.
  // It lies flat over the paving and the accessible space's paint, pulled
  // toward the camera by a polygon offset so it never fights them for depth
  // at a grazing angle. `textures` shares one texture per stall size.
  function stallMarkingMesh(
    mark: StallMarking,
    style: StallMarkingStyle,
    paint: string,
    y: number,
    textures: Map<string, THREE.CanvasTexture>,
  ): THREE.Mesh {
    const px = (m: number): number => Math.round(m * MARKING_PX_PER_M);
    const filled = style.fill != null;
    const w = filled ? mark.maxX - mark.minX - lineWidthM() : style.pictogram.widthM;
    const d = filled ? mark.maxZ - mark.minZ : style.pictogram.heightM;
    const key = `${w.toFixed(3)}x${d.toFixed(3)}`;
    let texture = textures.get(key);
    if (texture == null) {
      const canvas = document.createElement('canvas');
      canvas.width = px(w);
      canvas.height = px(d);
      const ctx = canvas.getContext('2d');
      if (ctx != null) {
        if (style.fill != null) {
          ctx.fillStyle = style.fill;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        const pw = px(style.pictogram.widthM);
        const ph = px(style.pictogram.heightM);
        const box = {
          x: Math.round((canvas.width - pw) / 2),
          y: Math.round((canvas.height - ph) / 2),
          width: pw,
          height: ph,
        };
        drawEvPictogram(ctx, box, paint, style.fill);
      }
      texture = scn.track(new THREE.CanvasTexture(canvas));
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = scn.renderer.capabilities.getMaxAnisotropy();
      textures.set(key, texture);
    }
    const geometry = scn.track(new THREE.PlaneGeometry(w, d));
    geometry.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(
      geometry,
      scn.M('#ffffff', {
        map: texture,
        roughness: 0.95,
        metalness: 0,
        surface: 'asphalt',
        transparent: !filled,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
    );
    mesh.position.set((mark.minX + mark.maxX) / 2, y, (mark.minZ + mark.maxZ) / 2);
    mesh.rotation.y = mark.turn;
    mesh.receiveShadow = true;
    return mesh;
  }
  scn.stallMarkingMesh = stallMarkingMesh;

  // The marking of every charging stall of a parking lot, an office or retail
  // row or a street, by the site's region (none in the US and the EU).
  function addStallMarkings(palette: Palette): void {
    const lot = scn.layout.lot;
    const style = stallMarkingStyle(scn.layout.region, lot.siteType);
    if (style == null) return;
    const textures = new Map<string, THREE.CanvasTexture>();
    for (const mark of chargingStalls(lot, scn.layout.stations)) {
      scn.site.add(stallMarkingMesh(mark, style, palette.paint, 0.016, textures));
    }
  }
  scn.addStallMarkings = addStallMarkings;

  // A soft pulse that runs along a link (its u coordinate), offset every frame.
  function flowTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 4;
    const ctx = canvas.getContext('2d');
    if (ctx != null) {
      const g = ctx.createLinearGradient(0, 0, 128, 0);
      g.addColorStop(0, 'rgba(255,255,255,0.35)');
      g.addColorStop(0.45, 'rgba(255,255,255,0.35)');
      g.addColorStop(0.7, 'rgba(255,255,255,1)');
      g.addColorStop(1, 'rgba(255,255,255,0.35)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 128, 4);
    }
    const texture = scn.track(new THREE.CanvasTexture(canvas));
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    return texture;
  }
  scn.flowTexture = flowTexture;

  // A soft round glow, white in the middle and clear at the edge, tinted by its material.
  scn.haloTexture = null;
  function glowTexture(): THREE.CanvasTexture {
    if (scn.haloTexture != null) return scn.haloTexture;
    return scn.shared(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      const ctx = canvas.getContext('2d');
      if (ctx != null) {
        const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
        g.addColorStop(0, 'rgba(255,255,255,1)');
        g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 128, 128);
      }
      scn.haloTexture = scn.track(new THREE.CanvasTexture(canvas));
      return scn.haloTexture;
    });
  }
  scn.glowTexture = glowTexture;

  // The building of an office or retail site along the front of the lot: a
  // solid ground floor with a high window strip above the wall boxes, a
  // window band with mullions on the upper floor, a cornice, the entrance with
  // glass doors and a canopy on the part right of the lot, and the sidewalk
  // with its curb in front of it.
  function buildBuilding(palette: Palette): void {
    const b = buildingBox(scn.layout.lot);
    const width = b.maxX - b.minX;
    const depth = b.maxZ - b.minZ;
    const cx = (b.minX + b.maxX) / 2;
    const H = BUILDING_HEIGHT_M;
    const wallMaterial = scn.M(palette.building, {
      roughness: 0.85,
      metalness: 0,
      surface: 'stucco',
    });
    const baseMaterial = scn.M(palette.buildingBase, {
      roughness: 0.8,
      metalness: 0,
      surface: 'stone',
    });
    const trim = scn.M(palette.buildingTrim, { roughness: 0.6, metalness: 0.2 });
    const glassMaterial = scn.M(palette.window, {
      roughness: 0.05,
      metalness: 0.25,
      surface: 'rooms',
      emissive: scn.theme.dark ? SCENE_COLORS.windowLight : '#000000',
      emissiveIntensity: scn.theme.dark ? 0.35 : 0,
    });
    const concrete = scn.M(palette.sidewalk, { roughness: 0.95, surface: 'concrete' });
    // The body up to the roof, and the parapet round the roof up to the building height.
    const roofY = H - PARAPET_M;
    const mass = scn.box(width, roofY, depth, wallMaterial);
    mass.position.set(cx, roofY / 2, b.minZ + depth / 2);
    scn.site.add(mass);
    const membrane = scn.box(
      width - 2 * PARAPET_WALL_M,
      0.02,
      depth - 2 * PARAPET_WALL_M,
      scn.M(palette.roofMembrane, { roughness: 0.95, metalness: 0, surface: 'membrane' }),
    );
    membrane.position.set(cx, roofY + 0.01, b.minZ + depth / 2);
    scn.site.add(membrane);
    const w2 = PARAPET_WALL_M / 2;
    for (const [w, d, x, z] of [
      [width, PARAPET_WALL_M, cx, b.minZ + w2],
      [width, PARAPET_WALL_M, cx, b.maxZ - w2],
      [PARAPET_WALL_M, depth - 2 * PARAPET_WALL_M, b.minX + w2, b.minZ + depth / 2],
      [PARAPET_WALL_M, depth - 2 * PARAPET_WALL_M, b.maxX - w2, b.minZ + depth / 2],
    ] as const) {
      const parapet = scn.box(w, PARAPET_M, d, wallMaterial);
      parapet.position.set(x, roofY + PARAPET_M / 2, z);
      const coping = scn.box(w + 0.06, 0.04, d + 0.06, trim);
      coping.position.set(x, H + 0.02, z);
      scn.site.add(parapet, coping);
    }
    const base = scn.box(width, 3.2, FACADE_BASE_PROUD_M, baseMaterial);
    base.position.set(cx, 1.6, FACADE_Z + FACADE_BASE_PROUD_M / 2);
    scn.site.add(base);
    // The facade parts (site-layout-model-facade-*.ts), each standing on the wall face.
    const facade = {
      frame: trim,
      glass: glassMaterial,
      sill: scn.M(palette.concrete, { roughness: 0.9, surface: 'concrete' }),
      // The fascia band in the brand color.
      fascia: scn.M(scn.theme.primary, { roughness: 0.4 }),
      metal: scn.M(SCENE_COLORS.chargerMetal, { roughness: 0.4, metalness: 0.45 }),
      light: scn.M(SCENE_COLORS.headlight, {
        emissive: SCENE_COLORS.headlight,
        emissiveIntensity: scn.theme.dark ? 1 : 0.2,
      }),
    };
    // `face`: the wall face it stands on (the ground floor's stone base stands 0.06 m proud).
    const onFacade = (
      part: THREE.Group,
      x: number,
      y: number,
      face = FACADE_Z + FACADE_BASE_PROUD_M,
    ): void => {
      part.position.set(x, y, face);
      part.traverse((o) => {
        o.raycast = () => undefined;
      });
      scn.site.add(part);
    };
    const fl = FACADE_LAYOUT;
    const bandW = Math.max(1, width - 2 * fl.insetM);
    // The high window strip of the ground floor, above the wall boxes and their signs.
    onFacade(
      scn.modelOf(
        scn.modelKit(`facade-window:${bandW.toFixed(2)}:${String(fl.strip.heightM)}`, () =>
          createFacadeWindowKit({ widthM: bandW, heightM: fl.strip.heightM }),
        ),
        'facade-window',
        facade,
      ),
      b.minX + fl.insetM,
      fl.strip.bottomM,
    );
    const slab = scn.box(width, 0.26, 0.3, trim);
    slab.position.set(cx, 3.4, FACADE_Z + 0.15);
    scn.site.add(slab);
    // The upper floor window band with its mullions and a transom rail.
    onFacade(
      scn.modelOf(
        scn.modelKit(`facade-window:${bandW.toFixed(2)}:${String(fl.band.heightM)}`, () =>
          createFacadeWindowKit({
            widthM: bandW,
            heightM: fl.band.heightM,
            railM: fl.band.railM,
          }),
        ),
        'facade-window',
        facade,
      ),
      b.minX + fl.insetM,
      fl.band.bottomM,
      FACADE_Z,
    );
    // The same window band on the other three sides.
    const sideBand = Math.max(1, depth - 2 * fl.insetM);
    for (const [bandM, x, z, turn] of [
      [bandW, b.maxX - fl.insetM, b.minZ, Math.PI],
      [sideBand, b.maxX, b.maxZ - fl.insetM, Math.PI / 2],
      [sideBand, b.minX, b.minZ + fl.insetM, -Math.PI / 2],
    ] as const) {
      const band = scn.modelOf(
        scn.modelKit(`facade-window:${bandM.toFixed(2)}:${String(fl.band.heightM)}`, () =>
          createFacadeWindowKit({
            widthM: bandM,
            heightM: fl.band.heightM,
            railM: fl.band.railM,
          }),
        ),
        'facade-window',
        facade,
      );
      band.rotation.y = turn;
      onFacade(band, x, fl.band.bottomM, z);
    }
    // The cornice along the top.
    onFacade(
      scn.modelOf(
        scn.modelKit(`facade-cornice:${(width + 0.4).toFixed(2)}`, () =>
          createFacadeCorniceKit(width + 0.4),
        ),
        'facade-cornice',
        facade,
      ),
      b.minX - 0.2,
      H - 0.34,
      FACADE_Z,
    );
    // The entrance, on the building part right of the lot: a pair of glass doors under a canopy.
    const ex = entranceX(scn.layout.lot);
    const door = facadeDoorSize(2);
    onFacade(
      scn.modelOf(
        scn.modelKit('facade-door:2', () => createFacadeDoorKit(2)),
        'facade-door',
        facade,
      ),
      ex - door.widthM / 2,
      0,
    );
    // The soffit 0.25 m over the door head, above the 7 ft (2.134 m) awning clearance.
    onFacade(
      scn.modelOf(
        scn.modelKit('facade-canopy', () =>
          createFacadeCanopyKit({ widthM: fl.canopy.widthM, depthM: fl.canopy.depthM }),
        ),
        'facade-canopy',
        facade,
      ),
      ex - fl.canopy.widthM / 2,
      canopySoffitM(),
    );
    // The sidewalk from the facade to the front curb of the lot.
    const walk = sidewalk(width, -CURB_M - FACADE_Z, concrete);
    walk.position.set(cx, 0, (FACADE_Z - CURB_M) / 2);
    scn.site.add(walk);
  }
  scn.buildBuilding = buildBuilding;

  // A depot yard (`depotLayout`): the paved yard, the concrete
  // strip behind the bus bay heads, the bay lines, the truck lanes with their
  // edge lines and entry and exit arrows (trucks drive through in +x), the
  // raised dispenser islands with bollards, the one-way arrows of the truck
  // entry road (away from the drive lane) and exit road (back to it), the
  // dashed center line of the two-way drive lane and the curbed median
  // between the areas.
  function buildDepotYard(palette: Palette, depot: DepotLayout): void {
    const shape = new THREE.Shape();
    depot.outline.forEach((p, i) => {
      // The shape lies in x, y; turned flat, y becomes -z.
      if (i === 0) shape.moveTo(p.x, -p.z);
      else shape.lineTo(p.x, -p.z);
    });
    const yardGeometry = scn.track(new THREE.ShapeGeometry(shape));
    yardGeometry.rotateX(-Math.PI / 2);
    const yard = new THREE.Mesh(
      yardGeometry,
      scn.M(palette.asphalt, { roughness: 0.95, metalness: 0, surface: 'asphalt' }),
    );
    yard.position.y = 0.012;
    yard.receiveShadow = true;
    scn.site.add(yard);
    const paint = scn.M(palette.paint, { roughness: 0.7, metalness: 0, surface: 'asphalt' });
    const concrete = scn.M(palette.concrete, { roughness: 0.95, surface: 'concrete' });
    const curb = scn.M(palette.curb, { roughness: 0.9, surface: 'concrete' });
    const line = (w: number, d: number, x: number, z: number): void => {
      const m = new THREE.Mesh(scn.track(new THREE.BoxGeometry(w, 0.006, d)), paint);
      m.position.set(x, 0.026, z);
      m.receiveShadow = true;
      scn.site.add(m);
    };
    const arrow = scn.arrowGeometry();
    // An arrow on the ground pointing along `turn` (0: +x; three.js turn about y).
    const mark = (x: number, z: number, turn: number): void => {
      const g = new THREE.Group();
      const m = new THREE.Mesh(arrow, paint);
      m.rotation.x = -Math.PI / 2;
      g.add(m);
      g.position.set(x, 0.027, z);
      g.rotation.y = turn;
      scn.site.add(g);
    };
    if (depot.busHead != null) {
      const h = depot.busHead;
      const strip = scn.box(h.maxX - h.minX, 0.04, h.maxZ - h.minZ, concrete);
      strip.position.set((h.minX + h.maxX) / 2, 0.02, (h.minZ + h.maxZ) / 2);
      strip.receiveShadow = true;
      scn.site.add(strip);
      const edge = curbPiece(h.maxX - h.minX, 0.14, 0.2, curb);
      edge.position.set((h.minX + h.maxX) / 2, 0.07, h.maxZ - 0.1);
      scn.site.add(edge);
    }
    // A line on each side of each bus bay.
    const bayXs = new Set<number>();
    for (const b of depot.bays) {
      bayXs.add(b.minX);
      bayXs.add(b.maxX);
    }
    for (const x of bayXs) line(0.12, 13.2, x, 0.3 + 6.6);
    depot.lanes.forEach((lane, i) => {
      const cz = (lane.minZ + lane.maxZ) / 2;
      const length = lane.maxX - lane.minX;
      // The edge line on the drive lane side of the first lane; the others meet an island.
      if (i === 0) line(length - 0.6, 0.12, (lane.minX + lane.maxX) / 2, lane.maxZ - 0.15);
      mark(lane.minX + 3.5, cz, 0);
      mark(lane.maxX - 2.2, cz, 0);
    });
    for (const island of depot.islands) {
      const cz = (island.minZ + island.maxZ) / 2;
      const length = island.maxX - island.minX - 2;
      const slab = scn.box(length, 0.15, island.maxZ - island.minZ - 0.3, concrete);
      slab.position.set((island.minX + island.maxX) / 2, 0.075, cz);
      scn.site.add(slab);
      for (const bx of [island.minX + 1.3, island.maxX - 1.3]) {
        scn.site.add(scn.pipeBollard(bx, cz, undefined, 0.15));
      }
    }
    if (depot.entryRoad != null) {
      const r = depot.entryRoad;
      const cx = (r.minX + r.maxX) / 2;
      for (let z = r.maxZ - 4; z > r.minZ + 2; z -= 12) mark(cx, z, Math.PI / 2);
    }
    if (depot.exitRoad != null) {
      const r = depot.exitRoad;
      const cx = (r.minX + r.maxX) / 2;
      for (let z = r.minZ + 4; z < r.maxZ - 2; z += 12) mark(cx, z, -Math.PI / 2);
    }
    // The drive lane: a dashed center line (3 m dashes every 6 m), two-way,
    // on each stretch (the truck stretch is wider).
    for (const lane of depot.driveLanes) {
      const centerZ = (lane.minZ + lane.maxZ) / 2;
      for (let x = lane.minX + 3; x + 3 <= lane.maxX; x += 6) line(3, 0.12, x + 1.5, centerZ);
    }
    if (depot.median != null) {
      const m = depot.median;
      const kerb = scn.box(m.maxX - m.minX, 0.15, m.maxZ - m.minZ, curb);
      kerb.position.set((m.minX + m.maxX) / 2, 0.075, (m.minZ + m.maxZ) / 2);
      const planting = scn.box(
        m.maxX - m.minX - 0.3,
        0.02,
        m.maxZ - m.minZ - 0.3,
        scn.M(palette.grass, { roughness: 1, metalness: 0, surface: 'grass' }),
      );
      planting.position.set((m.minX + m.maxX) / 2, 0.16, (m.minZ + m.maxZ) / 2);
      scn.site.add(kerb, planting);
    }
  }
  scn.buildDepotYard = buildDepotYard;

  // A street (curbside): a parallel parking lane along each curb around two
  // travel lanes, edge lines, a dashed center line and the spot marks, curbs
  // and sidewalks on both sides. It runs far past the chargers both ways, so
  // its ends fade into the haze.
  function buildStreet(palette: Palette, along: Box): void {
    const lot = scn.layout.lot;
    const tile = lot.spotW;
    const minX = Math.floor(along.minX / tile) * tile;
    const maxX = Math.ceil(along.maxX / tile) * tile;
    const length = maxX - minX;
    const cx = (minX + maxX) / 2;
    const marks = streetTexture(palette.asphalt, palette.paint);
    marks.repeat.set(length / tile, 1);
    const roadGeometry = scn.track(new THREE.PlaneGeometry(length, lot.depth));
    roadGeometry.rotateX(-Math.PI / 2);
    const road = new THREE.Mesh(
      roadGeometry,
      scn.M('#ffffff', { map: marks, roughness: 0.95, metalness: 0, surface: 'asphalt' }),
    );
    road.position.set(cx, 0.012, lot.depth / 2);
    road.receiveShadow = true;
    road.frustumCulled = false;
    scn.site.add(road);
    const curb = scn.M(palette.curb, { roughness: 0.9, surface: 'concrete' });
    const concrete = scn.M(palette.sidewalk, { roughness: 0.95, surface: 'concrete' });
    for (const [curbZ, walkZ] of [
      [-CURB_M / 2, -CURB_M - SIDEWALK_M / 2],
      [lot.depth + CURB_M / 2, lot.depth + CURB_M + SIDEWALK_M / 2],
    ] as const) {
      const strip = curbPiece(length, 0.14, CURB_M, curb);
      strip.position.set(cx, 0.07, curbZ);
      const walk = sidewalk(length, SIDEWALK_M, concrete);
      walk.position.set(cx, 0, walkZ);
      scn.site.add(strip, walk);
    }
  }
  scn.buildStreet = buildStreet;

  // One parallel spot length of the street, curb to curb: the parking lane
  // edge lines, a tick at the spot boundary in each parking lane, and the
  // dashed center line (a 3 m dash every 6 m).
  function streetTexture(asphalt: string, paint: string): THREE.CanvasTexture {
    const { spotW, spotD, depth } = scn.layout.lot;
    const px = TEXTURE_PX_PER_M;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(spotW * px);
    canvas.height = Math.round(depth * px);
    const ctx = canvas.getContext('2d');
    if (ctx != null) {
      ctx.fillStyle = asphalt;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = paint;
      const line = Math.round(0.12 * px);
      for (const z of [spotD, depth - spotD]) {
        ctx.fillRect(0, Math.round(z * px - line / 2), canvas.width, line);
      }
      const tick = Math.round(lineWidthM() * px);
      ctx.fillRect(0, 0, tick, Math.round(spotD * px));
      ctx.fillRect(0, Math.round((depth - spotD) * px), tick, Math.round(spotD * px));
      ctx.globalAlpha = 0.85;
      const center = Math.round((depth / 2) * px);
      ctx.fillRect(
        Math.round(spotW * 0.25 * px),
        center - line / 2,
        Math.round(spotW * 0.5 * px),
        line,
      );
      ctx.globalAlpha = 1;
    }
    const texture = scn.track(new THREE.CanvasTexture(canvas));
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = scn.renderer.capabilities.getMaxAnisotropy();
    return texture;
  }
}
