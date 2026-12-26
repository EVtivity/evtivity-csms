// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The light of the 3D site layout: one sun and an outdoor sky. The sky lights
// the shaded sides and is what paint, glass and steel reflect (a prefiltered
// environment made in code, no file); a painted sky stands behind the site
// above the horizon. The 3D view and the charger pictures share it.
//
// The levels are set so a white panel in the sun stays below white: the sun
// gives about three times the light of the sky (derived from clear sky
// daylight, about 100,000 lux in the sun against 10,000 to 25,000 lux in open
// shade, softened so the shaded side of a charger stays readable).

import * as THREE from 'three';
import { OWN_SHADER } from './site-layout-surface';

const STATE_LIGHT = 'state-light';

/** From the site to the sun. */
export const SUN_DIRECTION = [-14, 26, 18] as const;

export const DAYLIGHT = {
  light: { sun: 3.15, sky: 1.5, exposure: 1 },
  /** The dark theme: a dim evening of the same directions. */
  dark: { sun: 2.2, sky: 0.75, exposure: 1 },
} as const;

/** The painted sky over the horizon haze. */
const SKY = {
  light: { low: '#e3eef5', high: '#5f9ad6', cloud: 0.85 },
  dark: { low: '#3d4a58', high: '#141c28', cloud: 0.06 },
} as const;

