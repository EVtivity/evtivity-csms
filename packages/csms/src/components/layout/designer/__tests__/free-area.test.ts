// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Fit to View frames the site in what the panels leave free.

import { describe, expect, it } from 'vitest';
import { freeAreaOf } from '../../site-layout-scene-camera';
import { freeMiddle, insetsOf } from '../use-free-area';

const box = (left: number, top: number, right: number, bottom: number) => ({
  left,
  top,
  right,
  bottom,
});

describe('the free area of the stage', () => {
  it('leaves out the panels at its edges', () => {
    const stage = box(100, 50, 1100, 650);
    const insets = insetsOf(stage, [
      { edge: 'left', box: box(112, 150, 380, 500) },
      { edge: 'top', box: box(112, 62, 1088, 130) },
      { edge: 'bottom', box: box(112, 590, 1088, 638) },
      { edge: 'right', box: box(0, 0, 0, 0) },
    ]);
    expect(insets).toEqual({ left: 280, top: 80, right: 0, bottom: 60 });
    expect(freeAreaOf({ width: 1000, height: 600 }, insets)).toEqual({
      width: 720,
      height: 460,
      shiftX: 140,
      shiftY: 10,
    });
  });

  it('keeps a part of a small stage, however much covers it', () => {
    const free = freeAreaOf(
      { width: 300, height: 400 },
      { left: 280, top: 0, right: 100, bottom: 0 },
    );
    expect(free.width).toBeCloseTo(120);
    expect(free.height).toBe(400);
  });

  /** A stage of the window with panels at its edges, each with its box on the screen. */
  function stageWith(at: DOMRect, panels: [edge: string, box: DOMRect][]): HTMLElement {
    const stage = document.createElement('div');
    stage.dataset['designerStage'] = '';
    stage.getBoundingClientRect = () => at;
    for (const [edge, rect] of panels) {
      const panel = document.createElement('div');
      panel.dataset['stageEdge'] = edge;
      panel.getBoundingClientRect = () => rect;
      stage.append(panel);
    }
    return stage;
  }

  it('puts a new item into the middle of what the panels leave, whatever is open', () => {
    Object.assign(window, { innerWidth: 1440, innerHeight: 900 });
    const stage = new DOMRect(280, 100, 1140, 700);
    const items: [string, DOMRect] = ['left', new DOMRect(292, 200, 300, 500)];
    const style: [string, DOMRect] = ['right', new DOMRect(1108, 200, 300, 500)];
    expect(freeMiddle(stageWith(stage, []))).toEqual({ clientX: 850, clientY: 450 });
    expect(freeMiddle(stageWith(stage, [items]))).toEqual({ clientX: 1006, clientY: 450 });
    expect(freeMiddle(stageWith(stage, [items, style]))).toEqual({ clientX: 850, clientY: 450 });
    // A window lower than the stage shows only its upper part.
    Object.assign(window, { innerWidth: 1280, innerHeight: 600 });
    expect(freeMiddle(stageWith(stage, [items]))).toEqual({ clientX: 936, clientY: 350 });
    // A phone whose drawer covers the whole stage: the middle of the stage.
    Object.assign(window, { innerWidth: 390, innerHeight: 700 });
    const phone = new DOMRect(40, 100, 310, 500);
    expect(freeMiddle(stageWith(phone, [['left', phone]]))).toEqual({ clientX: 195, clientY: 350 });
  });
});
