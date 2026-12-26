// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The price display of a DC charger on a German or other EU site: a framed
// plate on the dispenser front that shows the ad hoc price per kWh and per
// minute before a session starts (AFIR, Regulation (EU) 2023/1804, Art.
// 5(4): at 50 kW and above "the ad hoc price per kWh and any occupancy fee
// per minute" shown at the recharging station). Its body kit; the scene puts
// the face texture (`drawPriceDisplay`) in front of it.
//
// Frame: the plate's back on z = 0, its face toward +z, centered on the origin.

import { ModelParts, frontProfileG, type ModelKit, type Vec3 } from '../../site-layout-model-kit';
import { roundedRect } from '../generic/site-layout-model-charger-parts';
import { formatUnitPrice } from '@evtivity/lib/currency';
import { DC_DISPENSER } from '../generic/site-layout-model-dc-dispenser';
import { SPLIT_SATELLITE } from '../generic/site-layout-model-split-satellite';

/** The material slots: the dark frame and the light face panel. */
export const PRICE_DISPLAY_SLOTS = ['frame', 'face'] as const;
export type PriceDisplaySlot = (typeof PRICE_DISPLAY_SLOTS)[number];

/**
 * The plate, derived (AFIR sets no size): 200 by 120 mm in a 6 mm frame, two
 * rows of figures 30 mm high, over the 16 mm minimum of a visual character
 * (2010 ADA Standards 703.5.5, the size the unit plate uses), so it reads
 * from the 1.015 m eye height CIAG 1.0 footnote 12 takes for non-interactive
 * displays (DIN EN 301549 8.3.5).
 */
export const PRICE_DISPLAY = {
  widthM: 0.2,
  heightM: 0.12,
  frameM: 0.008,
  depthM: 0.006,
  faceDepthM: 0.002,
} as const;

// The face inside the frame: a panel size, not money.
const { widthM: panelW, heightM: panelH, frameM } = PRICE_DISPLAY;
const FACE = { widthM: panelW - 2 * frameM, heightM: panelH - 2 * frameM };

/** The texture size (px) of the face, its proportions. */
export const PRICE_DISPLAY_PX = {
  width: 400,
  height: Math.round((400 * FACE.heightM) / FACE.widthM),
} as const;

/** The face panel's size inside the frame. */
export function priceDisplayFace(): { widthM: number; heightM: number } {
  const d = PRICE_DISPLAY;
  return { widthM: d.widthM - 2 * d.frameM, heightM: d.heightM - 2 * d.frameM };
}

/** The plate: a rounded frame and the face panel set into it, its back on z = 0. */
export function createPriceDisplayKit(): ModelKit<PriceDisplaySlot> {
  const d = PRICE_DISPLAY;
  const face = priceDisplayFace();
  const p = new ModelParts<PriceDisplaySlot>();
  p.add('frame', frontProfileG(roundedRect(d.widthM, d.heightM, 0.01), d.depthM, 0.0015), {
    at: [0, 0, d.depthM / 2],
  });
  p.add('face', frontProfileG(roundedRect(face.widthM, face.heightM, 0.004), d.faceDepthM), {
    at: [0, 0, d.depthM + d.faceDepthM / 2],
  });
  return p.kit();
}

/** The z of the face texture plane: just in front of the face panel. */
export function priceDisplayFaceZ(): number {
  return PRICE_DISPLAY.depthM + PRICE_DISPLAY.faceDepthM + 0.0003;
}

/** The 2D drawing calls the face needs (a canvas 2D context has them). */
export interface PriceDisplayContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  fillRect: (x: number, y: number, w: number, h: number) => void;
  fillText: (text: string, x: number, y: number, maxWidth?: number) => void;
}

/** The formatted prices a station's display shows, per kWh and per minute; null for a price it has not. */
export interface PriceDisplayTexts {
  perKwh: string | null;
  perMinute: string | null;
}

/**
 * The layout reply's prices (`priceDisplay`: major units of the company
 * currency) as the display shows them, in the viewer's language: 2 to 4
 * decimals, so a rate finer than a cent stays (`formatUnitPrice`).
 */
