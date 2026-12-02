// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useTab } from '@/hooks/use-tab';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { BackButton } from '@/components/back-button';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { CopyableId } from '@/components/copyable-id';
import { CreateButton } from '@/components/create-button';
import { Badge } from '@/components/ui/badge';
import { Toggle } from '@/components/ui/toggle';
import { TabPanel } from '@/components/ui/tab-panel';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { SiteLayout } from '@/components/layout/SiteLayout';
import { LoadManagement } from '@/components/load-management/LoadManagement';
import { SiteFleetReadinessTab } from '@/components/site/SiteFleetReadinessTab';
import {
  usesDepotSpots,
  type LayoutPowerEquipment,
  type SiteLayoutSettings,
} from '@evtivity/lib/site-layout';
import { StationsTable, STATION_SORT_KEYS, type StationSortKey } from '@/components/StationsTable';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { Select } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { FilterPopover } from '@/components/FilterBar';
import { api } from '@/lib/api';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { useGoogleMapsSettings } from '@/hooks/use-google-maps-settings';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { Pagination } from '@/components/ui/pagination';
import {
  SESSION_SORT_KEYS,
  SessionsTable,
  type Session,
  type SessionSortKey,
} from '@/components/SessionsTable';
import { ReservationsTable } from '@/components/ReservationsTable';
import { SiteDetailsTab } from '@/components/site/SiteDetailsTab';
import { RecordInsight } from '@/components/ai/insights/RecordInsight';
import { RecordInsightsTab } from '@/components/ai/insights/RecordInsightsTab';
import { SiteAiCard } from '@/components/ai/usage/SiteAiCard';
import { SiteMetricsTab } from '@/components/site/SiteMetricsTab';
import { SiteQrCodesTab } from '@/components/site/SiteQrCodesTab';
import { SitePricingTab } from '@/components/site/SitePricingTab';
import { SiteFreeVendTab } from '@/components/site/SiteFreeVendTab';
import { SiteAutochargeTab } from '@/components/site/SiteAutochargeTab';
import { SiteDataPlanTab } from '@/components/site/SiteDataPlanTab';
import type { DataPlan } from '@evtivity/lib/station-data-plan';
import { SiteCarbonRegionTab } from '@/components/site/SiteCarbonRegionTab';
import { SiteMaintenanceTab } from '@/components/SiteMaintenanceTab';
import { SiteElectricityRatesTab } from '@/components/SiteElectricityRatesTab';
import { SiteElectricityRatesNotice } from '@/components/ElectricityCostNotices';
import { LoadingLogo } from '@/components/loading-logo';
import { getErrorMessage } from '@/lib/error-message';

interface Site {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  latitude: string | null;
  longitude: string | null;
  timezone: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  contactIsPublic: boolean;
  hoursOfOperation: string | null;
  reservationsEnabled: boolean;
  freeVendEnabled: boolean;
  freeVendTemplateId21: string | null;
  freeVendTemplateId16: string | null;
  freeVendRestoreTemplateId21?: string | null;
  freeVendRestoreTemplateId16?: string | null;
  carbonRegionCode: string | null;
  stationMessageLanguage: string | null;
  autochargeEnabled?: boolean | null;
  dataPlan?: DataPlan | null;
  aiInsightsEnabled?: boolean;
  aiMonthlyTokenBudget?: number | null;
  aiInsightsSuppressed?: boolean;
  aiInsightsSuppressedSources?: string[];
  aiInsightsSuppressedAt?: string | null;
  aiInsightsSuppressedUntil?: string | null;
  aiInsightsSuppressedByName?: string | null;
  aiInsightsSuppressedReason?: string | null;
  layoutSettings?: SiteLayoutSettings | null;
  /** The site's transformers and energy assets as the layout labels them. */
  powerEquipment?: LayoutPowerEquipment;
  stationCount: number;
  createdAt: string;
  updatedAt: string;
}

