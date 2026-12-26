// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  EN17186_LABEL,
  createEn17186LabelKit,
  en17186Colors,
  en17186Hexagon,
  en17186Letter,
  holsterLabelMount,
} from '../site-layout-model-en17186-label';

describe('EN 17186 label model', () => {
  it('names each connector by its letter, none where the standard has none', () => {
    expect(en17186Letter('type1')).toBe('B');
    expect(en17186Letter('type2')).toBe('C');
    expect(en17186Letter('ccs2', 'low')).toBe('K');
    expect(en17186Letter('ccs2', 'high')).toBe('L');
    expect(en17186Letter('chademo', 'low')).toBe('M');
    expect(en17186Letter('chademo', 'high')).toBe('N');
    for (const kind of ['ccs1', 'nacs', 'mcs'] as const) expect(en17186Letter(kind)).toBeNull();
  });

  it('is a regular horizontal hexagon 30 mm across its points, a 3.2 pt outline', () => {
    const pts = en17186Hexagon();
    expect(pts).toHaveLength(6);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(0.03, 6);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(EN17186_LABEL.heightM, 6);
    // Points left and right: two corners on the x axis.
    expect(pts.filter((p) => Math.abs(p[1]) < 1e-9)).toHaveLength(2);
    // Regular: every side the same length.
    const sides = pts.map((p, i) => {
      const q = pts[(i + 1) % 6] ?? p;
      return Math.hypot(q[0] - p[0], q[1] - p[1]);
    });
    for (const s of sides) expect(s).toBeCloseTo(0.015, 6);
    expect(EN17186_LABEL.outlineM).toBeCloseTo(0.00113, 5);
    const b = new THREE.Box3().setFromObject(
      createEn17186LabelKit().build({ plate: new THREE.MeshBasicMaterial() }),
    );
    expect(b.max.x - b.min.x).toBeCloseTo(0.03, 4);
    expect(b.min.z).toBeCloseTo(0, 6);
  });

  it('colors a socket black on white and a vehicle connector white on black', () => {
    expect(en17186Colors('socket')).toEqual({ background: '#ffffff', ink: '#000000' });
    expect(en17186Colors('vehicle-connector')).toEqual({ background: '#000000', ink: '#ffffff' });
  });

  it('puts a holster label on the wall above the holster, facing out of the wall', () => {
    const m = holsterLabelMount(0.366, 1, 1.1, 0.2);
    expect(m.at).toEqual([0.366, 1.23, 0.2]);
    expect(m.turnY).toBeCloseTo(Math.PI / 2, 9);
    expect(holsterLabelMount(-0.366, -1, 1.1, 0.2, 0.11).at[1]).toBeCloseTo(1.21, 9);
  });
});
