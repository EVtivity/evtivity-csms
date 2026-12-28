// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What the 3D scene draws for one designed floor: the stations and the
// equipment where the floor has them, its drawn elements, and the station and
// Local Controller styles. The designer and the read-only viewer share it, so
// both draw a saved design the same way.

import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import type { PlacedLayoutSettings } from '@evtivity/lib/site-layout';
import {
  KINDS,
  type DesignDraft,
  type DesignFloor,
  type Layer,
} from '@evtivity/lib/site-layout-design';
import type { LayoutStation } from '../StationCard';
import type { StationPose } from '../site-layout-placement';
import type { SceneController } from '../site-layout-scene-types';
import { lotDimensions } from '../regions';
import { holdsOf, homeFloorOf } from './floor-contents';
import { stationsOn, withSiteChanges } from './site-changes';
import {
  DEFAULT_CONTROLLER_STYLE,
  useComponentStyles,
  type ComponentStyles,
  type DesignerController,
} from './use-component-styles';
import {
  layoutForType,
  type HeldDesign,
  type TypeLayout,
} from '@evtivity/lib/site-layout-generate';
import { isDesignerSiteType, type DesignerSiteType } from '@evtivity/lib/site-layout-design';
import type { DesignerSite } from './designer-site';

const NO_CONTROLLERS: readonly DesignerController[] = [];
const NO_HIDDEN_LAYERS: ReadonlySet<Layer> = new Set();

/** The chargers whose EVSEs park in an accessible space, by view id, with the side of its aisle. */
export function accessibleHoldersOf(
  floors: readonly DesignFloor[],
): Array<[string, 'left' | 'right']> {
  return floors.flatMap((f) => {
    const aisles = new Map(
      f.elements.flatMap((e) =>
        e.kind === 'accessible_space' ? [[e.id, e.aisleSide] as const] : [],
      ),
    );
    return f.evseSpaces.flatMap((s): Array<[string, 'left' | 'right']> => {
      const side = aisles.get(s.spaceId);
      return side == null ? [] : [[s.stationId, side]];
    });
  });
}

/** The site type and its drawing of the site: the draft's type, else the site's own. */
export function useTypeLayout(
  site: DesignerSite,
  draft: DesignDraft | null,
): { siteType: DesignerSiteType; layout: TypeLayout; held: HeldDesign | undefined } {
  const siteType: DesignerSiteType = isDesignerSiteType(draft?.siteType)
    ? draft.siteType
    : site.ownType;
  const design = draft?.settings;
  // What a saved design has settled, compared by value: an edit elsewhere redraws nothing.
  const settled = useMemo(
    () =>
      draft == null || (draft.baseRevision ?? 0) === 0
        ? null
        : JSON.stringify([[...stationsOn(draft.floors)], accessibleHoldersOf(draft.floors)]),
    [draft],
  );
  const held = useMemo((): HeldDesign | undefined => {
    if (settled == null) return undefined;
    const [stations, accessible] = JSON.parse(settled) as [
      string[],
      Array<[string, 'left' | 'right']>,
    ];
    return { stations: new Set(stations), accessible: new Map(accessible) };
  }, [settled]);
  const layout = useMemo(
    () => layoutForType(site, siteType, design, held),
    [site, siteType, design, held],
  );
  return { siteType, layout, held };
}

/**
 * The drawing of the site by a design: its site type, the generated layout of
 * that type, and the design with the chargers of the site as it is now
 * (`withSiteChanges`). The same design object while the station list does not
 * change, so a live status update redraws nothing by itself.
 */
export function useSiteDesign(
  site: DesignerSite,
  stored: DesignDraft | null,
): {
  siteType: DesignerSiteType;
  layout: TypeLayout;
  held: HeldDesign | undefined;
  draft: DesignDraft | null;
} {
  const { siteType, layout, held } = useTypeLayout(site, stored);
  const changed = useMemo(() => {
    if (stored == null) return null;
    const floors = withSiteChanges(
      stored.floors,
      layout,
      site.stations,
      lotDimensions(site.region),
      site.equipmentHidden,
    );
    // Compared by value: every live update makes the same floors again.
    return floors === stored.floors ? null : JSON.stringify(floors);
  }, [stored, layout, site.stations, site.region, site.equipmentHidden]);
  const draft = useMemo(
    () =>
      stored == null || changed == null
        ? stored
        : { ...stored, floors: JSON.parse(changed) as DesignFloor[] },
    [stored, changed],
  );
  return { siteType, layout, held, draft };
}

/** The station and Local Controller styles of the draft, and the controllers as the scene takes them. */
export function useSceneStyles(
  site: DesignerSite,
  layout: TypeLayout,
  draft: DesignDraft | null,
  t: TFunction,
): {
  styles: ComponentStyles;
  sceneControllers: readonly SceneController[];
} {
  const siteControllers = site.controllers ?? NO_CONTROLLERS;
  const styles = useComponentStyles(layout.stations, layout.settings, siteControllers, draft, t);
  const sceneControllers = useMemo(
    (): SceneController[] =>
      siteControllers.map((c) => ({
        id: c.id,
        style: styles.controllerStyles.get(c.id) ?? DEFAULT_CONTROLLER_STYLE,
      })),
    [siteControllers, styles.controllerStyles],
  );
  return { styles, sceneControllers };
}