interface Station {
  id: string;
  stationId: string;
  model: string | null;
  securityProfile: number;
  availability: string;
  status: string;
  connectorCount: number;
  connectorTypes: string[] | null;
  isOnline: boolean;
  lastHeartbeat: string | null;
  createdAt: string;
}

const SITE_TAB_CLEARS = ['sub'];

export function SiteDetail(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [stationsPage, setStationsPage] = useState(1);
  const [sessionsPage, setSessionsPage] = useState(1);
  const [sessionsStatus, setSessionsStatus] = useState('');
  const [sessionsStationId, setSessionsStationId] = useState('');
  // The Load Management tab keeps its own tab in `sub`; another site tab drops it.
  const [activeTab, setActiveTab] = useTab('details', 'tab', SITE_TAB_CLEARS);
  const { t } = useTranslation();
  const canReadAudit = useHasPermission('audit:read');
  const canReadMaintenance = useHasPermission('maintenance:read');
  // The AI tab follows the card's own gates: usage readers, or users with
  // every site and sites:write who edit the budget and the insights switch.
  const canReadAiUsage = useHasPermission('aiUsage:read');
  const canWriteSites = useHasPermission('sites:write');
  const canWriteStations = useHasPermission('stations:write');
  const canReadLoadManagement = useHasPermission('loadManagement:read');
  const allSites = useHasAllSiteAccess();
  const {
    flags: { guestChargingEnabled, reservationEnabled, aiInsightsEnabled },
  } = useFeatureFlags();
  // AI Usage: the usage card with the site switch and budget. AI Insights: the site's insights.
  const showSiteInsights = useHasPermission('aiInsights:read') && aiInsightsEnabled;
  const showAiTab = canReadAiUsage || (allSites && canWriteSites);
  // A ?tab=ai link opened by someone without the tab shows Details.
  const shownTab =
    (activeTab === 'ai' && !showAiTab) || (activeTab === 'ai-insights' && !showSiteInsights)
      ? 'details'
      : activeTab;

  const { data: site, isLoading } = useQuery({
    queryKey: ['sites', id],
    queryFn: () => api.get<Site>(`/v1/sites/${id ?? ''}`),
    enabled: id != null,
  });

  const { data: maintenanceStatus } = useQuery({
    queryKey: ['maintenance', 'status', id],
    queryFn: () =>
      api.get<{ current: { id: string } | null }>(`/v1/sites/${id ?? ''}/maintenance/status`),
    enabled: id != null && canReadMaintenance,
  });
  const underMaintenance = maintenanceStatus?.current != null;

  const stationsLimit = 10;
  const stationsListSort = useListSort(STATION_SORT_KEYS);
  // A new sort starts again at page 1.
  const stationsSort: ListSort<StationSortKey> = {
    ...stationsListSort,
    toggle: (key) => {
      setStationsPage(1);
      stationsListSort.toggle(key);
    },
  };
  const stationsSortQuery = new URLSearchParams(stationsListSort.params).toString();
  const {
    data: stationsResponse,
    isLoading: stationsLoading,
    isError: stationsError,
    refetch: refetchStations,
  } = useQuery({
    queryKey: ['sites', id, 'stations', stationsPage, stationsListSort.params],
    queryFn: () =>
      api.get<{ data: Station[]; total: number }>(
        `/v1/sites/${id ?? ''}/stations?page=${String(stationsPage)}&limit=${String(stationsLimit)}${stationsSortQuery === '' ? '' : `&${stationsSortQuery}`}`,
      ),
    // The tabs that show it: the Stations and Sessions lists share the URL sort, so
    // a hidden list never refetches when the other one is sorted.
    enabled: id != null && (shownTab === 'stations' || shownTab === 'qr-codes'),
  });
  const stations = stationsResponse?.data;
  const stationsTotalPages = Math.max(1, Math.ceil((stationsResponse?.total ?? 0) / stationsLimit));

  const { data: siteStationsForFilter } = useQuery({
    queryKey: ['sites', id, 'stations-filter'],
    queryFn: () =>
      api.get<{ data: { id: string; stationId: string }[]; total: number }>(
        `/v1/sites/${id ?? ''}/stations?limit=100`,
      ),
    enabled: id != null && shownTab === 'sessions',
  });

  const sessionsLimit = 10;
  const sessionsListSort = useListSort<SessionSortKey>(SESSION_SORT_KEYS);
  // A new sort starts again at page 1.
  const sessionsSort: ListSort<SessionSortKey> = {
    ...sessionsListSort,
    toggle: (key) => {
      setSessionsPage(1);
      sessionsListSort.toggle(key);
    },
  };
  const sessionsQueryParams = new URLSearchParams({
    page: String(sessionsPage),
    limit: String(sessionsLimit),
    ...sessionsListSort.params,
  });
  if (sessionsStatus !== '') sessionsQueryParams.set('status', sessionsStatus);
  if (sessionsStationId !== '') sessionsQueryParams.set('stationId', sessionsStationId);
  const {
    data: sessionsResponse,
    isLoading: sessionsLoading,
    isError: sessionsError,
    refetch: refetchSessions,
  } = useQuery({
    queryKey: [
      'sites',
      id,
      'sessions',
      sessionsPage,
      sessionsStatus,
      sessionsStationId,
      sessionsListSort.params,
    ],
    queryFn: () =>
      api.get<{ data: Session[]; total: number }>(
        `/v1/sites/${id ?? ''}/sessions?${sessionsQueryParams.toString()}`,
      ),
    enabled: id != null && shownTab === 'sessions',
  });
  const sessionsData = sessionsResponse?.data;
  const sessionsTotalPages = Math.max(1, Math.ceil((sessionsResponse?.total ?? 0) / sessionsLimit));

  const { data: mapsSettings } = useGoogleMapsSettings();
  const googleMapsApiKey = mapsSettings?.apiKey ?? '';

  const deleteMutation = useMutation({
    mutationFn: () => api.delete<Site>(`/v1/sites/${id ?? ''}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sites'] });
      void navigate('/sites');
    },
  });

  const reservationToggleMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      api.patch<Site>(`/v1/sites/${id ?? ''}`, { reservationsEnabled: enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sites'] });
    },
  });

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (site == null) {
    return <p className="text-destructive">{t('sites.siteNotFound')}</p>;
  }

  // Depot sites only, with the planning setting on or off (the tab says what turns planning on).
  const showFleetReadiness = canReadLoadManagement && usesDepotSpots(site.layoutSettings ?? {});

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <BackButton to="/sites" />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="text-2xl md:text-3xl font-bold wrap-anywhere">{site.name}</h1>
            {underMaintenance && <Badge variant="warning">{t('nav.maintenance')}</Badge>}
          </div>
          <CopyableId id={site.id} />
        </div>
        <EntityNavButtons resource="sites" basePath="/sites" currentId={id} />
      </div>

      {activeTab !== 'electricity-rates' && (
        <SiteElectricityRatesNotice
          siteId={id ?? ''}
          onOpenRates={() => {
            setActiveTab('electricity-rates');
          }}
        />
      )}

      {showSiteInsights && id != null && (
        <RecordInsight
          filter={{ siteId: id }}
          onOpen={() => {
            setActiveTab('ai-insights');
          }}
        />
      )}
      <Tabs value={shownTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
          <TabsTrigger value="metrics">{t('sites.metrics')}</TabsTrigger>
          <TabsTrigger value="sessions">{t('sessions.title')}</TabsTrigger>
          <TabsTrigger value="stations">{t('nav.stations')}</TabsTrigger>
          <TabsTrigger value="layout">{t('sites.layout')}</TabsTrigger>
          <TabsTrigger value="load-management">{t('sites.loadManagement')}</TabsTrigger>
          {showFleetReadiness && (
            <TabsTrigger value="fleet-readiness">{t('sites.fleetReadiness.title')}</TabsTrigger>
          )}
          <TabsTrigger value="qr-codes">{t('stations.qrCodes')}</TabsTrigger>
          <TabsTrigger value="pricing">{t('sites.pricing')}</TabsTrigger>
          <TabsTrigger value="electricity-rates">{t('sites.electricityRates')}</TabsTrigger>
          {reservationEnabled && (
            <TabsTrigger value="reservations">{t('reservations.title')}</TabsTrigger>
          )}
          {showAiTab && <TabsTrigger value="ai">{t('sites.tabs.ai')}</TabsTrigger>}
          {showSiteInsights && (
            <TabsTrigger value="ai-insights">{t('aiInsights.list.title')}</TabsTrigger>
          )}
          <TabsTrigger value="free-vend">{t('sites.freeVend')}</TabsTrigger>
          <TabsTrigger value="autocharge">{t('sites.autocharge')}</TabsTrigger>
          <TabsTrigger value="data-plan">{t('dataPlan.title')}</TabsTrigger>
          <TabsTrigger value="carbon-region">{t('sites.carbonRegion')}</TabsTrigger>
          {canReadMaintenance && (
            <TabsTrigger value="maintenance">{t('nav.maintenance')}</TabsTrigger>
          )}
          {canReadAudit && <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>}
        </TabsList>

        <SiteDetailsTab
          site={site}
          siteId={id ?? ''}
          googleMapsApiKey={googleMapsApiKey}
          onDelete={() => {
            deleteMutation.mutate();
          }}
          deleteIsPending={deleteMutation.isPending}
          deleteError={deleteMutation.error ?? undefined}
        />

        <TabsContent value="stations">
          <TabPanel
            title={t('nav.stations')}
            bodyClassName="space-y-4"
            actions={
              canWriteStations ? (
                <CreateButton
                  label={t('stations.addStation')}
                  onClick={() => {
                    void navigate(`/stations/new?siteId=${id ?? ''}`);
                  }}
                />
              ) : undefined
            }
          >
            <div className="overflow-x-auto">
              <StationsTable
                stations={stations}
                timezone={site.timezone}
                emptyMessage={t('sites.noStationsAtSite')}
                sort={stationsSort}
                isLoading={stationsLoading}
                isError={stationsError}
                onRetry={() => {
                  void refetchStations();
                }}
              />
            </div>
            <Pagination
              page={stationsPage}
              totalPages={stationsTotalPages}
              onPageChange={setStationsPage}
            />
          </TabPanel>
        </TabsContent>

        <TabsContent value="metrics">
          <SiteMetricsTab siteId={id ?? ''} />
        </TabsContent>

        <TabsContent value="sessions">
          <TabPanel
            title={t('sessions.title')}
            actions={
              <>
                <div className="hidden md:flex md:flex-wrap md:items-center md:gap-2">
                  <Select
                    aria-label={t('common.filterByStation')}
                    value={sessionsStationId}
                    onChange={(e) => {
                      setSessionsStationId(e.target.value);
                      setSessionsPage(1);
                    }}
                    className="sm:w-44"
                  >
                    <option value="">{t('sessions.allStations')}</option>
                    {siteStationsForFilter?.data.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.stationId}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label={t('common.filterByStatus')}
                    value={sessionsStatus}
                    onChange={(e) => {
                      setSessionsStatus(e.target.value);
                      setSessionsPage(1);
                    }}
                    className="sm:w-44"
                  >
                    <option value="">{t('sessions.allStatuses')}</option>
                    <option value="active">{t('status.active')}</option>
                    <option value="idling">{t('status.idle')}</option>
                    <option value="completed">{t('status.completed')}</option>
                    <option value="faulted">{t('status.faulted')}</option>
                  </Select>
                </div>
                <FilterPopover
                  className="md:hidden"
                  activeCount={[sessionsStationId, sessionsStatus].filter(Boolean).length}
                >
                  <Select
                    aria-label={t('common.filterByStation')}
                    value={sessionsStationId}
                    onChange={(e) => {
                      setSessionsStationId(e.target.value);
                      setSessionsPage(1);
                    }}
                    className="sm:w-44"
                  >
                    <option value="">{t('sessions.allStations')}</option>
                    {siteStationsForFilter?.data.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.stationId}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label={t('common.filterByStatus')}
                    value={sessionsStatus}
                    onChange={(e) => {
                      setSessionsStatus(e.target.value);
                      setSessionsPage(1);
                    }}
                    className="sm:w-44"
                  >
                    <option value="">{t('sessions.allStatuses')}</option>
                    <option value="active">{t('status.active')}</option>
                    <option value="idling">{t('status.idle')}</option>
                    <option value="completed">{t('status.completed')}</option>
                    <option value="faulted">{t('status.faulted')}</option>
                  </Select>
                </FilterPopover>
              </>
            }
          >
            <SessionsTable
              sessions={sessionsData}
              page={sessionsPage}
              totalPages={sessionsTotalPages}
              onPageChange={setSessionsPage}
              timezone={site.timezone}
              hideSiteName
              isLoading={sessionsLoading}
              isError={sessionsError}
              onRetry={() => {
                void refetchSessions();
              }}
              sort={sessionsSort}
            />
            <Pagination
              page={sessionsPage}
              totalPages={sessionsTotalPages}
              onPageChange={setSessionsPage}
            />
          </TabPanel>
        </TabsContent>

        <TabsContent value="layout">
          <SiteLayout siteId={id ?? ''} />
        </TabsContent>

        <TabsContent value="load-management">
          <LoadManagement siteId={id ?? ''} />
        </TabsContent>

        {showFleetReadiness && (
          <TabsContent value="fleet-readiness">
            <SiteFleetReadinessTab siteId={id ?? ''} timezone={site.timezone} />
          </TabsContent>
        )}

        <SiteQrCodesTab
          stations={stations}
          guestChargingEnabled={guestChargingEnabled}
          isLoading={stationsLoading}
          isError={stationsError}
          onRetry={() => {
            void refetchStations();
          }}
        />

        <SitePricingTab siteId={id ?? ''} timezone={site.timezone} />

        {reservationEnabled && (
          <TabsContent value="reservations">
            <TabPanel title={t('reservations.title')}>
              <div className="flex items-center justify-between">
                <div className="grid gap-1">
                  <Label>{t('sites.reservationsEnabled')}</Label>
                  <p className="text-xs text-muted-foreground">
                    {t('sites.reservationsEnabledHelp')}
                  </p>
                </div>
                <Toggle
                  aria-label={t('sites.reservationsEnabled')}
                  size="lg"
                  checked={site.reservationsEnabled}
                  onCheckedChange={() => {
                    reservationToggleMutation.mutate(!site.reservationsEnabled);
                  }}
                  disabled={!canWriteSites || reservationToggleMutation.isPending}
                />
              </div>
              {reservationToggleMutation.isError && (
                <p className="mt-3 text-sm text-destructive">
                  {getErrorMessage(reservationToggleMutation.error, t)}
                </p>
              )}
            </TabPanel>
            <ReservationsTable siteId={id} timezone={site.timezone} />
          </TabsContent>
        )}

        {showAiTab && (
          <TabsContent value="ai">
            <SiteAiCard siteId={id ?? ''} site={site} />
          </TabsContent>
        )}

        {showSiteInsights && id != null && (
          <TabsContent value="ai-insights">
            <RecordInsightsTab filter={{ siteId: id }} />
          </TabsContent>
        )}

        <SiteFreeVendTab site={site} siteId={id ?? ''} />

        <SiteAutochargeTab site={site} siteId={id ?? ''} />

        <SiteDataPlanTab siteId={id ?? ''} dataPlan={site.dataPlan ?? null} />

        <SiteCarbonRegionTab site={site} siteId={id ?? ''} />

        <TabsContent value="electricity-rates">
          <SiteElectricityRatesTab siteId={id ?? ''} siteName={site.name} />
        </TabsContent>

        {canReadMaintenance && (
          <TabsContent value="maintenance">
            <SiteMaintenanceTab siteId={id ?? ''} timezone={site.timezone} />
          </TabsContent>
        )}

        <TabsContent value="history">
          <EntityHistoryTab entityType="site" entityId={id ?? ''} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
