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
interface Box {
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
    const covers = [...stage.querySelectorAll<HTMLElement>('[data-stage-edge]')].map((el) => ({
      edge: el.dataset['stageEdge'] as Edge,
      box: el.getBoundingClientRect(),
    }));
    scene.setFreeArea(insetsOf(stage.getBoundingClientRect(), covers));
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
