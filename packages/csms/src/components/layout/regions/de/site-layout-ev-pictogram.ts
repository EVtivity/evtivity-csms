// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The EV pictogram painted on a charging stall (Sinnbild nach § 39 Abs. 10
// StVO: a car seen from the front with a charging cable and plug), drawn
// generic after the figure of the BMVI Förderrichtlinie Ladeinfrastruktur,
// 3. Aufruf (19.11.2018) Nr. III, in its drawing box of 1.20 x 1.00 m
// (B x H, Landeshauptstadt München, Markierungen Nr. 2). The shapes are
// derived proportions inside that box, not copied artwork.

/** The drawing box, in meters: width across the stall by height along it. */
export const EV_PICTOGRAM_BOX = { widthM: 1.2, heightM: 1 } as const;

/** A box on the canvas, in pixels; the pictogram is scaled to fill it. */
export interface PictogramBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Draws the pictogram in `color` into `box`, its roof toward the canvas top.
 * The windscreen and headlights are cut out: painted in `cutout` (the stall's
 * fill), or erased where the stall has no fill (null), so the paving shows.
 */
export function drawEvPictogram(
  ctx: CanvasRenderingContext2D,
  box: PictogramBox,
  color: string,
  cutout: string | null,
): void {
  ctx.save();
  ctx.translate(box.x, box.y);
  ctx.scale(box.width / EV_PICTOGRAM_BOX.widthM, box.height / EV_PICTOGRAM_BOX.heightM);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  // The cabin, the body and the two wheels.
  polygon(ctx, [
    [0.16, 0.1],
    [0.7, 0.1],
    [0.8, 0.45],
    [0.06, 0.45],
  ]);
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(0.02, 0.42, 0.82, 0.34, 0.08);
  ctx.fill();
  for (const x of [0.08, 0.62]) {
    ctx.beginPath();
    ctx.roundRect(x, 0.74, 0.16, 0.18, 0.03);
    ctx.fill();
  }
  // The cable from the car's side, curving down and up into the plug.
  ctx.lineWidth = 0.035;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0.84, 0.64);
  ctx.bezierCurveTo(0.98, 0.68, 1.08, 0.62, 1.08, 0.4);
  ctx.stroke();
  // The plug with its two pins.
  ctx.beginPath();
  ctx.roundRect(1.02, 0.24, 0.12, 0.16, 0.02);
  ctx.fill();
  ctx.fillRect(1.045, 0.12, 0.025, 0.12);
  ctx.fillRect(1.095, 0.12, 0.025, 0.12);
  // The windscreen and headlights.
  if (cutout == null) ctx.globalCompositeOperation = 'destination-out';
  else ctx.fillStyle = cutout;
  polygon(ctx, [
    [0.22, 0.17],
    [0.64, 0.17],
    [0.71, 0.4],
    [0.15, 0.4],
  ]);
  ctx.fill();
  for (const x of [0.16, 0.7]) {
    ctx.beginPath();
    ctx.arc(x, 0.58, 0.06, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.restore();
}

function polygon(ctx: CanvasRenderingContext2D, points: ReadonlyArray<readonly [number, number]>) {
  ctx.beginPath();
  points.forEach(([x, y], i) => {
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
}
