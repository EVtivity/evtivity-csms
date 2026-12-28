// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The dashboard Site Layout widget: the saved layout design of one site, view
// only, without the designer's toolbars. The user picks the site (stored in the
// dashboard layout, `siteId` of the `chart.siteLayout3d` item); the layout is
// changed on the site's Layout tab. three.js loads with the viewer (React.lazy)
// only when the widget renders, and the scene renders only while the widget is
// on screen and the tab shows.

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { EntityLink } from '@/components/entity-link';
import { Map as MapIcon } from 'lucide-react';
import { ResetButton } from '@/components/reset-button';
import { buttonVariants } from '@/components/ui/button';
import { SiteCombobox } from '@/components/site-combobox';
import { EmptyState, ErrorState } from '@/components/ui/content-state';
import { LoadingLogo } from '@/components/loading-logo';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { webglAvailable } from '@/lib/webgl';
import { useLayoutInsights, useSiteLayoutView } from '@/components/layout/site-layout-data';
import { StationStateLegend } from '@/components/layout/StationStateIcon';
import { layoutLegend } from '@/components/layout/site-layout-legend';
import { LayoutStationList } from '@/components/layout/LayoutStationList';
import { layoutViewStations } from '@/components/layout/site-layout-free';
import { layoutStationIdOf } from '@/components/layout/site-layout-units';
import { InfoNote } from '@/components/ui/info-note';
import { ChartCard } from '@/components/charts/ChartCard';
import { useSiteControllers } from '@/components/layout/designer/use-site-controllers';
import { designerSite } from '@/components/layout/designer/designer-site';

// three.js loads only when the widget renders.
const DesignerViewer = lazy(() =>
  import('@/components/layout/designer/DesignerViewer').then((m) => ({
    default: m.DesignerViewer,
  })),
);

/** The stage: 360 px on phones, 460 px from sm. */
export const WIDGET_STAGE_CLASS = 'h-[360px] sm:h-[460px]';

export interface SiteOption {
  id: string;
  name: string;
  stationCount: number;
}

export const SITE_OPTIONS_QUERY_KEY = ['sites', 'dashboard-site-layout-options'] as const;

/** The default site: the first the user may access that has stations, else the first. */
export function defaultLayoutSite(sites: readonly SiteOption[]): SiteOption | undefined {
  return sites.find((s) => s.stationCount > 0) ?? sites[0];
}

