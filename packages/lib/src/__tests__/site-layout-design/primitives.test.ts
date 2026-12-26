// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { readElements } from '../../site-layout-design/versions.js';
import {
  PLAN_ROLES,
  PLAN_TEXT_M,
  POINT_MARK_RADIUS_M,
  planPrimitives,
} from '../../site-layout-design/primitives.js';
import { readdirSync, readFileSync } from 'node:fs';

const stored = JSON.parse(
  readFileSync(new URL('../fixtures/site-layout-design/elements-v1.json', import.meta.url), 'utf8'),
) as unknown[];

const { elements } = readElements(stored);
const byKind = (kind: string) => {
  const e = elements.find((x) => x.kind === kind);
  if (e == null) throw new Error(`no fixture for ${kind}`);
  return e;
};

describe('plan primitives', () => {
  it('draws every kind with its role', () => {
    for (const e of elements) {
      const prims = planPrimitives(e);
      expect(prims.length).toBeGreaterThan(0);
      expect(prims[0]?.role).toBe(e.kind === 'direction_arrow' ? 'marking' : PLAN_ROLES[e.kind]);
    }
  });

  it('draws a rectangle as its four turned corners and its space number', () => {
    const prims = planPrimitives(byKind('parking_space'));
    expect(prims[0]).toMatchObject({ type: 'polygon', role: 'space' });
    if (prims[0]?.type !== 'polygon') throw new Error('not a polygon');
    expect(prims[0].points).toHaveLength(4);
    expect(prims[0].points[0]).toEqual({ x: 10 - 1.3, z: 5 - 2.75 });
    expect(prims[1]).toEqual({
      type: 'text',
      at: { x: 10, z: 5 },
      text: '12',
      sizeM: PLAN_TEXT_M,
      role: 'label',
    });
  });

  it('draws a polyline with its width and a point as a mark', () => {
    expect(planPrimitives(byKind('lane'))[0]).toMatchObject({ type: 'polyline', widthM: 7.3 });
    expect(planPrimitives(byKind('bollard'))[0]).toEqual({
      type: 'circle',
      center: { x: 4, z: 2 },
      radiusM: POINT_MARK_RADIUS_M,
      role: 'furniture',
    });
  });

  it('turns a direction arrow by its angle', () => {
    const prims = planPrimitives(byKind('direction_arrow'));
    if (prims[0]?.type !== 'polygon') throw new Error('not a polygon');
    const tip = prims[0].points[3];
    expect(tip?.x).toBeCloseTo(4);
    expect(tip?.z).toBeCloseTo(3.5);
  });

  it('draws a label as its text', () => {
    expect(planPrimitives(byKind('label'))).toEqual([
      { type: 'text', at: { x: 4, z: 2 }, text: 'Level 1', sizeM: PLAN_TEXT_M, role: 'label' },
    ]);
  });

  it('does not share point objects with the stored element', () => {
    const e = byKind('paved_area');
    const prims = planPrimitives(e);
    if (prims[0]?.type !== 'polygon' || e.geometry.type !== 'polygon') throw new Error('shape');
    expect(prims[0].points[0]).not.toBe(e.geometry.points[0]);
  });
});

describe('site layout design folder', () => {
  it('imports only zod, its own files, the crypto-free canonical JSON, the site layout rules and their schema', () => {
    const dir = new URL('../../site-layout-design/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(10);
    for (const file of files) {
      const src = readFileSync(new URL(file, dir), 'utf8');
      const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
      for (const i of imports) {
        expect(
          i === 'zod' ||
            i === '../canonical-json.js' ||
            i === '../site-layout.js' ||
            i === '../site-layout-schema.js' ||
            /^\.\/[a-z-]+\.js$/.test(i ?? ''),
          `${file} imports ${String(i)}`,
        ).toBe(true);
      }
    }
    // The settings schema the design reuses loads in the browser too: zod and the layout rules only.
    const schema = readFileSync(new URL('../../site-layout-schema.ts', import.meta.url), 'utf8');
    for (const m of schema.matchAll(/from '([^']+)'/g)) {
      expect(['zod', './site-layout.js']).toContain(m[1]);
    }
  });
});
