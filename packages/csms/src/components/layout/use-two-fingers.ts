// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The one place that decides that two fingers move the view. A second finger on
// the drawing cancels what the first one began, as the browser cancels a touch
// it takes over: every press and drag takes itself back on `pointercancel`. Then
// the canvas gets each finger that began elsewhere (on an item an editor holds,
// a handle, a marker), so the camera controls see both and pinch and pan.

import { useMemo, useRef } from 'react';

/** What lies on the drawing: the canvas, a marker and what an editor draws round an item. */
const DRAWING = 'canvas, [data-scene-marker], [data-canvas-part]';

interface Finger {
  target: Element;
  clientX: number;
  clientY: number;
}

export interface TwoFingers {
  /** Capture handler of a press on the stage: true when the press belongs to the view alone. */
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => boolean;
  /** Capture handlers of the stage beside it. */
  follow: {
    onPointerMoveCapture: (e: React.PointerEvent<HTMLElement>) => void;
    onPointerUpCapture: (e: React.PointerEvent<HTMLElement>) => void;
    onPointerCancelCapture: (e: React.PointerEvent<HTMLElement>) => void;
  };
}

export function useTwoFingers(): TwoFingers {
  const fingers = useRef(new Map<number, Finger>());
  const handing = useRef(false);
  return useMemo(() => {
    const send = (to: Element, type: string, pointerId: number, at: Finger): void => {
      handing.current = true;
      to.dispatchEvent(
        new PointerEvent(type, {
          pointerId,
          pointerType: 'touch',
          // Not a press of its own: nothing takes it for a tap.
          isPrimary: false,
          clientX: at.clientX,
          clientY: at.clientY,
          bubbles: true,
          cancelable: true,
        }),
      );
      handing.current = false;
    };
    const lift = (e: React.PointerEvent): void => {
      if (!handing.current) fingers.current.delete(e.pointerId);
    };
    return {
      onPointerDown: (e) => {
        if (handing.current) return true;
        if (e.pointerType !== 'touch') return false;
        // The first finger of a new touch starts the count again, so a lost release never sticks.
        if (e.isPrimary) fingers.current.clear();
        const target = e.target as Element;
        const canvas = e.currentTarget.querySelector('canvas');
        if (canvas == null || target.closest(DRAWING) == null) return false;
        const [first] = fingers.current;
        const own: Finger = { target, clientX: e.clientX, clientY: e.clientY };
        fingers.current.set(e.pointerId, own);
        if (first == null) return false;
        if (fingers.current.size === 2) {
          const [id, finger] = first;
          send(finger.target.isConnected ? finger.target : canvas, 'pointercancel', id, finger);
          send(canvas, 'pointerdown', id, finger);
        }
        if (target !== canvas) {
          e.stopPropagation();
          e.preventDefault();
          send(canvas, 'pointerdown', e.pointerId, own);
        }
        return true;
      },
      follow: {
        onPointerMoveCapture: (e) => {
          const finger = fingers.current.get(e.pointerId);
          if (finger == null) return;
          finger.clientX = e.clientX;
          finger.clientY = e.clientY;
        },
        onPointerUpCapture: lift,
        onPointerCancelCapture: lift,
      },
    };
  }, []);
}