export function priceDisplayTexts(
  prices: { currency: string; pricePerKwh: number | null; pricePerMinute: number | null },
  locale: string,
): PriceDisplayTexts {
  const text = (v: number | null): string | null =>
    v == null ? null : formatUnitPrice(v, prices.currency, locale);
  return { perKwh: text(prices.pricePerKwh), perMinute: text(prices.pricePerMinute) };
}

/** The figure a row shows when no price is known (no tariff). */
export const PRICE_DISPLAY_DASHES = '--.--';

/**
 * The two rows of the face, in the AFIR order (per kWh, then per minute):
 * the station's price (`priceDisplayTexts`), dashes for a price it has not
 * or without a tariff, and the unit.
 */
export function priceDisplayRows(
  texts: PriceDisplayTexts | null | undefined,
): Array<{ value: string; unit: string }> {
  return [
    { value: texts?.perKwh ?? PRICE_DISPLAY_DASHES, unit: '/kWh' },
    { value: texts?.perMinute ?? PRICE_DISPLAY_DASHES, unit: '/min' },
  ];
}

/** Draws the face on a `PRICE_DISPLAY_PX` canvas: dark figures on a light panel, a rule between the rows. */
export function drawPriceDisplay(
  ctx: PriceDisplayContext,
  fontFamily: string,
  texts?: PriceDisplayTexts | null,
): void {
  const { width, height } = PRICE_DISPLAY_PX;
  ctx.fillStyle = '#f4f4f0';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#9a9a94';
  ctx.fillRect(width * 0.06, height / 2 - 1, width * 0.88, 2);
  ctx.fillStyle = '#111111';
  ctx.textBaseline = 'middle';
  priceDisplayRows(texts).forEach((row, i) => {
    const y = (height * (2 * i + 1)) / 4;
    ctx.font = `700 ${String(Math.round(height * 0.3))}px ${fontFamily}`;
    ctx.textAlign = 'left';
    ctx.fillText(row.value, width * 0.06, y, width * 0.62);
    ctx.font = `600 ${String(Math.round(height * 0.22))}px ${fontFamily}`;
    ctx.textAlign = 'right';
    ctx.fillText(row.unit, width * 0.94, y, width * 0.26);
  });
}

/**
 * Where the plate mounts on a DC dispenser: on the fascia face, centered,
 * between the RFID pad (its top 1.096 m where the pad moves to 1.04 m,
 * `dcRfidPad`) and the charging glow round the screen bezel (its lowest bar
 * from 1.3665 m), its centre at 1.235 m. Derived.
 */
export function dcPriceDisplayAt(): Vec3 {
  return [0, 1.235, DC_DISPENSER.frontZ + 0.01];
}

/**
 * Where the plate mounts on a split satellite (one EVSE each): on the front
 * plate (0.24 m wide, from 0.17 m), centred under the EVSE number plate (its
 * bottom 0.695 m), at 0.62 m (0.56 to 0.68 m): the screen, the Eichrecht
 * display, the RFID pad, the payment reader and the EVSE plate take the
 * front above it. A non-interactive display, read standing in front of it
 * (CIAG 1.0 footnote 12 sets no limit for it). Derived.
 */
export function satellitePriceDisplayAt(): Vec3 {
  // On the face of the 6 mm front plate.
  return [0, 0.62, SPLIT_SATELLITE.depthM / 2 + 0.006];
}

/**
 * Whether a charger shows the price display: a DC charger in a region whose
 * profile sets the threshold (`RegionProfile.payment.priceDisplayFromKw`),
 * at that power or above. A station that reports no power counts as the
 * generic DC dispenser it draws (the 150 to 400 kW class, `DC_DISPENSER`).
 */
export function showsPriceDisplay(
  fromKw: number | null,
  kind: 'ac' | 'dc',
  maxPowerKw: number | null | undefined,
): boolean {
  if (fromKw == null || kind !== 'dc') return false;
  return maxPowerKw == null || maxPowerKw >= fromKw;
}
