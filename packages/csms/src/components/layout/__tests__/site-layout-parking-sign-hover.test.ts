// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  parkingSignAnchor,
  parkingSignHoverKey,
  parseParkingSignHoverKey,
  pickParkingSign,
} from '../site-layout-parking-sign-hover';

function stationWithSign(): { station: THREE.Group; sign: THREE.Group } {
  const station = new THREE.Group();
  const charger = new THREE.Mesh(
    new THREE.BoxGeometry(0.4, 1.5, 0.3),
    new THREE.MeshBasicMaterial(),
  );
  charger.position.set(0, 0.75, 0);
  const sign = new THREE.Group();
  const face = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.735), new THREE.MeshBasicMaterial());
  face.position.set(0, 2.37, 0);
  sign.add(face);
  sign.position.set(-1.1, 0, 0);
  sign.traverse((o) => {
    o.userData['parkingSign'] = true;
  });
  station.add(charger, sign);
  station.updateMatrixWorld(true);
  return { station, sign };
}

function rayAt(x: number, y: number): THREE.Raycaster {
  return new THREE.Raycaster(new THREE.Vector3(x, y, 10), new THREE.Vector3(0, 0, -1));
}

describe('German sign hover', () => {
  it('round-trips the sign hover key and ignores other keys', () => {
    expect(parseParkingSignHoverKey(parkingSignHoverKey('st-1'))).toBe('st-1');
    expect(parseParkingSignHoverKey('unit:st-1')).toBeNull();
    expect(parseParkingSignHoverKey('sign:')).toBeNull();
    expect(parseParkingSignHoverKey(null)).toBeNull();
  });

  it('names the sign under the pointer and points its label above the sign top', () => {
    const scene = {};
    const built = {};
    const { station } = stationWithSign();
    expect(pickParkingSign(scene, built, station, rayAt(-1.1, 2.4), 'st-1')).toBe('sign:st-1');
    const anchor = parkingSignAnchor(scene, built, 'st-1');
    expect(anchor?.x).toBeCloseTo(-1.1);
    expect(anchor?.y).toBeCloseTo(2.37 + 0.735 / 2 + 0.05);
    // A rebuild forgets the hovered sign.
    expect(parkingSignAnchor(scene, {}, 'st-1')).toBeNull();
  });

  it('gives no sign key over the charger or a station without a German sign', () => {
    const { station } = stationWithSign();
    expect(pickParkingSign({}, {}, station, rayAt(0, 1), 'st-1')).toBeNull();
    expect(pickParkingSign({}, {}, undefined, rayAt(-1.1, 2.4), 'st-1')).toBeNull();
  });

  it('sees through the invisible hit box of a merged station', () => {
    const { station } = stationWithSign();
    const hit = new THREE.Mesh(
      new THREE.BoxGeometry(4, 4, 1),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hit.position.set(0, 2, 1);
    station.add(hit);
    station.updateMatrixWorld(true);
    expect(pickParkingSign({}, {}, station, rayAt(-1.1, 2.4), 'st-1')).toBe('sign:st-1');
  });
});
