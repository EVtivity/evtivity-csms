// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import { Link } from 'react-router';
import { EntityLink } from '@/components/entity-link';
import { QrCodeCard } from '@/components/QrCodeCard';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { TabPanel } from '@/components/ui/tab-panel';
import { api } from '@/lib/api';
import { StationPortalListingCard } from '@/components/station/StationPortalListingCard';
import { StationWebPaymentsCard } from '@/components/station/StationWebPaymentsCard';

interface Connector {
  connectorId: number;
  connectorType: string | null;
  maxPowerKw: number | null;
  maxCurrentAmps: number | null;
  status: string;
  isIdling?: boolean;
}

interface Evse {
  evseId: number;
  status: string;
  connectors: Connector[];
}

export interface StationQrTabProps {
  stationId: string;
  stationOcppId: string;
  guestChargingEnabled: boolean;
  ocppProtocol: string | null;
  isOnline: boolean;
  portalListed: boolean;
}

export function StationQrTab({
  stationId,
  stationOcppId,
  guestChargingEnabled,
  ocppProtocol,
  isOnline,
  portalListed,
}: StationQrTabProps): React.JSX.Element {
  const { t } = useTranslation();

  const {
    data: connectorsData,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['stations', stationId, 'connectors'],
    queryFn: () => api.get<Evse[]>(`/v1/stations/${stationId}/connectors`),
  });

  return (
    <div className="space-y-6">
      <StationPortalListingCard stationId={stationId} portalListed={portalListed} />
      <TabPanel
        title={t('stations.qrCodes')}
        isLoading={isLoading}
        isError={isError}
        onRetry={() => {
          void refetch();
        }}
        isEmpty={connectorsData == null || connectorsData.length === 0}
        emptyMessage={t('charts.noEvsesConfigured')}
      >
        {connectorsData != null && connectorsData.length > 0 && (
          <>
            <p className="mb-4 text-sm text-muted-foreground">{t('stations.qrCodesDescription')}</p>
            <Alert variant="info" className="mb-4">
              <Info className="h-4 w-4" />
              <AlertDescription>
                <Trans
                  i18nKey="stations.qrCodesHardwareNote"
                  components={{
                    configTab: (
                      <EntityLink
                        to={`/stations/${stationId}?tab=configurations`}
                        className="font-medium underline"
                      />
                    ),
                    templates: (
                      <Link to="/settings?tab=configuration" className="font-medium underline" />
                    ),
                  }}
                />
              </AlertDescription>
            </Alert>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-6">
              {connectorsData.map((evse) => (
                <QrCodeCard
                  key={evse.evseId}
                  stationOcppId={stationOcppId}
                  evseId={evse.evseId}
                  guestChargingEnabled={guestChargingEnabled}
                />
              ))}
            </div>
          </>
        )}
      </TabPanel>
      <StationWebPaymentsCard
        stationId={stationId}
        ocppProtocol={ocppProtocol}
        isOnline={isOnline}
      />
    </div>
  );
}
