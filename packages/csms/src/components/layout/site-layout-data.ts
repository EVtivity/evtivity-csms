// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The data a site layout view reads: the stations with their positions, the
// lot settings, the company logo and the load management state. The Layout
// tab (SiteLayout.tsx) edits it; the dashboard Site Layout widget only shows it
// (useSiteLayoutView). No three.js here, so the dashboard chunk stays small.

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  NO_POWER_EQUIPMENT,
  effectiveLayoutSettings,
  placePowerEquipment,
  layoutStationPlaces,
  positionToBay,
  type LayoutPowerEquipment,
  type PlacedLayoutSettings,
  type SiteLayoutSettings,
} from '@evtivity/lib/site-layout';
import {
  isCaliforniaSite,
  roadSignSet,
  siteRegion,
  type RoadSignSet,
  type SiteRegion,
} from '@evtivity/lib/site-region';
import { lotDimensions } from './regions';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import type { LayoutStation } from './StationCard';
import { layoutStationCountsOf } from './site-layout-free';
import type { HierarchyLinkNode } from './site-layout-links';
import { useSiteTerminals, type LayoutTerminal } from './layout-terminals';
import {
  LIVE_INSIGHT_STATUS_FILTER,
  useInsights,
  type AiInsightView,
} from '@/components/ai/insights/insight-api';
import { insightHeadline, insightPath } from '@/components/ai/insights/insight-display';

export interface LoadManagementStation {
  id: string;
  stationId: string;
  currentDrawKw: number;
  allocatedLimitKw: number | null;
  /** The station maximum with each unit held to its budget; absent from older replies. */
  stationMaxKw?: number | undefined;
  /** The parts of `stationMaxKw`: what the budget of each unit's box lets through; absent from older replies. */
  maxPowerParts?:
    | { units: ReadonlyArray<{ unitId: string; capKw: number | null }> }
    | null
    | undefined;
  /** The circuit it is on, null for none (load management does not limit it then); absent from older replies. */
  circuitId?: string | null | undefined;
  loadPriority: number;
  isOnline: boolean;
  hasActiveSession: boolean;
}

export interface LoadManagementResponse {
  config: {
    strategy: string;
    isEnabled: boolean;
  } | null;
  hierarchy: HierarchyLinkNode[];
  stations: LoadManagementStation[];
}

/** The company logo of the public branding, or null. */
export function useBrandingLogo(): string | null {
  const { data: branding } = useQuery({
    queryKey: ['branding'],
    queryFn: () => api.get<Record<string, string>>('/v1/portal/branding'),
  });
  return typeof branding?.['logo'] === 'string' && branding['logo'] !== ''
    ? branding['logo']
    : null;
}

export interface SiteLayoutView {
  stations: LayoutStation[];
  /** The effective settings with the site's power equipment at its positions. */
  settings: PlacedLayoutSettings;
  /** The stored layout settings (null: never saved). */
  stored: SiteLayoutSettings | null;
  terminals: Map<string, LayoutTerminal[]>;
  /** The site's panels and circuits, null without loadManagement:read (equipment shows either way). */
  hierarchy: HierarchyLinkNode[] | null;
  /** The site's transformers and energy assets (names and ratings). */
  equipment: LayoutPowerEquipment;
  /** The viewer may not read them (`loadManagement:read`). */
  equipmentHidden: boolean;
  /** Load management is on: the cable runs and the live power show only then. */
  loadManaged: boolean;
  logoUrl: string | null;
  /** The site name (from the site record), once loaded. */
  siteName: string | undefined;
  /** The region of the site's country (`siteRegion`; us while the site loads). */
  region: SiteRegion;
  /** Whose road signs stand on the site (`roadSignSet`). */
  roadSigns: RoadSignSet;
  /** The site is in California (its state and country): the stalls add the tow-away sign. */
  california: boolean;
  power: Map<string, { currentDrawKw: number; allocatedLimitKw: number | null }>;
  /** The load management stations, undefined without loadManagement:read. */
  loadStations: readonly LoadManagementStation[] | undefined;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
}

/**
 * The saved layout of a site, read only (the dashboard widget). `live`
 * polls the load management state every 5 s while the view is on screen;
 * without `loadManagement:read` it is not requested.
 */