const SKY_LIGHT_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}
`;

// What the environment holds: a clear sky, bright round the sun and pale at the
// horizon, soft clouds, a dark tree line and the lit ground below.
const SKY_LIGHT_FRAGMENT = /* glsl */ `
varying vec3 vDir;
uniform vec3 uSun;
float cloud( vec2 p ) {
  return sin( p.x * 1.7 + sin( p.y * 2.3 ) ) * sin( p.y * 1.9 + sin( p.x * 1.3 + 1.0 ) );
}
void main() {
  vec3 d = normalize( vDir );
  float e = d.y;
  vec3 sky = mix( vec3( 0.92, 0.96, 1.0 ), vec3( 0.42, 0.54, 0.72 ), pow( clamp( e, 0.0, 1.0 ), 0.5 ) );
  vec2 c = d.xz / ( e + 0.25 );
  sky = mix( sky, vec3( 1.15 ), 0.55 * smoothstep( 0.25, 0.85, cloud( c * 1.6 ) ) * smoothstep( 0.05, 0.3, e ) );
  float s = max( dot( d, uSun ), 0.0 );
  sky += vec3( 1.0, 0.93, 0.82 ) * ( pow( s, 6.0 ) * 0.35 + pow( s, 90.0 ) * 5.0 );
  vec3 land = vec3( 0.33, 0.33, 0.30 ) * ( 0.75 + 0.25 * smoothstep( 0.0, -0.6, e ) );
  float rim = 0.05 + 0.025 * sin( atan( d.z, d.x ) * 9.0 ) + 0.012 * sin( atan( d.z, d.x ) * 31.0 );
  vec3 tree = vec3( 0.15, 0.18, 0.14 );
  vec3 color = e > rim ? sky : e > -0.02 ? tree : mix( tree, land, smoothstep( -0.02, -0.12, e ) );
  gl_FragColor = vec4( color, 1.0 );
}
`;

const SKY_VERTEX = /* glsl */ `
uniform mat4 uRay;
varying vec3 vRay;
void main() {
  vec4 far = uRay * vec4( position.xy, 1.0, 1.0 );
  vRay = far.xyz;
  gl_Position = vec4( position.xy, 1.0, 1.0 );
}
`;

const SKY_FRAGMENT = /* glsl */ `
uniform vec3 uHaze;
uniform vec3 uLow;
uniform vec3 uHigh;
uniform float uCloud;
varying vec3 vRay;
float cell( vec2 p ) {
  return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
}
float soft( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( cell( i ), cell( i + vec2( 1.0, 0.0 ) ), f.x ),
    mix( cell( i + vec2( 0.0, 1.0 ) ), cell( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
void main() {
  vec3 ray = normalize( vRay );
  float e = ray.y;
  vec3 color = mix( uLow, uHigh, pow( clamp( ( e - 0.02 ) * 1.6, 0.0, 1.0 ), 0.6 ) );
  if ( e > 0.03 ) {
    // A few fair weather clouds on a flat layer overhead, thinning out at the horizon.
    vec2 p = ray.xz / ( e + 0.16 ) * 1.5;
    float n = soft( p ) * 0.55 + soft( p * 2.3 + 7.0 ) * 0.28 + soft( p * 5.1 + 3.0 ) * 0.17;
    color = mix( color, vec3( 1.0 ), uCloud * smoothstep( 0.52, 0.78, n ) * smoothstep( 0.03, 0.2, e ) );
  }
  color = mix( uHaze, color, smoothstep( -0.002, 0.022, e ) );
  gl_FragColor = vec4( color, 1.0 );
  #include <colorspace_fragment>
}
`;

/** The sky as an environment for reflections and shade, prefiltered once. */
function skyEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  const geometry = new THREE.SphereGeometry(10, 48, 32);
  const material = new THREE.ShaderMaterial({
    vertexShader: SKY_LIGHT_VERTEX,
    fragmentShader: SKY_LIGHT_FRAGMENT,
    uniforms: { uSun: { value: new THREE.Vector3(...SUN_DIRECTION).normalize() } },
    side: THREE.BackSide,
    depthWrite: false,
  });
  scene.add(new THREE.Mesh(geometry, material));
  const pmrem = new THREE.PMREMGenerator(renderer);
  const texture = pmrem.fromScene(scene, 0, 0.1, 100).texture;
  pmrem.dispose();
  geometry.dispose();
  material.dispose();
  return texture;
}

export interface Daylight {
  sun: THREE.DirectionalLight;
  /** Sets the light levels and the sky of the light or dark theme. */
  setTheme: (dark: boolean, haze: string) => void;
  dispose: () => void;
}

/**
 * Lights `scene`: tone mapping, sun and sky environment. `painted` adds the
 * sky behind the site: it fills what the ground and its haze leave open, and
 * nothing in a view from above.
 *
 * The tone curve is the neutral one of Khronos: colors below 0.8 come out as
 * they are, so plate colors keep their hue, and only highlights are rolled
 * off. Status lights, screens, labels, signs and overlays set `toneMapped`
 * false and draw their exact color.
 */
export function createDaylight(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  painted: boolean,
): Daylight {
  renderer.toneMapping = THREE.NeutralToneMapping;
  const environment = skyEnvironment(renderer);
  scene.environment = environment;
  const sun = new THREE.DirectionalLight('#fff4e2', DAYLIGHT.light.sun);
  sun.position.set(...SUN_DIRECTION);
  scene.add(sun);

  const uniforms = {
    uRay: { value: new THREE.Matrix4() },
    uHaze: { value: new THREE.Color() },
    uLow: { value: new THREE.Color() },
    uHigh: { value: new THREE.Color() },
    uCloud: { value: 0 },
  };
  const triangle = new THREE.BufferGeometry();
  triangle.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
  );
  const paint = new THREE.ShaderMaterial({
    vertexShader: SKY_VERTEX,
    fragmentShader: SKY_FRAGMENT,
    uniforms,
    depthWrite: false,
    toneMapped: false,
    fog: false,
  });
  if (painted) {
    const sky = new THREE.Mesh(triangle, paint);
    sky.name = 'sky';
    sky.frustumCulled = false;
    // After the models and the ground: only the pixels they leave open.
    sky.renderOrder = 2;
    sky.raycast = () => undefined;
    sky.onBeforeRender = (_renderer, _scene, camera) => {
      // Screen to world direction: the camera's turn without its position. A
      // parallel camera looks one way everywhere: straight along its axis.
      const ray = uniforms.uRay.value;
      if (camera instanceof THREE.OrthographicCamera) {
        ray.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, 0, 0, 0, 1);
      } else {
        ray.copy(camera.projectionMatrixInverse);
      }
      ray.premultiply(new THREE.Matrix4().extractRotation(camera.matrixWorld));
    };
    scene.add(sky);
  }

  return {
    sun,
    setTheme(dark, haze) {
      const level = dark ? DAYLIGHT.dark : DAYLIGHT.light;
      const sky = dark ? SKY.dark : SKY.light;
      renderer.toneMappingExposure = level.exposure;
      scene.environmentIntensity = level.sky;
      sun.intensity = level.sun;
      uniforms.uHaze.value.set(haze);
      uniforms.uLow.value.set(sky.low);
      uniforms.uHigh.value.set(sky.high);
      uniforms.uCloud.value = sky.cloud;
    },
    dispose() {
      environment.dispose();
      triangle.dispose();
      paint.dispose();
    },
  };
}

/**
 * The material of a light that shows a state (a charger's status light, an EVSE
 * plate's light, a reader's LED): it draws exactly its color, the color of the
 * legend, the marker and the 2D view, in sun and shade and in both themes: its
 * own light alone, no reflection, no tone curve. `level` 1 is lit; the live
 * animations change it (`emissiveIntensity`). 0 is a light that is off (an
 * offline station): its colored lens, unlit.
 */
export function stateLight(color: string, level = 1): THREE.MeshStandardMaterial {
  if (level === 0) {
    return new THREE.MeshStandardMaterial({ color, emissiveIntensity: 0, roughness: 0.4 });
  }
  const material = new THREE.MeshStandardMaterial({
    color: '#000000',
    emissive: color,
    emissiveIntensity: level,
    roughness: 1,
    metalness: 0,
    toneMapped: false,
  });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      'outgoingLight = totalEmissiveRadiance;\n#include <opaque_fragment>',
    );
  };
  material.customProgramCacheKey = () => STATE_LIGHT;
  material.userData[OWN_SHADER] = STATE_LIGHT;
  return material;
}
