// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Eichrecht (German calibration law) parts of each EVSE on a German
// site: the meter display that shows the billing-relevant energy, and the
// label with the meter's public key next to it.
//
// - Meter display: measuring instruments used for billing show the legally
//   relevant value clearly identified on their display, and values not
//   covered by the verification are marked (PTB-A 50.7, April 2002, 3.1.1
//   "Anzeige"). PTB-A 50.7 sets no size or
//   place; the module is derived: a 90 by 60 mm bezel with a 70 by 30 mm
//   LCD and the meter's test LED, at eye height for the 1.015 m view of a
//   non-interactive display (CIAG Leitfaden barrierefreie Ladeinfrastruktur
//   1.0, footnote 12, DIN EN 301549 8.3.5).
// - Public key label: manufacturers print the meter's public key as a QR or
//   DataMatrix code on the station, so drivers can check signed meter data
//   with transparency software (Alfen and Ecotap Eichrecht manuals,
//   secondary). Drawn as a generic 45 mm square label with a
//   DataMatrix-like pattern (not a real key, not decodable).
//
// Frame: each part's back on z = 0, its face toward +z, centered on the origin.

import {
  ModelParts,
  boxG,
  cylG,
  frontProfileG,
  type ModelKit,
  type Vec3,
} from '../../site-layout-model-kit';
import { roundedRect } from '../generic/site-layout-model-charger-parts';
import { DC_DISPENSER } from '../generic/site-layout-model-dc-dispenser';
import { AC_SOCKET_PEDESTAL } from '../eu/site-layout-model-ac-socket-pedestal';
import { SPLIT_SATELLITE } from '../generic/site-layout-model-split-satellite';
import { MCS_DISPENSER } from '../generic/site-layout-model-mcs-dispenser';
import { BUS_DISPENSER } from '../generic/site-layout-model-bus-dispenser';
import {
  PANTOGRAPH_POLE,
  PANTOGRAPH_POLE_RFID,
} from '../generic/site-layout-model-pantograph-pole';
import { wallBoxWidth, type WallBoxPorts } from '../generic/site-layout-model-wall-box';

/** The material slots: the bezel, the LCD and the test LED; the label plate. */
export const EICHRECHT_SLOTS = ['bezel', 'lcd', 'led', 'label'] as const;
export type EichrechtSlot = (typeof EICHRECHT_SLOTS)[number];

/** The meter display module and the public key label, derived (see the file comment). */
export const EICHRECHT_DISPLAY = {
  widthM: 0.09,
  heightM: 0.06,
  depthM: 0.008,
  lcd: { widthM: 0.07, heightM: 0.03, y: 0.006 },
  led: { x: 0.03, y: -0.019, rM: 0.003 },
} as const;
export const PUBLIC_KEY_LABEL = { sizeM: 0.045, depthM: 0.001 } as const;

/** The texture sizes (px): the LCD face and the label face. */
export const EICHRECHT_PX = {
  lcd: {
    width: 280,
    height: Math.round((280 * EICHRECHT_DISPLAY.lcd.heightM) / EICHRECHT_DISPLAY.lcd.widthM),
  },
  label: 180,
} as const;

/** The meter display module: the bezel, the LCD window set into it and the test LED below it. */
export function createEichrechtDisplayKit(): ModelKit<EichrechtSlot> {
  const d = EICHRECHT_DISPLAY;
  const p = new ModelParts<EichrechtSlot>();
  p.add('bezel', frontProfileG(roundedRect(d.widthM, d.heightM, 0.006), d.depthM, 0.0015), {
    at: [0, 0, d.depthM / 2],
  });
  p.add('lcd', boxG(d.lcd.widthM, d.lcd.heightM, 0.002), { at: [0, d.lcd.y, d.depthM + 0.001] });
  p.add('led', cylG(d.led.rM, d.led.rM, 0.002, 10), {
    at: [d.led.x, d.led.y, d.depthM + 0.001],
    rot: [Math.PI / 2, 0, 0],
  });
  return p.kit();
}

/** The public key label: a thin square plate (its code a texture in front of it). */
export function createPublicKeyLabelKit(): ModelKit<EichrechtSlot> {
  const l = PUBLIC_KEY_LABEL;
  const p = new ModelParts<EichrechtSlot>();
  p.add('label', boxG(l.sizeM, l.sizeM, l.depthM), { at: [0, 0, l.depthM / 2] });
  return p.kit();
}

/** The z of the LCD face texture and of the label code texture: just in front of each. */
export function eichrechtLcdFaceZ(): number {
  return EICHRECHT_DISPLAY.depthM + 0.0023;
}
export function publicKeyFaceZ(): number {
  return PUBLIC_KEY_LABEL.depthM + 0.0003;
}