export function useSiteLayoutView(siteId: string, live: boolean): SiteLayoutView {
  const canReadLoad = useHasPermission('loadManagement:read');
  const terminals = useSiteTerminals(siteId);
  const logoUrl = useBrandingLogo();
  const enabled = siteId !== '';

  const site = useQuery({
    queryKey: ['sites', siteId],
    queryFn: () =>
      api.get<{
        name: string;
        state?: string | null;
        country?: string | null;
        layoutSettings: SiteLayoutSettings | null;
        powerEquipment?: LayoutPowerEquipment;
      }>(`/v1/sites/${siteId}`),
    enabled,
  });
  const layout = useQuery({
    queryKey: ['sites', siteId, 'layout'],
    queryFn: () => api.get<LayoutStation[]>(`/v1/sites/${siteId}/layout`),
    enabled,
    refetchInterval: live ? 30_000 : false,
  });
  const loadManagement = useQuery({
    queryKey: ['sites', siteId, 'load-management'],
    queryFn: () => api.get<LoadManagementResponse>(`/v1/sites/${siteId}/load-management`),
    enabled: enabled && canReadLoad,
    refetchInterval: live ? 5000 : false,
  });

  const stations = useMemo(() => layout.data ?? [], [layout.data]);
  const settings = useMemo(() => {
    // The lot of the site's region: default equipment places keep clear of the lot it draws.
    const dims = lotDimensions(site.data != null ? siteRegion(site.data) : 'us');
    const effective = effectiveLayoutSettings(
      site.data?.layoutSettings,
      stations.map((s) => positionToBay({ x: s.positionX, y: s.positionY })),
      layoutStationCountsOf(stations),
      dims,
    );
    return placePowerEquipment(
      effective,
      site.data?.powerEquipment ?? NO_POWER_EQUIPMENT,
      layoutStationPlaces(stations, effective, dims),
      dims,
    );
  }, [site.data, stations]);
  const power = useMemo(() => {
    const map = new Map<string, { currentDrawKw: number; allocatedLimitKw: number | null }>();
    for (const s of loadManagement.data?.stations ?? []) {
      map.set(s.id, { currentDrawKw: s.currentDrawKw, allocatedLimitKw: s.allocatedLimitKw });
    }
    return map;
  }, [loadManagement.data]);

  const lm = loadManagement.data;
  return {
    stations,
    settings,
    stored: site.data?.layoutSettings ?? null,
    terminals,
    hierarchy: lm?.hierarchy ?? null,
    equipment: site.data?.powerEquipment ?? NO_POWER_EQUIPMENT,
    equipmentHidden: site.data != null && site.data.powerEquipment == null,
    loadManaged: lm?.config?.isEnabled === true,
    logoUrl,
    siteName: site.data?.name,
    region: site.data != null ? siteRegion(site.data) : 'us',
    roadSigns: roadSignSet(site.data ?? {}),
    california: site.data != null && isCaliforniaSite(site.data),
    power,
    loadStations: lm?.stations,
    isLoading: layout.isLoading || site.isLoading,
    isError: layout.isLoadingError || site.isLoadingError,
    refetch: () => {
      void layout.refetch();
      void site.refetch();
    },
  };
}

/** An open AI insight marker on a station of the 3D layout. */
export interface LayoutInsight {
  id: string;
  headline: string;
  path: string;
}

/** The open insights by station (newest first), from an insight list. */
export function insightsByStation(
  insights: readonly AiInsightView[],
  headline: (insight: AiInsightView) => string,
): Map<string, LayoutInsight[]> {
  const map = new Map<string, LayoutInsight[]>();
  for (const insight of insights) {
    if (insight.stationId == null) continue;
    const list = map.get(insight.stationId) ?? [];
    list.push({ id: insight.id, headline: headline(insight), path: insightPath(insight) });
    map.set(insight.stationId, list);
  }
  return map;
}

/**
 * The open AI insights of a site's stations (open or with an action waiting),
 * for the insight markers of the 3D layout. Not requested without
 * aiInsights:read. The ai.insight.updated event refreshes it (['ai', 'insights']).
 */
export function useLayoutInsights(siteId: string, enabled: boolean): Map<string, LayoutInsight[]> {
  const { t } = useTranslation();
  const { insights } = useInsights(
    { siteId, status: LIVE_INSIGHT_STATUS_FILTER, limit: 100 },
    enabled && siteId !== '',
  );
  return useMemo(
    () => insightsByStation(insights, (insight) => insightHeadline(t, insight)),
    [insights, t],
  );
}
