// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { QrCodeCard } from '@/components/QrCodeCard';
import { Pagination } from '@/components/ui/pagination';
import { TabPanel } from '@/components/ui/tab-panel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SiteDynamicQrPanel } from '@/components/site/SiteDynamicQrPanel';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { api } from '@/lib/api';
import { InfoNote } from '@/components/ui/info-note';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { useTab } from '@/hooks/use-tab';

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
}

interface Evse {
  evseId: number;
  status: string;
  connectors: {
    connectorId: number;
    connectorType: string | null;
    maxPowerKw: number | null;
    status: string;
  }[];
}

function StationQrSection({
  station,
  guestChargingEnabled,
}: {
  station: Station;
  guestChargingEnabled: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const {
    data: connectors,
    isLoading,
    refetch,
  } = useQuery({
    queryKey: ['stations', station.id, 'connectors'],
    queryFn: () => api.get<Evse[]>(`/v1/stations/${station.id}/connectors`),
  });

  if (isLoading) return <LoadingState />;
  if (connectors == null) {
    return (
      <ErrorState
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }
  if (connectors.length === 0) {
    return <EmptyState>{t('charts.noEvsesConfigured')}</EmptyState>;
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-6">
      {connectors.map((evse) => (
        <QrCodeCard
          key={evse.evseId}
          stationOcppId={station.stationId}
          evseId={evse.evseId}
          svgIdPrefix="site-qr"
          showStationId
          guestChargingEnabled={guestChargingEnabled}
        />
      ))}
    </div>
  );
}

export interface SiteQrCodesTabProps {
  siteId: string;
  guestChargingEnabled: boolean;
}

/**
 * The QR codes of the site in two tabs. Static: the printable codes, one card
 * per station, paged on the server with its own station query, so it never
 * depends on the page the Stations tab shows. Dynamic: the status of the
 * stations and Enable and Disable. A station can use both at once.
 */
export function SiteQrCodesTab({
  siteId,
  guestChargingEnabled,
}: SiteQrCodesTabProps): React.JSX.Element {
  return (
    <TabsContent value="qr-codes">
      <SiteQrCodesSubTabs siteId={siteId} guestChargingEnabled={guestChargingEnabled} />
    </TabsContent>
  );
}

/** Mounted only while the tab shows, so `sub` of another site tab is never read here. */
function SiteQrCodesSubTabs({
  siteId,
  guestChargingEnabled,
}: SiteQrCodesTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const [sub, setSub] = useTab('static', 'sub');
  return (
    <Tabs value={sub === 'dynamic' ? 'dynamic' : 'static'} onValueChange={setSub}>
      <TabsList>
        <TabsTrigger value="static">{t('sites.qrTabStatic')}</TabsTrigger>
        <TabsTrigger value="dynamic">{t('sites.qrTabDynamic')}</TabsTrigger>
      </TabsList>
      <TabsContent value="static">
        <SiteQrCodesList siteId={siteId} guestChargingEnabled={guestChargingEnabled} />
      </TabsContent>
      <TabsContent value="dynamic">
        <SiteDynamicQrPanel siteId={siteId} />
      </TabsContent>
    </Tabs>
  );
}

function SiteQrCodesList({ siteId, guestChargingEnabled }: SiteQrCodesTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const {
    data: stations,
    page,
    totalPages,
    setPage,
    isLoading,
    isError,
    refetch,
  } = usePaginatedQuery<Station>(
    ['sites', siteId, 'qr-stations'],
    `/v1/sites/${encodeURIComponent(siteId)}/stations`,
  );

  return (
    <>
      <TabPanel
        title={t('sites.staticQrCodes')}
        description={t('sites.qrCodesDescription')}
        isLoading={isLoading}
        isError={isError}
        onRetry={refetch}
        isEmpty={stations == null || stations.length === 0}
        emptyMessage={t('sites.noStationsAtSite')}
        bodyClassName={guestChargingEnabled ? 'p-0' : undefined}
      >
        {!guestChargingEnabled && (
          <InfoNote tone="warning">
            {t('sites.qrCodesGuestOff', { setting: t('settings.guestChargingEnabled') })}
          </InfoNote>
        )}
      </TabPanel>
      {(stations ?? []).map((s) => (
        <TabPanel key={s.id} title={s.stationId}>
          <StationQrSection station={s} guestChargingEnabled={guestChargingEnabled} />
        </TabPanel>
      ))}
      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </>
  );
}