/** The 2D drawing calls the faces need (a canvas 2D context has them). */
export interface EichrechtContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  fillRect: (x: number, y: number, w: number, h: number) => void;
  fillText: (text: string, x: number, y: number, maxWidth?: number) => void;
}

/** The register the LCD shows, with its unit (the billing-relevant value, PTB-A 50.7 3.1.1). */
export const EICHRECHT_READING = { value: '012345.6', unit: 'kWh' } as const;

/** Draws the LCD on an `EICHRECHT_PX.lcd` canvas: dark segments on a grey-green field. */
export function drawEichrechtLcd(ctx: EichrechtContext, fontFamily: string): void {
  const { width, height } = EICHRECHT_PX.lcd;
  ctx.fillStyle = '#b9c4a6';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#1d2418';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${String(Math.round(height * 0.62))}px ${fontFamily}`;
  ctx.textAlign = 'left';
  ctx.fillText(EICHRECHT_READING.value, width * 0.05, height * 0.55, width * 0.68);
  ctx.font = `600 ${String(Math.round(height * 0.36))}px ${fontFamily}`;
  ctx.textAlign = 'right';
  ctx.fillText(EICHRECHT_READING.unit, width * 0.96, height * 0.62, width * 0.22);
}

/** The cells of the generic code (a 16 x 16 DataMatrix-like grid): true is dark. */
export function publicKeyCells(n = 16): boolean[][] {
  // A fixed linear congruential sequence, so every build draws the same code.
  let seed = 0x2f6b;
  const next = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed;
  };
  return Array.from({ length: n }, (_, row) =>
    Array.from({ length: n }, (_, col) => {
      // The finder: a solid left column and bottom row, alternating top row and right column.
      if (col === 0 || row === n - 1) return true;
      if (row === 0) return col % 2 === 0;
      if (col === n - 1) return row % 2 === 1;
      return (next() >> 8) % 2 === 0;
    }),
  );
}

/** Draws the label on an `EICHRECHT_PX.label` square canvas: the code with a quiet zone on white. */
export function drawPublicKeyLabel(ctx: EichrechtContext): void {
  const size = EICHRECHT_PX.label;
  const cells = publicKeyCells();
  const quiet = size * 0.1;
  const cell = (size - 2 * quiet) / cells.length;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#000000';
  cells.forEach((row, r) => {
    row.forEach((dark, c) => {
      if (dark) ctx.fillRect(quiet + c * cell, quiet + r * cell, cell + 0.5, cell + 0.5);
    });
  });
}

/** One EVSE's Eichrecht parts: where the display and the label mount, and their turn. */
export interface EichrechtMount {
  display: Vec3;
  label: Vec3;
  turnY: number;
}

/**
 * On a DC dispenser front, per EVSE (EVSE 1 on the left, a one-EVSE
 * dispenser's on the left too): the display at 1.29 m and the label under
 * it at 1.20 m, 0.215 m out from the middle over the connector's reader
 * column, between the RFID pad (its top 1.096 m) and the charging glow
 * round the screen (from 1.3665 m), clear of the price plate in the middle
 * (0.10 m half wide, `dcPriceDisplayAt`). Derived.
 */
export function dcEichrechtAt(evses: number): EichrechtMount[] {
  const xs = evses >= 2 ? [-0.215, 0.215] : [-0.215];
  const z = DC_DISPENSER.frontZ + 0.01;
  return xs.map((x) => ({ display: [x, 1.29, z], label: [x, 1.2, z], turnY: 0 }));
}

/**
 * On a socket pedestal, per port on its own side wall (EVSE 1 left, a
 * one-port pedestal's on the right): the display 0.025 m toward the front and
 * the label 0.05 m toward the back, both centred at 1.33 m, over the EVSE
 * plate (to 1.25 m) and under the rounded top (the wall's front edge from
 * 1.41 m); the front holds the sockets, labels, pads, lenses and screen.
 * Derived.
 */
export function socketEichrechtAt(ports: 1 | 2): EichrechtMount[] {
  const sides: Array<-1 | 1> = ports === 2 ? [-1, 1] : [1];
  const x = AC_SOCKET_PEDESTAL.widthM / 2;
  return sides.map((side) => ({
    display: [side * x, 1.33, 0.025],
    label: [side * x, 1.33, -0.05],
    turnY: (side * Math.PI) / 2,
  }));
}

/**
 * The height above the standing surface of the meter display on a charger
 * whose front leaves it a free place at about eye height: 1.30 m, as on the
 * DC dispenser (1.29 m) and the socket pedestal (1.33 m), over the 1.015 m
 * eye height CIAG 1.0 footnote 12 takes for non-interactive displays and in
 * view of a standing driver. Derived.
 */
