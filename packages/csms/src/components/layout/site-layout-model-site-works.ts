// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The civil works of the site layout designer that follow a drawn line or
// rectangle: walls with their coping, fences, curbs, walkways, speed bumps,
// garage ramps and concrete blocks. A line piece runs along x from -length/2 to
// length/2, centered on z = 0, standing on y = 0; the builder turns it onto
// its segment.

import { SPEED_BUMP } from '@evtivity/lib/site-layout-design';
import {
  ModelParts,
  boxG,
  cylG,
  planPrismG,
  roundBoxG,
  sideProfileG,
  type Pt,
} from './site-layout-model-kit';
import { chamferedPlan } from './site-layout-model-garage-column';

const IN = 0.0254;
const FT = 0.3048;

export const SITE_WORKS_SLOTS = ['body', 'cap', 'seam'] as const;
export type SiteWorksSlot = (typeof SITE_WORKS_SLOTS)[number];
export type SiteWorksParts = ModelParts<SiteWorksSlot>;

/**
 * - Picket fence: a galvanized steel tubular picket fence (the class of ASTM
 *   F2408). Sizes typical of its products, not read in the standard: posts 2.5 in
 *   square at most 8 ft apart, 3/4 in square pickets, 1.5 in rails; the clear gap
 *   under 4 in (the 4 in sphere of IBC 1015.4).
 * - Board and solid fences: posts at most 8 ft apart, a cap board (derived).
 * - Curb: a 1 in radius on the exposed edge and a joint every 10 ft (derived, by
 *   eye from common 6 in curbs; no source found).
 * - Walkway: a contraction joint about as far apart as it is wide (Newfoundland and
 *   Labrador MI Standard Drawing 04110, "approximately the same as the width and not
 *   more than 1.5 times the width"), at most 5 ft (North Dakota DOT D-750-02, 4 to 6 ft).
 * - Speed bump: a circular arc over its length (`SPEED_BUMP`), yellow bands
 *   0.3 m wide across it, 0.3 m apart (no source).
 * - Ramp: a vehicle barrier 2 ft 9 in high where the surface beside the lane is more
 *   than 1 ft lower (IBC Section 406.4, vehicle barriers, read in the New York City
 *   text), 5 in thick (derived), a pier under each span of 8 m at most (derived from
 *   its 0.25 m slab, about 1/30 of the span).
 * - Wall coping: 60 mm high, 20 mm over each face (derived).
 */
export const SITE_WORKS = {
  fence: {
    postM: 2.5 * IN,
    postPitchM: 8 * FT,
    picketM: 0.75 * IN,
    gapM: 3.75 * IN,
    railM: 1.5 * IN,
  },
  curb: { radiusM: 1 * IN, jointM: 10 * FT },
  walkway: { jointM: 5 * FT, edgeM: 0.012 },
  bump: { bandM: 0.3 },
  ramp: { slabM: 0.25, barrierM: 33 * IN, barrierWidthM: 5 * IN, spanM: 8 },
  coping: { heightM: 0.06, overM: 0.02 },
  seamM: 0.008,
} as const;

/** Evenly spaced places from -length/2 to length/2, at most `pitch` apart, both ends included. */
function spaced(length: number, pitch: number): number[] {
  const n = Math.max(1, Math.ceil(length / pitch - 1e-6));
  return Array.from({ length: n + 1 }, (_, i) => -length / 2 + (length * i) / n);
}

/** A wall: its body and a coping that throws the rain clear of both faces. */
export function wallParts(length: number, height: number, thickness: number): SiteWorksParts {
  const p = new ModelParts<SiteWorksSlot>();
  const c = SITE_WORKS.coping;
  const body = Math.max(0.05, height - c.heightM);
  p.add('body', boxG(length, body, thickness), { at: [0, body / 2, 0] });
  const half = thickness / 2 + c.overM;
  p.add(
    'cap',
    sideProfileG(
      [
        [-half, 0],
        [half, 0],
        [half, c.heightM - 0.014],
        [0, c.heightM],
        [-half, c.heightM - 0.014],
      ],
      length + 2 * c.overM,
    ),
    { at: [0, body, 0] },
  );
  return p;
}

