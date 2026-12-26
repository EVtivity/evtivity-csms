// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { EV_PICTOGRAM_BOX, drawEvPictogram } from '../site-layout-ev-pictogram';

/** A 2D context that records the points and paint state the drawing uses. */
function recordingContext() {
  const points: Array<[number, number]> = [];
  const fills: string[] = [];
  const state = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    globalCompositeOperation: 'source-over',
  };
  const scales: Array<[number, number]> = [];
  const ctx = {
    ...state,
    save: () => undefined,
    restore: () => undefined,
    translate: () => undefined,
    scale: (x: number, y: number) => scales.push([x, y]),
    beginPath: () => undefined,
    closePath: () => undefined,
    moveTo: (x: number, y: number) => points.push([x, y]),
    lineTo: (x: number, y: number) => points.push([x, y]),
    bezierCurveTo: (...xy: number[]) => {
      for (let i = 0; i < xy.length; i += 2) points.push([xy[i]!, xy[i + 1]!]);
    },
    roundRect: (x: number, y: number, w: number, h: number) => {
      points.push([x, y], [x + w, y + h]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      points.push([x, y], [x + w, y + h]);
      fills.push(`${this.globalCompositeOperation}:${this.fillStyle}`);
    },
    arc: (x: number, y: number, r: number) => {
      points.push([x - r, y - r], [x + r, y + r]);
    },
    fill() {
      fills.push(`${this.globalCompositeOperation}:${this.fillStyle}`);
    },
    stroke: () => undefined,
  };
  return { ctx, points, fills, scales };
}

describe('EV pictogram', () => {
  it('is 1.20 m wide and 1.00 m long (Munich marking specification)', () => {
    expect(EV_PICTOGRAM_BOX).toEqual({ widthM: 1.2, heightM: 1 });
  });

  it('scales its drawing box onto the given canvas box and stays inside it', () => {
    const r = recordingContext();
    drawEvPictogram(
      r.ctx as unknown as CanvasRenderingContext2D,
      { x: 10, y: 20, width: 240, height: 200 },
      '#fff',
      '#689A45',
    );
    expect(r.scales).toEqual([[200, 200]]);
    expect(r.points.length).toBeGreaterThan(20);
    for (const [x, y] of r.points) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(EV_PICTOGRAM_BOX.widthM);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(EV_PICTOGRAM_BOX.heightM);
    }
  });

  it('paints the windscreen and headlights in the stall fill', () => {
    const r = recordingContext();
    drawEvPictogram(
      r.ctx as unknown as CanvasRenderingContext2D,
      { x: 0, y: 0, width: 120, height: 100 },
      '#fff',
      '#689A45',
    );
    expect(r.fills.some((f) => f === 'source-over:#fff')).toBe(true);
    expect(r.fills.filter((f) => f === 'source-over:#689A45')).toHaveLength(3);
    expect(r.fills.some((f) => f.startsWith('destination-out'))).toBe(false);
  });

  it('cuts the windscreen and headlights out where the stall has no fill', () => {
    const r = recordingContext();
    drawEvPictogram(
      r.ctx as unknown as CanvasRenderingContext2D,
      { x: 0, y: 0, width: 120, height: 100 },
      '#fff',
      null,
    );
    expect(r.fills.filter((f) => f.startsWith('destination-out'))).toHaveLength(3);
  });
});
