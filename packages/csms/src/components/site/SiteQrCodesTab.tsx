// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { QrCodeCard } from '@/components/QrCodeCard';
import { Pagination } from '@/components/ui/pagination';
import { TabPanel } from '@/components/ui/tab-panel';
import { TabsContent } from '@/components/ui/tabs';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { api } from '@/lib/api';
import { EmptyState } from '@/components/ui/content-state';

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
  const { data: connectors } = useQuery({
    queryKey: ['stations', station.id, 'connectors'],
    queryFn: () => api.get<Evse[]>(`/v1/stations/${station.id}/connectors`),
  });

  if (connectors == null || connectors.length === 0) {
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
 * The site's QR codes, one card per station, paged on the server: its own
 * station query, so it never depends on the page the Stations tab shows.
 */
export function SiteQrCodesTab({
  siteId,
  guestChargingEnabled,
}: SiteQrCodesTabProps): React.JSX.Element {
  return (
    <TabsContent value="qr-codes">
      <SiteQrCodesList siteId={siteId} guestChargingEnabled={guestChargingEnabled} />
    </TabsContent>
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
        title={t('stations.qrCodes')}
        description={t('sites.qrCodesDescription')}
        isLoading={isLoading}
        isError={isError}
        onRetry={refetch}
        isEmpty={stations == null || stations.length === 0}
        emptyMessage={t('sites.noStationsAtSite')}
        bodyClassName="p-0"
      />
      {(stations ?? []).map((s) => (
        <TabPanel key={s.id} title={s.stationId}>
          <StationQrSection station={s} guestChargingEnabled={guestChargingEnabled} />
        </TabPanel>
      ))}
      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </>
  );
}