const DISPLAY_ABOVE_FLOOR_M = 1.3;
/** The public key label's centre under the display: the display's half height, 10 mm and its own half. */
const LABEL_BELOW_M = EICHRECHT_DISPLAY.heightM / 2 + 0.01 + PUBLIC_KEY_LABEL.sizeM / 2;

/**
 * On a split satellite's front plate (one EVSE each): the display between
 * the RFID pad (its top 1.106 m, `SATELLITE_RFID_PAD`) and the lower glow bar
 * under the screen (from 1.20 m), centred at 1.153 m, 0.045 m left of the
 * middle, the label beside it on the right (the plate is 0.24 m wide, the
 * pad and the screen leave no room above or below). Derived.
 */
export function satelliteEichrechtAt(): EichrechtMount[] {
  // On the body face above the front plate (its top 1.12 m).
  const z = SPLIT_SATELLITE.depthM / 2;
  return [{ display: [-0.045, 1.153, z], label: [0.07, 1.153, z], turnY: 0 }];
}

/**
 * On the facade beside a wall box (its front holds the display, the rings,
 * the docks or sockets and the labels): per port on its side (a one-port
 * box's on its right, its readers stand on its left, `NARROW_READER`), 0.02
 * m clear of the mounting plate, inside the J hook of a tethered box (from
 * 0.31 m and 0.435 m out), the display `DISPLAY_ABOVE_FLOOR_M` above the
 * sidewalk `floorM` and the label under it; on the wall face `wallZ`. Derived.
 */
export function wallBoxEichrechtAt(
  ports: WallBoxPorts,
  floorM: number,
  wallZ: number,
): EichrechtMount[] {
  const x = wallBoxWidth(ports) / 2 + 0.01 + 0.02 + EICHRECHT_DISPLAY.widthM / 2;
  const sides: Array<-1 | 1> = ports === 2 ? [-1, 1] : [1];
  const y = floorM + DISPLAY_ABOVE_FLOOR_M;
  return sides.map((side) => ({
    display: [side * x, y, wallZ],
    label: [side * x, y - LABEL_BELOW_M, wallZ],
    turnY: 0,
  }));
}

/**
 * On a megawatt dispenser's lane face (one EVSE each): between the holster
 * plate (to x -0.10 m) and the emergency stop and RFID pad column (from x
 * 0.195 m), the display at 1.45 m under the screen (its bezel from 1.56 m),
 * the label under it, clear of the holster plate's top (1.33 m). Derived.
 */
export function mcsDispenserEichrechtAt(): EichrechtMount[] {
  // On the face of the 8 mm front plate.
  const z = MCS_DISPENSER.depthM / 2 + 0.008;
  return [{ display: [0.04, 1.45, z], label: [0.04, 1.45 - LABEL_BELOW_M, z], turnY: 0 }];
}

/**
 * On a bus dispenser's front, per outlet (outlet 1 on the left; one outlet's
 * on the left): 0.15 m out from the middle, between the RFID pad (0.056 m
 * half wide) and the outlet's number plate over its holster (from 0.27 m),
 * the display at 1.45 m, the label under it over the pad's top (1.176 m).
 * Derived.
 */
export function busDispenserEichrechtAt(evses: number): EichrechtMount[] {
  // On the face of the 8 mm front plate.
  const z = BUS_DISPENSER.depthM / 2 + 0.008;
  const xs = evses >= 2 ? [-0.15, 0.15] : [-0.15];
  return xs.map((x) => ({ display: [x, 1.45, z], label: [x, 1.45 - LABEL_BELOW_M, z], turnY: 0 }));
}

/**
 * On a pantograph control module's front, per bay (EVSE): on the side
 * opposite the RFID pad (`PANTOGRAPH_POLE_RFID`, x 0.3 m), at the pad's
 * height (1.12 m, under the screen's bezel from 1.26 m), two side by side
 * 0.12 m apart, the labels under them, above the louvers (to 0.84 m); in the
 * pole frame, the column at `columnZ`. Derived.
 */
export function pantographEichrechtAt(evses: number, columnZ: number): EichrechtMount[] {
  // On the face of the module's 8 mm front plate.
  const z = columnZ + PANTOGRAPH_POLE.poleM / 2 + PANTOGRAPH_POLE.module.depthM + 0.008;
  const xs = evses >= 2 ? [-0.36, -0.24] : [-PANTOGRAPH_POLE_RFID.x];
  const y = PANTOGRAPH_POLE_RFID.y;
  return xs.map((x) => ({ display: [x, y, z], label: [x, y - LABEL_BELOW_M, z], turnY: 0 }));
}
