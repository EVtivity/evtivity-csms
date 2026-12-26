// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildIdleChargerModel, type IdleChargerModel } from '../site-layout-scene-charger-model';
import { regionProfile } from '../regions';
import { DC_HOLSTER } from '../regions/generic/site-layout-model-dc-dispenser';

const MODELS: IdleChargerModel[] = [
  'dc-dispenser',
  'ac-pedestal',
  'ac-pedestal-dual',
  'curb-post',
  'wall-box',
  'split-satellite',
  'bus-dispenser',
  'mcs-dispenser',
  'pantograph',
];

const HANGER_MODELS: IdleChargerModel[] = [
  'dc-dispenser',
  'ac-pedestal',
  'ac-pedestal-dual',
  'curb-post',
  'wall-box',
  'split-satellite',
];

function models(g: THREE.Object3D): string[] {
  const out: string[] = [];
  g.traverse((o) => {
    const m: unknown = o.userData['model'];
    if (typeof m === 'string') out.push(m);
  });
  return out;
}

describe('idle charger model', () => {
  it('builds every model with its body, holsters and idle cables, and frees it all', () => {
    for (const model of MODELS) {
      const built = buildIdleChargerModel(model, { plateColor: '#336699', dark: false });
      const b = new THREE.Box3().setFromObject(built.group);
      expect(b.isEmpty(), model).toBe(false);
      expect(b.max.y, model).toBeGreaterThan(1);
      const names = models(built.group);
      // The standard chargers loop their idle cables over a J hook, the MCS dispenser over its arm.
      if (model === 'mcs-dispenser') expect(names, model).toContain('mcs-arm');
      if (HANGER_MODELS.includes(model)) expect(names, model).toContain('cable-hook');
      // The plate color is the operator's own.
      let plate = false;
      built.group.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          const mats: THREE.Material[] = Array.isArray(o.material) ? o.material : [o.material];
          for (const mat of mats) {
            if (mat instanceof THREE.MeshStandardMaterial && mat.color.getHexString() === '336699')
              plate = true;
          }
        }
      });
      expect(plate, model).toBe(true);
      expect(() => built.dispose(), model).not.toThrow();
    }
  });

  it('leaves out the pad, signs, bollards, logo and glow', () => {
    const built = buildIdleChargerModel('dc-dispenser', { plateColor: '#336699', dark: true });
    const names = models(built.group);
    expect(names.filter((n) => /bollard|sign|logo|wheel-stop/.test(n))).toEqual([]);
    let additive = 0;
    built.group.traverse((o) => {
      if (o instanceof THREE.Mesh && !Array.isArray(o.material)) {
        if (o.material.blending === THREE.AdditiveBlending) additive += 1;
      }
    });
    expect(additive).toBe(0);
    built.dispose();
  });

  it('draws the charger of the site region: German sockets, labels, Eichrecht and price displays', () => {
    const de = (model: IdleChargerModel): string[] => {
      const built = buildIdleChargerModel(model, {
        plateColor: '#336699',
        dark: false,
        region: 'de',
      });
      const names = models(built.group);
      built.dispose();
      return names;
    };
    // AC: the socket pedestal at a lot and a curb, the socket wall box on a facade, no hook.
    for (const model of ['ac-pedestal', 'ac-pedestal-dual', 'curb-post'] as const) {
      expect(de(model), model).toContain('ac-socket-pedestal');
      expect(de(model), model).not.toContain('cable-hook');
    }
    for (const model of ['wall-box', 'wall-box-dual'] as const) {
      expect(de(model), model).toContain('ac-socket-wall-box');
      expect(de(model), model).not.toContain('cable-hook');
    }
    // Every German charger an Eichrecht display per EVSE; the standard chargers their EN 17186 labels.
    for (const model of MODELS) {
      expect(de(model), model).toContain('eichrecht-display');
      if (HANGER_MODELS.includes(model)) expect(de(model), model).toContain('en17186-label');
    }
    // The AFIR price display on the DC dispenser and the split satellite (no power reported: the class).
    expect(de('dc-dispenser')).toContain('price-display');
    expect(de('split-satellite')).toContain('price-display');
    // A US site keeps today's chargers.
    const us = models(
      buildIdleChargerModel('ac-pedestal', { plateColor: '#336699', dark: false }).group,
    );
    expect(us).toContain('ac-pedestal');
    expect(us.filter((n) => /socket|eichrecht|en17186|price/.test(n))).toEqual([]);
  });

  it('hangs the German DC holsters at the top of the reach range, 5 cm under the US ones', () => {
    const handleYs = (region: 'us' | 'de'): number[] => {
      const built = buildIdleChargerModel('dc-dispenser', {
        plateColor: '#336699',
        dark: false,
        region,
      });
      const ys: number[] = [];
      built.group.updateMatrixWorld(true);
      built.group.traverse((o) => {
        if (typeof o.userData['connector'] === 'string') ys.push(o.position.y);
      });
      built.dispose();
      return ys.sort();
    };
    const us = handleYs('us');
    const de = handleYs('de');
    expect(us.length).toBeGreaterThan(0);
    expect(de).toHaveLength(us.length);
    de.forEach((y, i) => {
      expect(y - (us[i] ?? 0)).toBeCloseTo(regionProfile('de').dcHolsterYM - DC_HOLSTER.y, 9);
    });
    expect(regionProfile('de').dcHolsterYM).toBe(1.05);
  });

  it('hangs the German split satellite holsters at 1.05 m, the US ones at 1.12 m', () => {
    const handleYs = (region: 'us' | 'de'): number[] => {
      const built = buildIdleChargerModel('split-satellite', {
        plateColor: '#336699',
        dark: false,
        region,
      });
      const ys: number[] = [];
      built.group.traverse((o) => {
        if (typeof o.userData['connector'] === 'string')
          ys.push(o.getWorldPosition(new THREE.Vector3()).y);
      });
      built.dispose();
      return ys.sort();
    };
    const us = handleYs('us');
    const de = handleYs('de');
    expect(us.length).toBeGreaterThan(0);
    de.forEach((y, i) => {
      expect(y - (us[i] ?? 0)).toBeCloseTo(
        regionProfile('de').satelliteHolsterYM - regionProfile('us').satelliteHolsterYM,
        9,
      );
    });
    expect(regionProfile('us').satelliteHolsterYM).toBe(1.12);
  });
});
