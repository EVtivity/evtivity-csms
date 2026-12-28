// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The site Layout tab: the site layout designer with its own 2D and 3D views.
// View mode shows the live site (stations, power, load management, insights,
// payment terminals) or a replayed day; Edit mode and Save need sites:write.

import { lazy, Suspense, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { History, PencilRuler } from 'lucide-react';
import {
  chargerMountingOf,
  effectiveLayoutSettings,
  layoutStationPlaces,
  NO_POWER_EQUIPMENT,
  placePowerEquipment,
  positionToBay,
  siteTypeOf,
  type LayoutPowerEquipment,
  type SiteLayoutSettings,
  type SiteType,
} from '@evtivity/lib/site-layout';
import { Button } from '@/components/ui/button';
import { TabPanel } from '@/components/ui/tab-panel';
import { CreateButton } from '@/components/create-button';
import { GuidedEmptyState } from '@/components/ui/guided-empty-state';
import { InfoNote } from '@/components/ui/info-note';
import { LoadingLogo } from '@/components/loading-logo';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { zonedDay } from '@evtivity/lib/timezone';
import { useUserTimezone } from '@/lib/timezone';
import { webglAvailable } from '@/lib/webgl';
import { cn } from '@/lib/utils';
import type { LayoutStation } from './StationCard';
import { STAGE_HEIGHT_CLASS } from './site-layout-stage';
import { ConnectionLegend, StationStateLegend } from './StationStateIcon';
import { SCENE_COLORS } from './site-layout-colors';
import { useSiteTerminals } from './layout-terminals';
import {
  useBrandingLogo,
  useLayoutInsights,
  type LoadManagementResponse,
} from './site-layout-data';
import { LayoutReplayBar } from './LayoutReplayBar';
import { LayoutStationList } from './LayoutStationList';
import { layoutStationIdOf } from './site-layout-units';
import {
  replayFrame,
  replayLastMinute,
  replayMoment,
  withoutLiveSupply,
  withoutTerminalState,
  type ReplayDay,
  type ReplaySpeed,
} from './site-layout-replay';
import { layoutStationCountsOf, layoutViewStations } from './site-layout-free';
import { layoutLegend } from './site-layout-legend';
import { useChargerPlateColors } from './use-station-thumbnail';
import { designerSite } from './designer/designer-site';
import { isCaliforniaSite, roadSignSet, siteRegion } from '@evtivity/lib/site-region';
import { lotDimensions } from './regions';
import { useSiteControllers } from './designer/use-site-controllers';

// three.js loads only with the designer.
const DesignerEditor = lazy(() =>
  import('./designer/DesignerEditor').then((m) => ({ default: m.DesignerEditor })),
);

interface SiteLayoutProps {
  siteId: string;
}

export function SiteLayout({ siteId }: SiteLayoutProps): React.JSX.Element {
  const { t } = useTranslation();
  const userTimezone = useUserTimezone();
  const canEdit = useHasPermission('sites:write');
  const [webgl, setWebgl] = useState(webglAvailable);
  // A site without stations: the layout can be drawn before they are added.
  const [drawEmpty, setDrawEmpty] = useState(false);
  const navigate = useNavigate();
  const terminals = useSiteTerminals(siteId);
  const insights = useLayoutInsights(siteId, true);
  const controllers = useSiteControllers(siteId);
  // Public branding: the company logo on the back of the 3D chargers.
  const logoUrl = useBrandingLogo();
  const plateColors = useChargerPlateColors();
  // Day replay: the chosen day, the minute into it, play and speed.
  const [replayDate, setReplayDate] = useState<string | null>(null);
  // The stage is full screen: the replay bar shows inside it.
  const [stageFullScreen, setStageFullScreen] = useState(false);
  const [replayMinute, setReplayMinute] = useState(0);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState<ReplaySpeed>(15);
  const replaying = replayDate != null;
  const replay = useQuery({
    queryKey: ['sites', siteId, 'layout-replay', replayDate],
    queryFn: () =>
      api.get<ReplayDay>(
        `/v1/sites/${siteId}/layout/replay?date=${encodeURIComponent(replayDate ?? '')}`,
      ),
    enabled: replaying,
    // Today's replay grows while it is open; a past day does not change.
    staleTime: 60_000,
  });

  const site = useQuery({
    queryKey: ['sites', siteId],
    queryFn: () =>
      api.get<{
        name?: string;
        timezone?: string | null;
        state?: string | null;
        country?: string | null;
        reservationsEnabled?: boolean;
        siteType?: SiteType;
        layoutSettings: SiteLayoutSettings | null;
        powerEquipment?: LayoutPowerEquipment;
        layoutDesignType?: string | null;
      }>(`/v1/sites/${siteId}`),
  });

  const layout = useQuery({
    queryKey: ['sites', siteId, 'layout'],
    queryFn: () => api.get<LayoutStation[]>(`/v1/sites/${siteId}/layout`),
  });

  const { data: loadManagement } = useQuery({
    queryKey: ['sites', siteId, 'load-management'],
    queryFn: () => api.get<LoadManagementResponse>(`/v1/sites/${siteId}/load-management`),
    refetchInterval: 5000,
  });

  const stationPowerMap = useMemo(() => {
    const map = new Map<string, { currentDrawKw: number; allocatedLimitKw: number | null }>();
    for (const s of loadManagement?.stations ?? []) {
      map.set(s.id, { currentDrawKw: s.currentDrawKw, allocatedLimitKw: s.allocatedLimitKw });
    }
    return map;
  }, [loadManagement]);

  const stations = useMemo(() => layout.data ?? [], [layout.data]);
  // The lot of the site's region: the lot the 3D view draws and its equipment places.
  const region = site.data != null ? siteRegion(site.data) : 'us';
  const dims = useMemo(() => lotDimensions(region), [region]);
  // The lot and equipment as the site stores them: what the legend lists.
  const layoutSettings = useMemo(
    () =>
      effectiveLayoutSettings(
        site.data?.layoutSettings,
        stations.map((s) => positionToBay({ x: s.positionX, y: s.positionY })),
        layoutStationCountsOf(stations),
        dims,
      ),
    [site.data, stations, dims],
  );
  const equipment = site.data?.powerEquipment ?? NO_POWER_EQUIPMENT;
  const placedSettings = useMemo(
    () =>
      placePowerEquipment(
        layoutSettings,
        equipment,
        layoutStationPlaces(stations, layoutSettings, dims),
        dims,
      ),
    [layoutSettings, equipment, stations, dims],
  );

  // A replayed moment draws through the same view as live data.
  const replayLast = replay.data != null ? replayLastMinute(replay.data) : 0;
  const moment = replay.data != null ? replayMoment(replay.data, replayMinute) : null;
  const frame = useMemo(
    () =>
      replay.data == null || moment == null ? null : replayFrame(replay.data, stations, moment),
    [replay.data, stations, moment],
  );
  const shownStations = replaying && frame != null ? frame.stations : stations;
  const shownPower = replaying && frame != null ? frame.power : stationPowerMap;

  // A replayed day shows no reading of now.
  const hierarchy = useMemo(() => {
    const nodes = loadManagement?.hierarchy;
    if (nodes == null) return null;
    return replaying ? withoutLiveSupply(nodes) : nodes;
  }, [loadManagement, replaying]);
  const shownTerminals = useMemo(
    () => (replaying ? withoutTerminalState(terminals) : terminals),
    [terminals, replaying],
  );

  const designer = useMemo(
    () =>
      designerSite({
        stations: shownStations,
        stored: site.data?.layoutSettings ?? null,
        savedType: site.data?.siteType,
        equipment,
        equipmentHidden: site.data != null && site.data.powerEquipment == null,
        hierarchy,
        region,
        roadSigns: roadSignSet(site.data ?? {}),
        california: site.data != null && isCaliforniaSite(site.data),
        logoUrl,
        controllers,
      }),
    [shownStations, site.data, equipment, hierarchy, region, logoUrl, controllers],
  );

  // The legend lists only what this site shows.
  const viewStations = useMemo(
    () => layoutViewStations(shownStations, layoutSettings),
    [shownStations, layoutSettings],
  );
  const legend = useMemo(
    () =>
      layoutLegend({
        stations: viewStations,
        settings: placedSettings,
        show3d: true,
        reservationsEnabled: site.data?.reservationsEnabled,
      }),
    [viewStations, placedSettings, site.data],
  );
  // A saved layout sets the type of the site; the settings keep the one it was made from.
  const siteType = site.data?.siteType ?? siteTypeOf(layoutSettings);
  // The AC chargers' legend name: wall boxes on an office or retail facade,
  // posts at a street curb, pedestals otherwise.
  const acLegend =
    siteType === 'curbside'
      ? t('sites.layoutView.acPost')
      : siteType === 'office_retail' && chargerMountingOf(layoutSettings) === 'wall'
        ? t('sites.layoutView.acWallBox')
        : t('sites.layoutView.acPedestal');

  // A replayed day is a day at the site.
  const replayZone = site.data?.timezone ?? userTimezone;

  function startReplay(): void {
    setReplayDate(zonedDay(new Date(), replayZone));
    setReplayMinute(0);
    setReplayPlaying(false);
  }

  function stopReplay(): void {
    setReplayDate(null);
    setReplayPlaying(false);
  }

  // The day replay bar: above the stage, or inside it while the stage is full screen.
  const replayBar =
    replayDate != null ? (
      <LayoutReplayBar
        timezone={replayZone}
        date={replayDate}
        onDateChange={(date) => {
          setReplayDate(date);
          setReplayMinute(0);
          setReplayPlaying(false);
        }}
        minute={replayMinute}
        onMinuteChange={setReplayMinute}
        lastMinute={replayLast}
        playing={replayPlaying}
        onPlayingChange={setReplayPlaying}
        speed={replaySpeed}
        onSpeedChange={setReplaySpeed}
        isLoading={replay.isLoading}
        isError={replay.isLoadingError}
        onRetry={() => {
          void replay.refetch();
        }}
        onExit={stopReplay}
      />
    ) : null;

  return (
    <TabPanel
      title={t('sites.layout')}
      isLoading={layout.isLoading || site.isLoading}
      isError={layout.isLoadingError || site.isLoadingError}
      onRetry={() => {
        void layout.refetch();
        void site.refetch();
      }}
      actionsPosition="inline"
      actions={
        stations.length > 0 &&
        !replaying && (
          <Button
            type="button"
            variant="outline"
            data-testid="site-layout-replay-toggle"
            onClick={startReplay}
          >
            <History className="h-4 w-4" />
            {t('sites.layoutView.replayDayButton')}
          </Button>
        )
      }
    >
      {!stageFullScreen && replayBar}
      {stations.length === 0 && site.data?.layoutDesignType == null && !drawEmpty ? (
        <GuidedEmptyState
          title={t('sites.noStationsAtSite')}
          description={t(canEdit ? 'sites.layoutEmptyHint' : 'sites.layoutEmptyHintView')}
          actions={
            <>
              <CreateButton
                access="stations:write"
                label={t('stations.createStation')}
                onClick={() => {
                  void navigate(`/stations/new?siteId=${encodeURIComponent(siteId)}&from=layout`);
                }}
              />
              {canEdit && webgl && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setDrawEmpty(true);
                  }}
                >
                  <PencilRuler className="h-4 w-4" />
                  {t('sites.drawLayout')}
                </Button>
              )}
            </>
          }
        />
      ) : !webgl ? (
        <div className="space-y-3">
          <InfoNote>
            <span data-testid="site-layout-webgl-note">
              {t('sites.layoutView.webglUnavailable')}
            </span>
          </InfoNote>
          <LayoutStationList
            stations={viewStations}
            currentDrawKw={(id) => shownPower.get(id)?.currentDrawKw}
            selectedId={null}
            onSelect={(id) => void navigate(`/stations/${layoutStationIdOf(id)}`)}
          />
        </div>
      ) : (
        <Suspense
          fallback={
            <div
              data-testid="site-layout-3d-loading"
              className={cn('flex w-full items-center justify-center', STAGE_HEIGHT_CLASS)}
            >
              <LoadingLogo size="inline" label={t('sites.layoutView.loading3d')} />
            </div>
          }
        >
          <DesignerEditor
            siteId={siteId}
            title={site.data?.name ?? t('sites.layout')}
            site={designer}
            canEdit={canEdit}
            startInEdit={drawEmpty}
            onUnavailable={() => {
              setWebgl(false);
            }}
            stageClassName={STAGE_HEIGHT_CLASS}
            live={{
              terminals: shownTerminals,
              insights,
              currentDrawKw: (id) => shownPower.get(id)?.currentDrawKw,
              allocatedLimitKw: (id) => shownPower.get(id)?.allocatedLimitKw,
              loadManaged: loadManagement?.config?.isEnabled === true,
              liveOcppSiteId: replaying ? undefined : siteId,
              loadStations: replaying ? undefined : loadManagement?.stations,
              powerStations: loadManagement?.stations,
              replaying,
              replayedAt: replaying && moment != null ? new Date(moment).toISOString() : undefined,
              fullScreenFooter: replayBar,
              onFullScreenChange: setStageFullScreen,
            }}
          />
        </Suspense>
      )}
      <div
        className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground"
        data-testid="site-layout-state-legend"
      >
        {legend.ac && (
          <span className="flex items-center gap-1" data-testid="site-layout-ac-legend">
            <span
              className="inline-block h-3 w-3 rounded-sm"
              style={{ backgroundColor: plateColors.ac }}
            />
            {acLegend}
          </span>
        )}
        {legend.dc && (
          <span className="flex items-center gap-1" data-testid="site-layout-dc-legend">
            <span
              className="inline-block h-3 w-3 rounded-sm"
              style={{ backgroundColor: plateColors.dc }}
            />
            {t('sites.layoutView.dcCharger')}
          </span>
        )}
        {legend.battery && (
          <span className="flex items-center gap-1" data-testid="site-layout-battery-legend">
            <span
              className="inline-block h-3 w-3 rounded-sm border"
              style={{ backgroundColor: SCENE_COLORS.light.battery }}
            />
            {t('sites.layoutView.battery')}
          </span>
        )}
        {legend.solar && (
          <span className="flex items-center gap-1" data-testid="site-layout-solar-legend">
            <span
              className="inline-block h-3 w-3 rounded-sm"
              style={{ backgroundColor: SCENE_COLORS.light.solarCell }}
            />
            {t('sites.layoutView.solarCanopy')}
          </span>
        )}
        {legend.building && (
          <span className="flex items-center gap-1" data-testid="site-layout-building-legend">
            <span className="inline-block h-1.5 w-4 rounded-sm bg-muted-foreground/50" />
            {t('sites.layoutView.building')}
          </span>
        )}
        {legend.carSpot && (
          <span className="flex items-center gap-1" data-testid="site-layout-spot-legend">
            <span className="inline-block h-3 w-2 rounded-sm border border-dashed border-primary/60 bg-muted/70" />
            {t('sites.layoutView.parkingSpot')}
          </span>
        )}
        {legend.busBay && (
          <span className="flex items-center gap-1" data-testid="site-layout-bus-bay-legend">
            <span className="inline-block h-3 w-2 rounded-sm border border-primary/60 bg-muted/70" />
            {t('sites.layoutView.busBay')}
          </span>
        )}
        {legend.truckLane && (
          <span className="flex items-center gap-1" data-testid="site-layout-truck-lane-legend">
            <span className="inline-block h-2 w-4 rounded-sm border border-primary/60 bg-muted/70" />
            {t('sites.layoutView.truckLane')}
          </span>
        )}
        {legend.street && (
          <span className="flex items-center gap-1" data-testid="site-layout-street-legend">
            <span className="inline-block h-1.5 w-4 rounded-sm bg-muted-foreground/40" />
            {t('sites.layoutView.street')}
          </span>
        )}
        <StationStateLegend states={legend.states} />
        <ConnectionLegend types={legend.connections} signal={legend.signal} />
      </div>
    </TabPanel>
  );
}
