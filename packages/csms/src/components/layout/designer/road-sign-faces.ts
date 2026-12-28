// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Paints the face of a road sign on a canvas of its plate's proportions, in the
// form of the site's country (`regions/road-signs.ts` cites each sign).

import { SCENE_COLORS } from '../site-layout-colors';
import type { RoadSignStyle } from '../regions/road-signs';
import { signLines } from './sign-text';

/**
 * The green of a permissive parking legend (MUTCD Section 2B.52, green on
 * white), an sRGB approximation of the FHWA highway green: no exact sRGB value
 * is published for the retroreflective color; flagged.
 */
export const PERMISSIVE_GREEN = '#00703c';

type Ctx = CanvasRenderingContext2D;
type Pt = readonly [number, number];

function shape(ctx: Ctx, points: readonly Pt[], color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y], i) => {
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.fill();
}

function letters(ctx: Ctx, s: string, x: number, y: number, size: number, maxWidth: number): void {
  ctx.font = `bold ${String(Math.round(size))}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(s, x, y, maxWidth);
}

/** The widest a line gets, of the plate: clear of the frame of the us-permissive face (0.86 inside it). */
const LEGEND_WIDTH = 0.82;

/** The legend's lines, centered between `top` and `bottom`, at most `size` high. */
function legend(
  ctx: Ctx,
  text: string,
  w: number,
  size: number,
  top: number,
  bottom: number,
  color: string,
): void {
  const lines = signLines(text);
  if (lines.length === 0) return;
  const step = Math.min(size * 1.25, (bottom - top) / lines.length);
  ctx.fillStyle = color;
  lines.forEach((line, i) => {
    const y = (top + bottom) / 2 + (i - (lines.length - 1) / 2) * step;
    letters(ctx, line, w / 2, y, Math.min(size, step / 1.25), w * LEGEND_WIDTH);
  });
}

/** A blue information sign: white edge, blue field. */
function blueField(ctx: Ctx, w: number, h: number): void {
  const edge = Math.min(w, h) * 0.03;
  ctx.fillStyle = SCENE_COLORS.signFaceWhite;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = SCENE_COLORS.signParkingBlue;
  ctx.fillRect(edge, edge, w - 2 * edge, h - 2 * edge);
}

/** The height limit in its red ring, an arrowhead pointing at the figure from above and below. */
function limitRing(ctx: Ctx, w: number, text: string): void {
  const r = w / 2;
  const disc = (radius: number, color: string): void => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(r, r, radius, 0, Math.PI * 2);
    ctx.fill();
  };
  disc(r, SCENE_COLORS.signFaceWhite);
  disc(r * 0.98, SCENE_COLORS.signRed);
  disc(r * 0.76, SCENE_COLORS.signFaceWhite);
  const ink = SCENE_COLORS.signInk;
  for (const s of [-1, 1]) {
    const y = (k: number): number => r + s * r * k;
    shape(
      ctx,
      [
        [r - r * 0.17, y(0.7)],
        [r + r * 0.17, y(0.7)],
        [r, y(0.47)],
      ],
      ink,
    );
  }
  const lines = signLines(text);
  const size = w * (lines.length > 1 ? 0.2 : 0.33);
  ctx.fillStyle = ink;
  lines.forEach((line, i) => {
    const at = r + (i - (lines.length - 1) / 2) * size * 1.02;
    const figure = /^(\S+) m$/.exec(line);
    if (figure?.[1] == null) {
      letters(ctx, line, r, at, size, w * 0.66);
      return;
    }
    // The unit is smaller than the figure, on its line.
    letters(ctx, figure[1], r - w * 0.07, at, size, w * 0.5);
    letters(
      ctx,
      'm',
      r + w * (0.07 + 0.07 * (size / (w * 0.33)) * figure[1].length * 0.8),
      at + size * 0.13,
      size * 0.62,
      w * 0.2,
    );
  });
}

export function paintRoadSign(
  ctx: Ctx,
  style: RoadSignStyle,
  w: number,
  h: number,
  text: string,
): void {
  const ink = SCENE_COLORS.signInk;
  const white = SCENE_COLORS.signFaceWhite;
  switch (style) {
    case 'us-arrow':
      ctx.fillStyle = ink;
      ctx.fillRect(0, 0, w, h);
      shape(
        ctx,
        [
          [w * 0.06, h * 0.3],
          [w * 0.78, h * 0.3],
          [w * 0.78, h * 0.12],
          [w * 0.96, h * 0.5],
          [w * 0.78, h * 0.88],
          [w * 0.78, h * 0.7],
          [w * 0.06, h * 0.7],
        ],
        white,
      );
      legend(ctx, text, w, h * 0.3, h * 0.3, h * 0.7, ink);
      return;
    case 'us-warning':
      ctx.fillStyle = SCENE_COLORS.warning;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = ink;
      ctx.lineWidth = w * 0.03;
      ctx.strokeRect(w * 0.04, h * 0.04, w * 0.92, h * 0.92);
      // The plate stands on its corner: the legend is turned back so it reads level.
      ctx.translate(w / 2, h / 2);
      ctx.rotate(Math.PI / 4);
      ctx.translate(-w / 2, -h / 2);
      legend(ctx, text, w, h * 0.28, h * 0.1, h * 0.9, ink);
      return;
    case 'us-permissive':
      ctx.fillStyle = white;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = PERMISSIVE_GREEN;
      ctx.lineWidth = w * 0.04;
      ctx.strokeRect(w * 0.05, h * 0.04, w * 0.9, h * 0.92);
      legend(ctx, text, w, w * 0.17, h * 0.1, h * 0.9, PERMISSIVE_GREEN);
      return;
    case 'limit-ring':
      limitRing(ctx, w, text);
      return;
    case 'arrow-right': {
      blueField(ctx, w, h);
      // With a word on it the shaft is as high as the letters need (Zeichen 220).
      const half = h * (text === '' ? 0.09 : 0.2);
      const head = Math.min(w * 0.3, h * 0.62);
      shape(
        ctx,
        [
          [w * 0.08, h / 2 - half],
          [w * 0.92 - head, h / 2 - half],
          [w * 0.92 - head, h * 0.16],
          [w * 0.92, h / 2],
          [w * 0.92 - head, h * 0.84],
          [w * 0.92 - head, h / 2 + half],
          [w * 0.08, h / 2 + half],
        ],
        white,
      );
      if (text !== '') {
        ctx.fillStyle = ink;
        letters(ctx, text, w * 0.4, h / 2, half * 1.5, w * 0.6);
      }
      return;
    }
    case 'arrow-up': {
      blueField(ctx, w, h);
      const low = text === '' ? 0.9 : 0.66;
      const at = (k: number): number => h * (0.1 + (low - 0.1) * k);
      const half = Math.min(w, h) * 0.11;
      const wide = Math.min(w, h) * 0.32;
      shape(
        ctx,
        [
          [w / 2, at(0)],
          [w / 2 + wide, at(0.45)],
          [w / 2 + half, at(0.45)],
          [w / 2 + half, at(1)],
          [w / 2 - half, at(1)],
          [w / 2 - half, at(0.45)],
          [w / 2 - wide, at(0.45)],
        ],
        white,
      );
      legend(ctx, text, w, w * 0.15, h * 0.7, h * 0.94, white);
      return;
    }
    case 'words':
      blueField(ctx, w, h);
      legend(ctx, text, w, w * 0.17, h * 0.1, h * 0.9, white);
      return;
  }
}
