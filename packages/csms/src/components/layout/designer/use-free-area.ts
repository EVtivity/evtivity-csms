// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The part of the stage the toolbar, the panel at the left and the bars at the
// bottom leave free. Fit to View and every look at an item use it, so nothing
// they frame lies behind a panel. A panel says which edge it takes with
// `data-stage-edge`.

import { useCallback, useEffect, type RefObject } from 'react';
import type { StageInsets } from '../site-layout-scene-camera';
import type { SiteScene } from '../site-layout-scene-types';

type Edge = keyof StageInsets;
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** What boxes at the edges of `stage` cover, in px from each edge. */
export function insetsOf(stage: Box, covers: ReadonlyArray<{ edge: Edge; box: Box }>): StageInsets {
  const out: StageInsets = { left: 0, top: 0, right: 0, bottom: 0 };
  for (const { edge, box } of covers) {
    if (box.right <= box.left || box.bottom <= box.top) continue;
    const depth = {
      left: box.right - stage.left,
      right: stage.right - box.left,
      top: box.bottom - stage.top,
      bottom: stage.bottom - box.top,
    }[edge];
    out[edge] = Math.max(out[edge], depth);
  }
  return out;
}

/** What the panels over the stage cover, in px from each edge. */
function coveredOf(stage: HTMLElement): StageInsets {
  const covers = [...stage.querySelectorAll<HTMLElement>('[data-stage-edge]')].map((el) => ({
    edge: el.dataset['stageEdge'] as Edge,
    box: el.getBoundingClientRect(),
  }));
  return insetsOf(stage.getBoundingClientRect(), covers);
}

/** The least space a bar or menu keeps from the panels and the stage's sides, in px. */
const EDGE_PX = 8;

/** The part of the stage round `el` that no panel covers and the window shows, in px of the window. */
export function freeBoxRound(el: HTMLElement): Box | null {
  const stage = el.closest<HTMLElement>('[data-designer-stage]');
  if (stage == null) return null;
  const box = stage.getBoundingClientRect();
  const covered = coveredOf(stage);
  return {
    left: Math.max(0, box.left + covered.left) + EDGE_PX,
    top: Math.max(0, box.top + covered.top) + EDGE_PX,
    right: Math.min(window.innerWidth, box.right - covered.right) - EDGE_PX,
    bottom: Math.min(window.innerHeight, box.bottom - covered.bottom) - EDGE_PX,
  };
}

/**
 * The middle of what no panel covers, where a new item goes: its handles and measurements then
 * lie on the drawing. The middle of the whole stage when the panels leave nothing free.
 */
export function freeMiddle(stage: HTMLElement): { clientX: number; clientY: number } {
  const free = freeBoxRound(stage);
  const box =
    free != null && free.right > free.left && free.bottom > free.top
      ? free
      : stage.getBoundingClientRect();
  return { clientX: (box.left + box.right) / 2, clientY: (box.top + box.bottom) / 2 };
}

/**
 * Tells the scene the free area now and whenever a panel opens, folds or
 * changes its size; `measure` does so at once (a new scene, before its first fit).
 */
export function useFreeArea(
  stageRef: RefObject<HTMLElement | null>,
  sceneRef: RefObject<SiteScene | null>,
  /** Changes when a panel comes or goes. */
  panels: string,
): { measure: () => void } {
  const measure = useCallback(() => {
    const stage = stageRef.current;
    const scene = sceneRef.current;
    if (stage == null || scene == null) return;
    scene.setFreeArea(coveredOf(stage));
  }, [stageRef, sceneRef]);
  useEffect(() => {
    const stage = stageRef.current;
    if (stage == null) return undefined;
    measure();
    if (typeof ResizeObserver !== 'function') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    for (const el of stage.querySelectorAll('[data-stage-edge]')) observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [stageRef, measure, panels]);
  return { measure };
}