/** True while the element is on screen and the browser tab shows. */
function useOnScreen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = useState(true);
  const [tabShown, setTabShown] = useState(() => document.visibilityState !== 'hidden');

  useEffect(() => {
    const el = ref.current;
    // Pausing an off-screen WebGL view (not list paging; see list-pagination-guard).
    if (el == null || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry != null) setInView(entry.isIntersecting);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, [ref]);

  useEffect(() => {
    const onChange = (): void => {
      setTabShown(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', onChange);
    return () => {
      document.removeEventListener('visibilitychange', onChange);
    };
  }, []);

  return inView && tabShown;
}

export interface SiteLayoutWidgetProps {
  /** The site the user chose; null for the default site. */
  siteId: string | null;
  /** The chosen site was deleted or left the user's site scope (the API dropped it). */
  siteUnavailable: boolean;
  onSiteChange: (siteId: string) => void;
}

export function SiteLayoutWidget({
  siteId: chosenId,
  siteUnavailable,
  onSiteChange,
}: SiteLayoutWidgetProps): React.JSX.Element {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(containerRef);
  const [webgl, setWebgl] = useState(webglAvailable);
  const navigate = useNavigate();
  const [fitKey, setFitKey] = useState(0);

  // Site scoped by the API: a site-restricted user gets only their sites.
  const sites = useQuery({
    queryKey: SITE_OPTIONS_QUERY_KEY,
    queryFn: () => api.get<{ data: SiteOption[]; total: number }>('/v1/sites?limit=100'),
    staleTime: 60_000,
  });
  const options = sites.data?.data ?? [];
  const fallback = defaultLayoutSite(options);
  const siteId = chosenId ?? fallback?.id ?? '';
  const view = useSiteLayoutView(siteId, onScreen);
  const insights = useLayoutInsights(siteId, onScreen);
  const controllers = useSiteControllers(siteId);
  const site = useMemo(
    () =>
      designerSite({
        stations: view.stations,
        stored: view.stored,
        equipment: view.equipment,
        equipmentHidden: view.equipmentHidden,
        hierarchy: view.hierarchy,
        region: view.region,
        roadSigns: view.roadSigns,
        california: view.california,
        logoUrl: view.logoUrl,
        controllers,
      }),
    [view, controllers],
  );
  const siteName = options.find((s) => s.id === siteId)?.name ?? view.siteName ?? undefined;
  // Clearing the site opens the search; the shown site stays until another is picked.
  const [picking, setPicking] = useState(false);

  const headerActions = siteId !== '' && (
    <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
      <SiteCombobox
        aria-label={t('dashboard.siteLayout.siteLabel')}
        className="col-span-2 sm:w-64"
        value={picking ? '' : siteId}
        valueLabel={siteName}
        onChange={(id) => {
          if (id === '') {
            setPicking(true);
            return;
          }
          setPicking(false);
          onSiteChange(id);
        }}
      />
      {webgl && view.stations.length > 0 && (
        <ResetButton
          access="local"
          label={t('dashboard.siteLayout.resetView')}
          onClick={() => {
            setFitKey((k) => k + 1);
          }}
        />
      )}
      <EntityLink
        fallback={null}
        to={`/sites/${encodeURIComponent(siteId)}?tab=layout`}
        className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'col-start-2')}
      >
        <MapIcon className="h-4 w-4" />
        {t('dashboard.siteLayout.openLayout')}
      </EntityLink>
    </div>
  );

  function body(): React.ReactNode {
    if (sites.isLoading || (siteId !== '' && view.isLoading)) {
      return (
        <div className={cn('flex items-center justify-center', WIDGET_STAGE_CLASS)}>
          <LoadingLogo size="inline" />
        </div>
      );
    }
    if (sites.isLoadingError || view.isError) {
      return (
        <ErrorState
          onRetry={() => {
            void sites.refetch();
            view.refetch();
          }}
        />
      );
    }
    if (siteId === '') return <EmptyState>{t('dashboard.siteLayout.noSites')}</EmptyState>;
    if (view.stations.length === 0) return <EmptyState>{t('sites.noStationsAtSite')}</EmptyState>;
    if (!webgl) {
      return (
        <div className="space-y-3">
          <InfoNote>
            <span data-testid="site-layout-widget-webgl-note">
              {t('dashboard.siteLayout.webglUnavailable')}
            </span>
          </InfoNote>
          <LayoutStationList
            className="max-h-96 overflow-y-auto"
            stations={layoutViewStations(view.stations, view.settings)}
            currentDrawKw={(id) => view.power.get(id)?.currentDrawKw}
            selectedId={null}
            onSelect={(id) => void navigate(`/stations/${layoutStationIdOf(id)}`)}
          />
        </div>
      );
    }
    return (
      <Suspense
        fallback={
          <div
            data-testid="site-layout-widget-3d-loading"
            className={cn('flex w-full items-center justify-center', WIDGET_STAGE_CLASS)}
          >
            <LoadingLogo size="inline" label={t('sites.layoutView.loading3d')} />
          </div>
        }
      >
        <DesignerViewer
          key={siteId}
          siteId={siteId}
          site={site}
          terminals={view.terminals}
          insights={insights}
          loadManaged={view.loadManaged}
          stageClassName={WIDGET_STAGE_CLASS}
          active={onScreen}
          fitKey={fitKey}
          currentDrawKw={(id) => view.power.get(id)?.currentDrawKw}
          allocatedLimitKw={(id) => view.power.get(id)?.allocatedLimitKw}
          powerStations={view.loadStations}
          onUnavailable={() => {
            setWebgl(false);
          }}
        />
        <div
          className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground"
          data-testid="site-layout-widget-legend"
        >
          <StationStateLegend
            states={
              layoutLegend({ stations: view.stations, settings: view.settings, show3d: true })
                .states
            }
          />
        </div>
      </Suspense>
    );
  }

  return (
    <ChartCard
      ref={containerRef}
      testId="site-layout-widget"
      title={t('dashboard.siteLayout.title')}
      info={t('dashboard.siteLayout.info')}
      actions={headerActions}
      headerLayout="stack"
      contentClassName="space-y-3"
    >
      {siteUnavailable && fallback != null && (
        <p className="text-xs text-muted-foreground" data-testid="site-layout-widget-fallback">
          {t('dashboard.siteLayout.siteUnavailable', { name: siteName })}
        </p>
      )}
      {body()}
    </ChartCard>
  );
}