/** A see-through fence of steel pickets between posts. */
export function picketFenceParts(length: number, height: number): SiteWorksParts {
  const p = new ModelParts<SiteWorksSlot>();
  const f = SITE_WORKS.fence;
  const posts = spaced(length, f.postPitchM);
  for (const x of posts) {
    p.add('body', boxG(f.postM, height, f.postM), { at: [x, height / 2, 0] });
    p.add('cap', cylG(0.004, f.postM * 0.74, 0.03, 4), {
      at: [x, height + 0.015, 0],
      rot: [0, Math.PI / 4, 0],
    });
  }
  const [low, high] = [0.08, height - 0.06];
  for (const y of [low + 0.09, high - 0.16, high]) {
    p.add('body', boxG(length, f.railM, f.picketM * 1.6), { at: [0, y, 0] });
  }
  for (let i = 1; i < posts.length; i += 1) {
    const a = (posts[i - 1] ?? 0) + f.postM / 2;
    const b = (posts[i] ?? 0) - f.postM / 2;
    const n = Math.max(1, Math.ceil((b - a - f.gapM) / (f.gapM + f.picketM)));
    for (let k = 1; k <= n; k += 1) {
      const x = a + ((b - a) * k) / (n + 1);
      // A square tube seen from outside: four sides, no ends.
      p.add('body', cylG(f.picketM * 0.707, f.picketM * 0.707, high - low, 4, true), {
        at: [x, (low + high) / 2, 0],
        rot: [0, Math.PI / 4, 0],
      });
    }
  }
  return p;
}

/** A closed fence: panels between posts with a rail behind and a cap over them. */
export function panelFenceParts(length: number, height: number, thickness: number): SiteWorksParts {
  const p = new ModelParts<SiteWorksSlot>();
  const f = SITE_WORKS.fence;
  const post = Math.max(3.5 * IN, thickness);
  p.add('body', boxG(length, height - 0.1, Math.min(thickness, 0.03)), {
    at: [0, 0.05 + (height - 0.1) / 2, 0],
  });
  p.add('cap', roundBoxG(length + post, 0.04, post + 0.02, 0.006), { at: [0, height - 0.02, 0] });
  for (const x of spaced(length, f.postPitchM)) {
    p.add('cap', roundBoxG(post, height - 0.04, post, 0.006), { at: [x, (height - 0.04) / 2, 0] });
  }
  for (const y of [0.3, height - 0.35]) {
    p.add('cap', boxG(length, 0.09, 0.04), { at: [0, y, -0.035] });
  }
  return p;
}

/** The section of a slab `w` wide and `h` high with rounded top edges, [z, y] counter clockwise from +x. */
function roundedTop(w: number, h: number, r: number): Pt[] {
  const half = w / 2;
  const c = Math.min(r, half, h);
  const arc = (cz: number, from: number): Pt[] =>
    [0, 1, 2, 3].map((i) => {
      const a = from + (i / 3) * (Math.PI / 2);
      return [cz + Math.cos(a) * c, h - c + Math.sin(a) * c];
    });
  return [[-half, 0], [half, 0], ...arc(half - c, 0), ...arc(-half + c, Math.PI / 2)];
}

/** A concrete strip with rounded top edges and joints cut across it. */
function jointedStrip(
  length: number,
  height: number,
  width: number,
  radius: number,
  joint: number,
): SiteWorksParts {
  const p = new ModelParts<SiteWorksSlot>();
  p.add('body', sideProfileG(roundedTop(width, height, radius), length));
  const at = spaced(length, joint).slice(1, -1);
  for (const x of at) {
    p.add('seam', boxG(SITE_WORKS.seamM, height + 0.001, width + 0.002), {
      at: [x, (height + 0.001) / 2, 0],
    });
  }
  return p;
}

export function curbParts(length: number, height: number, width: number): SiteWorksParts {
  const c = SITE_WORKS.curb;
  return jointedStrip(length, height, width, c.radiusM, c.jointM);
}

export function walkwayParts(length: number, height: number, width: number): SiteWorksParts {
  const w = SITE_WORKS.walkway;
  return jointedStrip(length, height, width, w.edgeM, Math.max(0.6, Math.min(w.jointM, width)));
}

