// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DAYLIGHT, stateLight } from '../site-layout-daylight';
import {
  OWN_SHADER,
  SURFACE_LOOKS,
  TOUCH_SURFACE_PX,
  applySurface,
  cloneMaterial,
  drawBehindModels,
  leafShadow,
  surfacePixels,
  surfaceSize,
  surfaceTexture,
} from '../site-layout-surface';

describe('surface textures', () => {
  it.each(SURFACE_LOOKS)('%s keeps the brightness of its color on average', (look) => {
    const px = surfacePixels(look);
    let sum = 0;
    let slopeX = 0;
    let slopeY = 0;
    const n = px.length / 4;
    for (let i = 0; i < n; i += 1) {
      sum += px[i * 4] ?? 0;
      slopeX += px[i * 4 + 1] ?? 0;
      slopeY += px[i * 4 + 2] ?? 0;
    }
    // 128 is unchanged (a few bright texels clip), and the relief leans to no side.
    expect(sum / n).toBeGreaterThan(121);
    expect(sum / n).toBeLessThan(130);
    expect(Math.abs(slopeX / n - 128)).toBeLessThan(3);
    // A lap of siding or shingles leans out to its butt edge, a step the byte range clips.
    if (look !== 'siding' && look !== 'shingle') expect(Math.abs(slopeY / n - 128)).toBeLessThan(3);
  });

  it('draws the same pixels every time and makes them once', () => {
    expect(surfacePixels('asphalt')).toBe(surfacePixels('asphalt'));
  });

  it.each(SURFACE_LOOKS)('%s is at most 256 px a side on a phone, just as bright', (look) => {
    const [w, h] = surfaceSize(look, true);
    expect(Math.max(w, h)).toBeLessThanOrEqual(TOUCH_SURFACE_PX);
    const px = surfacePixels(look, true);
    expect(px).toHaveLength(w * h * 4);
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += px[i] ?? 0;
    expect(sum / (w * h)).toBeGreaterThan(121);
    expect(sum / (w * h)).toBeLessThan(131);
    expect(surfaceTexture(look, true).image.width).toBe(w);
  });

  it('reads the texture at its real size and survives a copy', () => {
    const texture = surfaceTexture('brick');
    const m = new THREE.MeshStandardMaterial({ color: '#884433' });
    applySurface(m, 'brick', texture);
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    };
    const copy = cloneMaterial(m);
    copy.onBeforeCompile(shader as never, null as never);
    expect(copy.userData[OWN_SHADER]).toBe('brick');
    expect(copy.customProgramCacheKey()).toBe(m.customProgramCacheKey());
    expect(shader.fragmentShader).toContain('textureGrad( surfMap');
    expect(shader.uniforms['surfMap']?.value).toBe(texture);
    // Eight 8 in bricks across a tile.
    expect((shader.uniforms['surfScale']?.value as THREE.Vector2).x).toBeCloseTo(1 / 1.6256, 4);
    // Grain and pattern compile to one program each, whatever the look.
    const grass = new THREE.MeshStandardMaterial();
    const asphalt = new THREE.MeshStandardMaterial();
    applySurface(grass, 'grass', texture);
    applySurface(asphalt, 'asphalt', texture);
    expect(grass.customProgramCacheKey()).toBe(asphalt.customProgramCacheKey());
    expect(grass.customProgramCacheKey()).not.toBe(m.customProgramCacheKey());
  });
});

describe('ground and leaf shadow', () => {
  it('keeps the ground behind the models without a fixed depth in perspective', () => {
    const m = new THREE.MeshStandardMaterial();
    applySurface(m, 'grass', surfaceTexture('grass'));
    const plain = m.customProgramCacheKey();
    drawBehindModels(m);
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
    };
    m.onBeforeCompile(shader as never, null as never);
    // A depth per pixel would stop the GPU from skipping covered pixels.
    expect(shader.fragmentShader).not.toContain('<logdepthbuf_fragment>');
    // A fixed depth drops blocks of a plane that reaches behind the camera.
    const fixed = shader.vertexShader.split('\n').filter((l) => l.includes('gl_Position.z ='));
    expect(fixed).toHaveLength(1);
    expect(fixed[0]).toContain('! isPerspectiveMatrix( projectionMatrix )');
    expect(m.customProgramCacheKey()).not.toBe(plain);
  });

  it('lies deeper than the logarithmic depth of a model at every distance in view', () => {
    // The limits of the scene camera (site-layout-scene.ts).
    const [near, far] = [0.5, 2000];
    for (let w = near * 1.2; w < far; w *= 1.15) {
      const plane = (far * (w - near)) / (w * (far - near));
      expect(plane).toBeGreaterThan(Math.log2(1 + w) / Math.log2(1 + far));
    }
  });

  it('lets spots of sun through a crown, along the rays of the sun', () => {
    const m = leafShadow([1, 2, -1]);
    const shader = {
      vertexShader: THREE.ShaderLib.depth.vertexShader,
      fragmentShader: THREE.ShaderLib.depth.fragmentShader,
    };
    m.onBeforeCompile(shader as never, null as never);
    expect(shader.vertexShader).toContain('vLeafP = (');
    expect(shader.fragmentShader).toContain('vec2( 0.50000, -0.50000 )');
    expect(shader.fragmentShader).toMatch(/leafGap > [\d.]+ \) discard/);
  });
});

describe('daylight', () => {
  it('keeps the sun stronger than the sky, and the dark theme dimmer', () => {
    expect(DAYLIGHT.light.sun).toBeGreaterThan(DAYLIGHT.light.sky);
    expect(DAYLIGHT.dark.sun).toBeLessThan(DAYLIGHT.light.sun);
    expect(DAYLIGHT.dark.sky).toBeLessThan(DAYLIGHT.light.sky);
  });

  it('draws a state light in exactly its color, and an unlit one dark', () => {
    const lit = stateLight('#22c55e');
    expect(lit.emissive.getHexString()).toBe('22c55e');
    expect(lit).toMatchObject({ emissiveIntensity: 1, toneMapped: false });
    const shader = { fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    lit.onBeforeCompile(shader as never, null as never);
    expect(shader.fragmentShader).toContain('outgoingLight = totalEmissiveRadiance;');
    const off = stateLight('#6b7280', 0);
    expect(off.color.getHexString()).toBe('6b7280');
    expect(off.emissive.getHexString()).toBe('000000');
  });
});
