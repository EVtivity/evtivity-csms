// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  PRICE_DISPLAY,
  PRICE_DISPLAY_DASHES,
  PRICE_DISPLAY_PX,
  PRICE_DISPLAY_SLOTS,
  createPriceDisplayKit,
  dcPriceDisplayAt,
  priceDisplayFace,
  drawPriceDisplay,
  priceDisplayFaceZ,
  priceDisplayRows,
  priceDisplayTexts,
  showsPriceDisplay,
  type PriceDisplaySlot,
} from '../site-layout-model-price-display';
import { DC_DISPENSER, dcRfidPad } from '../../generic/site-layout-model-dc-dispenser';
import { RFID_PAD } from '../../generic/site-layout-model-rfid-pad';
import { DE_PROFILE } from '../../de/profile';

function built(): THREE.Group {
  const m = new THREE.MeshBasicMaterial();
  const mats = Object.fromEntries(PRICE_DISPLAY_SLOTS.map((k) => [k, m])) as unknown as Record<
    PriceDisplaySlot,
    THREE.Material
  >;
  return createPriceDisplayKit().build(mats);
}

function tris(g: THREE.Object3D): number {
  let n = 0;
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      const geo = o.geometry as THREE.BufferGeometry;
      n += (geo.index?.count ?? geo.getAttribute('position').count) / 3;
    }
  });
  return n;
}

describe('price display model', () => {
  it('is a 200 x 120 mm framed plate, its back on the host and its face in front', () => {
    const b = new THREE.Box3().setFromObject(built());
    expect(b.max.x - b.min.x).toBeCloseTo(PRICE_DISPLAY.widthM, 4);
    expect(b.max.y - b.min.y).toBeCloseTo(PRICE_DISPLAY.heightM, 4);
    expect(b.min.z).toBeCloseTo(0, 6);
    expect(priceDisplayFaceZ()).toBeGreaterThan(b.max.z);
    expect(priceDisplayFace().widthM).toBeLessThan(PRICE_DISPLAY.widthM);
    expect(tris(built())).toBeLessThan(400);
  });

  it('shows the AFIR rows in order, per kWh then per minute, dashes and no invented price without a tariff', () => {
    const none = priceDisplayRows(null);
    expect(none.map((r) => r.unit)).toEqual(['/kWh', '/min']);
    for (const r of none) expect(r.value).toBe(PRICE_DISPLAY_DASHES);
    expect(PRICE_DISPLAY_DASHES).not.toMatch(/\d/);
  });

  it("shows the station's tariff in its currency and the viewer's language, dashes for a price it has not", () => {
    const de = priceDisplayTexts(
      { currency: 'EUR', pricePerKwh: 0.595, pricePerMinute: null },
      'de',
    );
    expect(de.perKwh).toBe('0,595\u00a0€');
    expect(de.perMinute).toBeNull();
    expect(priceDisplayRows(de).map((r) => r.value)).toEqual([
      '0,595\u00a0€',
      PRICE_DISPLAY_DASHES,
    ]);
    const en = priceDisplayTexts({ currency: 'PLN', pricePerKwh: 2.5, pricePerMinute: 0.1 }, 'en');
    expect([en.perKwh, en.perMinute].map((t) => t?.replace(/\s/gu, ' '))).toEqual([
      'PLN 2.50',
      'PLN 0.10',
    ]);
    // The face draws exactly those figures.
    const drawn: string[] = [];
    const ctx = {
      fillStyle: '',
      font: '',
      textAlign: 'left' as CanvasTextAlign,
      textBaseline: 'middle' as CanvasTextBaseline,
      fillRect: () => undefined,
      fillText: (text: string) => {
        drawn.push(text);
      },
    };
    drawPriceDisplay(ctx, 'sans-serif', de);
    expect(drawn).toEqual(['0,595\u00a0€', '/kWh', PRICE_DISPLAY_DASHES, '/min']);
    expect(PRICE_DISPLAY_PX.width).toBe(400);
  });

  it('draws at 50 kW and above on DC where the profile sets the threshold', () => {
    expect(showsPriceDisplay(50, 'dc', 50)).toBe(true);
    expect(showsPriceDisplay(50, 'dc', 49.9)).toBe(false);
    expect(showsPriceDisplay(50, 'dc', null)).toBe(true);
    expect(showsPriceDisplay(50, 'ac', 150)).toBe(false);
    expect(showsPriceDisplay(null, 'dc', 150)).toBe(false);
  });

  it('mounts on the DC fascia between the moved RFID pad and the glow round the screen', () => {
    const [x, y, z] = dcPriceDisplayAt();
    expect(x).toBe(0);
    expect(z).toBeCloseTo(DC_DISPENSER.frontZ + 0.01, 6);
    const padTop = dcRfidPad(DE_PROFILE.readerReachM)[1] + RFID_PAD.windowM / 2 + RFID_PAD.bezelM;
    expect(y - PRICE_DISPLAY.heightM / 2).toBeGreaterThan(padTop);
    // The glow frame's lower bar: 0.1 m round the screen, 0.02 m thick (`chargerBody`).
    const s = DC_DISPENSER.screen;
    const glowBottom = s.y - (s.heightM + 0.1) / 2 - 0.01;
    expect(y + PRICE_DISPLAY.heightM / 2).toBeLessThan(glowBottom);
  });
});