/** A speed bump `length` along x across the lane, `width` along the travel. */
export function speedBumpParts(length: number, width: number): SiteWorksParts {
  const p = new ModelParts<SiteWorksSlot>();
  const h = SPEED_BUMP.heightM;
  // The arc through both edges and the crown.
  const half = width / 2;
  const radius = (half * half + h * h) / (2 * h);
  const section = (out: number): Pt[] => {
    const n = 10;
    const edge = Math.asin(Math.min(1, half / radius));
    return Array.from({ length: n + 1 }, (_, i) => {
      const a = edge - (2 * edge * i) / n;
      return [Math.sin(a) * (radius + out), Math.max(0, Math.cos(a) * (radius + out) - radius + h)];
    });
  };
  p.add('body', sideProfileG(section(0), length));
  const band = SITE_WORKS.bump.bandM;
  const n = Math.max(1, Math.round((length / band - 1) / 2));
  const start = -((2 * n - 1) * band) / 2;
  for (let i = 0; i < n; i += 1) {
    const x = start + band / 2 + 2 * i * band;
    if (Math.abs(x) + band / 2 <= length / 2 + 1e-6) {
      p.add('cap', sideProfileG(section(0.002), band), { at: [x, 0, 0] });
    }
  }
  return p;
}

/**
 * A ramp of `width` by `run` meters rising `rise` toward -z (the end saved ramps
 * draw high), its slab centered on the rise, a barrier along both sides and piers under it.
 */
export function rampParts(width: number, run: number, rise: number): SiteWorksParts {
  const p = new ModelParts<SiteWorksSlot>();
  const r = SITE_WORKS.ramp;
  const length = Math.hypot(run, rise);
  const slope = Math.atan2(rise, run);
  const turned = new ModelParts<SiteWorksSlot>();
  turned.add('body', boxG(width, r.slabM, length));
  if (Math.abs(rise) > FT) {
    const x = width / 2 - r.barrierWidthM / 2;
    for (const side of [-1, 1]) {
      turned.add('body', roundBoxG(r.barrierWidthM, r.barrierM, length, 0.012), {
        at: [side * x, r.slabM / 2 + r.barrierM / 2, 0],
      });
    }
  }
  // Transverse grooves that give the tires grip, every 1.5 m.
  for (const z of spaced(length, 1.5).slice(1, -1)) {
    turned.add('seam', boxG(width - 2 * r.barrierWidthM, 0.002, 0.012), {
      at: [0, r.slabM / 2 + 0.0008, z],
    });
  }
  p.addAll(turned, { at: [0, rise / 2, 0], rot: [slope, 0, 0] });
  // Piers where a car could not pass under anyway do no harm: only from 1.2 m clear up.
  if (rise > 0) {
    for (const z of spaced(run, r.spanM).slice(1)) {
      const top = (rise * (z + run / 2)) / run - r.slabM / 2;
      if (top < 1.2) continue;
      const inside = Math.min(z, run / 2 - 0.2);
      p.add('body', planPrismG(chamferedPlan(width * 0.7, 0.35, 0.019), top - 0.02), {
        at: [0, 0, -inside],
      });
    }
  }
  return p;
}

/** A precast concrete block with chamfered edges, fork pockets and lifting inserts. */
export function blockParts(width: number, depth: number, height: number): SiteWorksParts {
  const p = new ModelParts<SiteWorksSlot>();
  const c = Math.min(0.025, width / 6, depth / 6);
  const [w, d] = [width - 2 * c, depth - 2 * c];
  p.add('body', planPrismG(chamferedPlan(w, d, c), height, 0), {
    scale: [width / w, 1, depth / d],
  });
  if (width > 0.7) {
    for (const x of [-width / 4, width / 4]) {
      for (const z of [-1, 1]) {
        p.add('seam', boxG(0.18, 0.08, 0.004), { at: [x, 0.06, (z * depth) / 2] });
      }
    }
  }
  if (width > 0.5 && depth > 0.2) {
    for (const x of [-width / 4, width / 4]) {
      p.add('seam', cylG(0.035, 0.035, 0.003, 14), { at: [x, height + 0.0005, 0] });
    }
  }
  return p;
}