/** The switchboards and panelboards the floor moved, by panel id (an unmoved one is not in it). */
export function floorPanelPoints(floor: DesignFloor | null): Map<string, { x: number; z: number }> {
  return new Map(
    (floor?.equipment ?? []).filter((q) => q.kind === 'panel').map((q) => [q.refId, q.at]),
  );
}

/** Where the floor has each charger, by its view id. */
export function floorStationPoses(floor: DesignFloor | null): Map<string, StationPose> {
  return new Map(
    (floor?.equipment ?? [])
      .filter((q) => q.kind === 'station')
      .map((q) => [q.refId, { x: q.at.x, z: q.at.z, angleDeg: q.angleDeg }]),
  );
}

export interface DesignedScene {
  settings: PlacedLayoutSettings;
  stations: LayoutStation[];
  /** The floor's place of each charger (`SiteLayout3D` `stationPoses`). */
  stationPoses: ReadonlyMap<string, StationPose>;
  /** The floor of the power equipment: its panels, their links and the Local Controllers stand there only. */
  home: boolean;
  designed: {
    elements: DesignFloor['elements'];
    allElements: DesignFloor['elements'];
    /** The floor's EVSE spaces and their stations: the stall each charger serves. */
    chargingSpaces: { spaceId: string; stationId: string }[];
    turns: Record<string, number>;
  };
}

/** The scene input of one floor: the equipment and stations it holds where it has them, its elements. */
export function useDesignedScene(
  layout: TypeLayout,
  floor: DesignFloor | null,
  floors: readonly DesignFloor[],
  hidden: ReadonlySet<Layer> = NO_HIDDEN_LAYERS,
): DesignedScene {
  // Each charger and each piece of equipment stands on one floor.
  const holds = useMemo(() => (floor == null ? null : holdsOf(floors, floor)), [floors, floor]);
  // Equipment positions of the floor on the scene's settings (transformers and energy assets move).
  const settings = useMemo((): PlacedLayoutSettings => {
    const base = layout.settings;
    if (floor == null || holds == null) return base;
    const at = new Map(floor.equipment.map((q) => [q.refId, q]));
    return {
      ...base,
      transformers: base.transformers.flatMap((tr) => {
        if (!holds('transformer', tr.id)) return [];
        const q = at.get(tr.id);
        return [q == null ? tr : { ...tr, x: q.at.x, z: q.at.z }];
      }),
      energyAssets: base.energyAssets.flatMap((a) => {
        if (!holds(a.type === 'battery' ? 'battery' : 'solar_canopy', a.id)) return [];
        const q = at.get(a.id);
        if (q == null) return [a];
        if (a.type === 'battery') return [{ ...a, x: q.at.x, z: q.at.z }];
        return [
          a.x != null ? { ...a, x: q.at.x, z: q.at.z, rotationDeg: (q.angleDeg + 360) % 360 } : a,
        ];
      }),
    };
  }, [floor, holds, layout.settings]);

  // The stations of the floor (a template's floors each hold their own).
  const stations = useMemo((): LayoutStation[] => {
    if (floor == null || holds == null) return layout.stations;
    const held = layout.stations.filter((s) => holds('station', s.id));
    if (!layout.freeStations) return held;
    // Each charger where the floor has it: moved and turned with its spaces.
    const at = new Map(
      floor.equipment.filter((q) => q.kind === 'station').map((q) => [q.refId, q]),
    );
    return held.flatMap((s) => {
      const q = at.get(s.id);
      if (q == null || s.freePosition == null) return [s];
      return [
        {
          ...s,
          freePosition: {
            ...s.freePosition,
            x: q.at.x,
            z: q.at.z,
            rotationDeg: ((q.angleDeg % 360) + 360) % 360,
          },
        },
      ];
    });
  }, [layout, floor, holds]);
  // Matched by the view id: on a new site type a station with units moves as one (above).
  const stationPoses = useMemo(() => floorStationPoses(floor), [floor]);
  const home = floor != null && homeFloorOf(floors)?.id === floor.id;

  const designed = useMemo(
    () => ({
      elements: floor == null ? [] : floor.elements.filter((e) => !hidden.has(KINDS[e.kind].layer)),
      allElements: floor?.elements ?? [],
      chargingSpaces: (floor?.evseSpaces ?? []).map((s) => ({
        spaceId: s.spaceId,
        stationId: s.stationId,
      })),
      // Transformers turned on this floor (links stay where they are).
      turns: Object.fromEntries(
        (floor?.equipment ?? [])
          .filter((q) => q.kind === 'transformer' && q.angleDeg !== 0)
          .map((q) => [q.refId, q.angleDeg]),
      ),
    }),
    [floor, hidden],
  );

  return { settings, stations, stationPoses, home, designed };
}
