// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The switchboards and panelboards of the shown floor, and what a drag that is
// still running shows in the scene.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type DesignFloor,
  type PlacedEquipment,
  type Point,
} from '@evtivity/lib/site-layout-design';
import { floorPanelPoints } from './use-designed-scene';
import { itemsOf, withItems, type FloorItem } from './edit-ops';

/** A panel this close to its default place is not kept as moved, in meters. */
const PANEL_HOME_M = 0.01;
/** A live drag redraws the scene at most this often, in ms. */
const LIVE_PREVIEW_MS = 120;

export function useFloorPanels(
  floor: DesignFloor | null,
  commitFloor: (next: DesignFloor) => void,
) {
  // Switchboards and panelboards: where the scene puts them by default, and where
  // the draft moved them. A panel is kept in the draft only once it is moved, so
  // an unmoved one still follows its transformer.
  const [defaultPanels, setDefaultPanels] = useState<
    ReadonlyArray<{ id: string; name: string; x: number; z: number }>
  >([]);
  const onPanels = useCallback(
    (next: ReadonlyArray<{ id: string; name: string; x: number; z: number }>) => {
      setDefaultPanels((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    },
    [],
  );
  const panelPoints = useMemo(() => floorPanelPoints(floor), [floor]);
  const editFloor = useMemo((): DesignFloor | null => {
    if (floor == null) return null;
    const missing = defaultPanels.filter((p) => !panelPoints.has(p.id));
    if (missing.length === 0) return floor;
    return {
      ...floor,
      equipment: [
        ...floor.equipment,
        ...missing.map(
          (p): PlacedEquipment => ({
            id: `panel:${p.id}`,
            kind: 'panel',
            refId: p.id,
            at: { x: p.x, z: p.z },
            angleDeg: 0,
            readOnly: false,
            hidden: false,
          }),
        ),
      ],
    };
  }, [floor, defaultPanels, panelPoints]);
  /** An edit of the floor, keeping only the panels that stand away from their default place. */
  const commitEdited = (next: DesignFloor) => {
    const home = new Map(defaultPanels.map((p) => [p.id, p]));
    commitFloor({
      ...next,
      equipment: next.equipment.filter((q) => {
        if (q.kind !== 'panel') return true;
        const h = home.get(q.refId);
        return h == null || Math.hypot(q.at.x - h.x, q.at.z - h.z) > PANEL_HOME_M;
      }),
    });
  };

  return { defaultPanels, onPanels, panelPoints, editFloor, commitEdited };
}

/** The floor the scene draws while something is dragged, and where its panels stand. */
export function useLivePreview(
  floor: DesignFloor | null,
  preview: Readonly<Record<string, FloorItem>> | null,
  panelPoints: ReadonlyMap<string, Point>,
) {
  // A drag that moves equipment shows live in the scene, a few times a second,
  // so a transformer, its switchboards and the load management runs follow it.
  const [livePreview, setLivePreview] = useState<Readonly<Record<string, FloorItem>> | null>(null);
  const lastLive = useRef(0);
  // The newest drag position, and the redraw waiting for it (a new move never resets the wait).
  const pendingLive = useRef<Readonly<Record<string, FloorItem>> | null>(null);
  const liveTimer = useRef<number | null>(null);
  useEffect(() => {
    const p = preview;
    if (p == null || !Object.values(p).some((item) => item.type === 'equipment')) {
      pendingLive.current = null;
      if (liveTimer.current != null) window.clearTimeout(liveTimer.current);
      liveTimer.current = null;
      setLivePreview(null);
      return;
    }
    pendingLive.current = p;
    if (liveTimer.current != null) return;
    const wait = Math.max(0, lastLive.current + LIVE_PREVIEW_MS - performance.now());
    liveTimer.current = window.setTimeout(() => {
      liveTimer.current = null;
      lastLive.current = performance.now();
      setLivePreview(pendingLive.current);
    }, wait);
  }, [preview]);
  useEffect(
    () => () => {
      if (liveTimer.current != null) window.clearTimeout(liveTimer.current);
    },
    [],
  );
  // The floor the scene draws: the draft's, with a live drag's items in place.
  const shownFloor = useMemo((): DesignFloor | null => {
    if (floor == null || livePreview == null) return floor;
    const own = itemsOf(floor);
    const moved = Object.fromEntries(
      Object.entries(livePreview).filter(([id]) => Object.hasOwn(own, id)),
    );
    return withItems(floor, { ...own, ...moved });
  }, [floor, livePreview]);
  // Moved panels, a live drag's included (an unmoved panel is not in the draft).
  const scenePanelPoints = useMemo(() => {
    const out = new Map(panelPoints);
    for (const item of Object.values(livePreview ?? {})) {
      if (item.type === 'equipment' && item.equipment.kind === 'panel') {
        out.set(item.equipment.refId, item.equipment.at);
      }
    }
    return out;
  }, [panelPoints, livePreview]);
  return { shownFloor, scenePanelPoints };
}
