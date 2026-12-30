// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The real camera controls: what one finger, two fingers and the mouse do to the view.

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createPageScroll } from '../site-layout-page-scroll';

function stage() {
  const canvas = document.createElement('canvas');
  Object.defineProperty(canvas, 'clientHeight', { value: 360 });
  Object.assign(canvas, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() });
  document.body.append(canvas);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 2000);
  camera.position.set(0, 20, 40);
  const controls = new OrbitControls(camera, canvas);
  const pageScroll = createPageScroll(controls, canvas);
  const send = (type: string, pointerId: number, x: number, y: number, pointerType = 'touch') =>
    canvas.dispatchEvent(
      new PointerEvent(type, {
        pointerId,
        pointerType,
        clientX: x,
        clientY: y,
        button: 0,
        bubbles: true,
        cancelable: true,
      }),
    );
  /** Whether what happens in `act` moved the camera. */
  const moves = (act: () => void): boolean => {
    const before = camera.position.clone();
    act();
    return camera.position.distanceTo(before) > 0.01;
  };
  const oneFinger = () => {
    send('pointerdown', 1, 100, 200);
    send('pointermove', 1, 160, 120);
    send('pointerup', 1, 160, 120);
  };
  const twoFingers = (to: number) => () => {
    send('pointerdown', 1, 100, 200);
    send('pointerdown', 2, 200, 200);
    send('pointermove', 1, 100 + to, 200);
    send('pointermove', 2, 200 + to, 200);
    send('pointerup', 2, 200 + to, 200);
    // The finger that stays has the page again.
    send('pointermove', 1, 180, 100);
    send('pointerup', 1, 180, 100);
  };
  const mouse = () => {
    send('pointerdown', 3, 100, 200, 'mouse');
    send('pointermove', 3, 160, 200, 'mouse');
    send('pointerup', 3, 160, 200, 'mouse');
  };
  const touchIsTaken = (type: string, fingers: number): boolean => {
    const e = new Event(type, { cancelable: true, bubbles: true });
    Object.defineProperty(e, 'touches', { value: Array.from({ length: fingers }) });
    canvas.dispatchEvent(e);
    return e.defaultPrevented;
  };
  return { canvas, controls, pageScroll, moves, oneFinger, twoFingers, mouse, touchIsTaken };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('the drawing in a page that scrolls', () => {
  it('leaves one finger to the page and gives two fingers the view', () => {
    const s = stage();
    s.pageScroll.set(true);
    expect(s.canvas.style.touchAction).toBe('pan-x pan-y');
    expect(s.moves(s.oneFinger)).toBe(false);
    expect(s.moves(s.twoFingers(60))).toBe(true);
    for (const type of ['touchstart', 'touchmove']) {
      expect(s.touchIsTaken(type, 1)).toBe(false);
      expect(s.touchIsTaken(type, 2)).toBe(true);
    }
  });

  it('leaves the mouse as it is', () => {
    const s = stage();
    s.pageScroll.set(true);
    expect(s.moves(s.mouse)).toBe(true);
  });

  it('turns with one finger without it, and again after it ends', () => {
    const s = stage();
    const before = { ...s.controls.touches };
    expect(s.canvas.style.touchAction).toBe('none');
    expect(s.moves(s.oneFinger)).toBe(true);
    expect(s.touchIsTaken('touchmove', 2)).toBe(false);
    s.pageScroll.set(true);
    s.pageScroll.set(false);
    expect(s.canvas.style.touchAction).toBe('none');
    expect(s.controls.touches).toEqual(before);
    expect(s.moves(s.oneFinger)).toBe(true);
  });

  it('keeps what one finger does by choice when nothing changes', () => {
    const s = stage();
    s.controls.touches.ONE = THREE.TOUCH.PAN;
    s.pageScroll.set(false);
    expect(s.controls.touches.ONE).toBe(THREE.TOUCH.PAN);
  });

  it('listens no more once disposed', () => {
    const s = stage();
    s.pageScroll.set(true);
    s.pageScroll.dispose();
    expect(s.touchIsTaken('touchmove', 2)).toBe(false);
  });
});
