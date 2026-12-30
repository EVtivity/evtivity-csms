// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useTab } from '@/hooks/use-tab';
import { stationAvailabilityActions } from '@/lib/station-availability-actions';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { DetailPage } from '@/components/ui/detail-page';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { CopyableId } from '@/components/copyable-id';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { AlertCircle, AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { ConnectorStatus } from '@/components/charts/ConnectorStatus';
import { StationCommands } from '@/components/StationCommands';
import { OcppMessageLog } from '@/components/OcppMessageLog';
import { StationSecurity } from '@/components/StationSecurity';
import { StationDisplayMessages } from '@/components/StationDisplayMessages';
import { StationCertificateCard } from '@/components/charger-certificates/StationCertificateCard';
import { StationCertificates } from '@/components/StationCertificates';
import { StationConfigDrift } from '@/components/StationConfigDrift';
import { StationLocalAuthList } from '@/components/StationLocalAuthList';
import { AuthorizeLogView } from '@/components/AuthorizeLogView';
import { ExplainButton } from '@/components/ai/ExplainButton';
import { RecordInsight } from '@/components/ai/insights/RecordInsight';
import { RecordInsightsTab } from '@/components/ai/insights/RecordInsightsTab';
import { MeterValuesTable } from '@/components/MeterValuesTable';
import { StationEventsTab } from '@/components/StationEventsTab';
import { StationConfigurationsTab } from '@/components/StationConfigurationsTab';
import { StationDataPlanCard } from '@/components/station/StationDataPlanCard';
import { StationPaymentTerminalsCard } from '@/components/payment-terminals/StationPaymentTerminalsCard';
import { usePaymentTerminalFeature } from '@/components/payment-terminals/payment-terminal-types';
import type { ChargingKind, DataPlan, DataPlanSource } from '@evtivity/lib/station-data-plan';
import { StationFirmwareTab } from '@/components/StationFirmwareTab';
import { StationChargingProfilesTab } from '@/components/StationChargingProfilesTab';
import { StationImages } from '@/components/StationImages';
import { StationSimulate } from '@/components/StationSimulate';
import { StationInfoTab } from '@/components/station/StationInfoTab';
import { StationConnectivityTab } from '@/components/station/StationConnectivityTab';
import { EntityMetricsTab } from '@/components/EntityMetricsTab';
import { StationSessionsTab } from '@/components/station/StationSessionsTab';
import { StationQrTab } from '@/components/station/StationQrTab';
import { StationPricingTab } from '@/components/station/StationPricingTab';
import { StationReservationsTab } from '@/components/station/StationReservationsTab';
import { StationSimulatorConflict } from '@/components/station/StationSimulatorConflict';
import { SiteTimeZone } from '@/lib/site-timezone';
import { useUserTimezone } from '@/lib/timezone';
import { api } from '@/lib/api';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { useReservationsShown } from '@/hooks/use-reservations-shown';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DisableButton } from '@/components/disable-button';
import { EnableButton } from '@/components/enable-button';
import { useToast } from '@/components/ui/toast';
import { getErrorMessage } from '@/lib/error-message';
import { StationStatusBadge } from '@/components/StationStatusBadge';
import { StationChargingNeedsTab } from '@/components/StationChargingNeedsTab';
import { useHasPermission } from '@/lib/auth';
import { LoadingLogo } from '@/components/loading-logo';
import type { StationUnit } from '@/lib/station-units';
import { StationOnlineBadge } from '@/components/StationOnlineBadge';
import {
  StationLocalControllerAction,
  StationLocalControllerNotice,
} from '@/components/local-controllers/StationLocalController';

interface Station {
  id: string;
  stationId: string;
  siteId: string | null;
  siteName: string | null;
  vendorName: string | null;
  model: string | null;
  serialNumber: string | null;
  firmwareVersion: string | null;
  unitCount?: number | undefined;
  usesUnits?: boolean | undefined;
  iccid: string | null;
  imsi: string | null;
  availability: string;
  onboardingStatus: string;
  deletable?: boolean;
  status: string;
  statusReason: string | null;
  disabledReason: string | null;
  firmwareState: string | null;
  reportedStatus: string | null;
  isOnline: boolean;
  /** Offline while its Local Controller is offline. */
  offlineViaLocalController?: boolean;
  isSimulator: boolean;
  simulatorConflictAt: string | null;
  kind?: 'station' | 'local_controller';
  localControllerId?: string | null;
  localControllerStationId?: string | null;
  localControllerReportedAt?: string | null;
  lastHeartbeat: string | null;
  ocppProtocol: string | null;
  securityProfile: number;
  pendingSecurityProfile: number | null;
  hasPassword: boolean;
  certificateSignIn: 'yes' | 'no' | 'unknown';
  offeredPassword: { since: string; restartNeeded: boolean } | null;
  latitude: string | null;
  longitude: string | null;
  reservationsEnabled: boolean;
  portalListed: boolean;
  siteHoursOfOperation: string | null;
  siteTimezone: string | null;
  siteFreeVendEnabled: boolean;
  underMaintenance?: boolean;
  dataPlan: DataPlan | null;
  effectiveDataPlan: DataPlan;
  dataPlanSource: DataPlanSource;
  chargingKind: ChargingKind;
  createdAt: string;
  updatedAt: string;
}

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
  unitId?: string | null;
  unitName?: string | null;
  connectors: Connector[];
}

export function StationDetail(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const userTimezone = useUserTimezone();
  const queryClient = useQueryClient();
  const [detailsTab, setDetailsTab] = useTab('info');
  useEffect(() => {
    if (detailsTab === 'charging-profiles') setDetailsTab('smart-charging');
  }, [detailsTab, setDetailsTab]);
  const { t } = useTranslation();
  const canReadAuthorizeLog = useHasPermission('tokens:read');
  const canReadSessions = useHasPermission('sessions:read');
  const canReadAudit = useHasPermission('audit:read');
  const canReadCertificates = useHasPermission('certificates:read');
  const canWriteStations = useHasPermission('stations:write');
  const { toast } = useToast();
  const [availabilityConfirm, setAvailabilityConfirm] = useState<
    'available' | 'unavailable' | null
  >(null);
  const [rejectConfirmOpen, setRejectConfirmOpen] = useState(false);

  const {
    flags: {
      guestChargingEnabled,
      aiInsightsEnabled,
      simEnabled,
      simStationSignalEnabled,
      localControllerEnabled,
    },
  } = useFeatureFlags();
  const reservationsShown = useReservationsShown();
  const showInsightsTab = useHasPermission('aiInsights:read') && aiInsightsEnabled;
  const canReadTerminals = useHasPermission('paymentTerminals:read');
  const canReadSmartCharging = useHasPermission('smartCharging:read');
  const { available: terminalsAvailable } = usePaymentTerminalFeature();
  const showTerminalsTab = canReadTerminals && terminalsAvailable;

  const {
    data: station,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['stations', id],
    queryFn: () => api.get<Station>(`/v1/stations/${id ?? ''}`),
    enabled: id != null,
  });

  const {
    data: connectorsData,
    isLoading: connectorsLoading,
    isLoadingError: connectorsError,
    refetch: refetchConnectors,
  } = useQuery({
    queryKey: ['stations', id, 'connectors'],
    queryFn: () => api.get<Evse[]>(`/v1/stations/${id ?? ''}/connectors`),
    enabled: id != null,
  });

  const {
    data: units,
    isLoading: unitsLoading,
    isLoadingError: unitsError,
    refetch: refetchUnits,
  } = useQuery({
    queryKey: ['stations', id, 'units'],
    queryFn: () => api.get<StationUnit[]>(`/v1/stations/${id ?? ''}/units`),
    enabled: id != null,
  });

  // Approve, reject and unblock: a refused change (another operator acted
  // first) is shown, and the station reloads either way.
  function onboardingMutationOptions(
    successKey:
      | 'stations.approvedSuccess'
      | 'stations.rejectedSuccess'
      | 'stations.unblockedSuccess',
  ) {
    return {
      onSuccess: () => {
        toast({ variant: 'success', title: t(successKey) });
      },
      onSettled: () => {
        void queryClient.invalidateQueries({ queryKey: ['stations'] });
      },
    };
  }

  const approveMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () => api.post(`/v1/stations/${id ?? ''}/approve`, {}),
    ...onboardingMutationOptions('stations.approvedSuccess'),
  });

  const rejectMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () => api.post(`/v1/stations/${id ?? ''}/reject`, {}),
    ...onboardingMutationOptions('stations.rejectedSuccess'),
  });

  const availabilityMutation = useMutation({
    mutationFn: (availability: 'available' | 'unavailable') =>
      api.patch(`/v1/stations/${id ?? ''}`, { availability }),
    onSuccess: (_data, availability) => {
      void queryClient.invalidateQueries({ queryKey: ['stations'] });
      toast({
        variant: 'success',
        title: t(
          availability === 'unavailable' ? 'stations.disabledSuccess' : 'stations.enabledSuccess',
        ),
      });
      setAvailabilityConfirm(null);
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  const unblockMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () => api.post(`/v1/stations/${id ?? ''}/unblock`, {}),
    ...onboardingMutationOptions('stations.unblockedSuccess'),
  });

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (station == null) {
    return (
      <DetailLoadError
        backTo="/stations"
        title={t('stations.title')}
        error={error}
        onRetry={refetch}
      />
    );
  }

  const siteTimezone = station.siteTimezone ?? userTimezone;
  const availabilityActions = stationAvailabilityActions(station);
  const explainContext = { kind: 'station' as const, id: station.id, label: station.stationId };

  // One row that scrolls, tabs on one subject side by side. Each tab keeps its address (?tab=).
  const tab = (value: string, label: string, show = true) => (show ? [{ value, label }] : []);
  const isOcpp16 = station.ocppProtocol === 'ocpp1.6';
  const tabs = [
    ...tab('info', t('common.details')),
    ...tab('images', t('stations.images')),
    ...tab('metrics', t('stations.metrics')),
    ...tab('sessions', t('sessions.title'), canReadSessions),
    ...tab('connectors', t('stations.evseConnectorsTab')),
    ...tab('meter-values', t('sessions.meterValuesTab')),
    ...tab('smart-charging', t('stations.smartChargingTab'), canReadSmartCharging),
    ...tab('charging-needs', t('stations.chargingNeedsTab'), !isOcpp16),
    ...tab('reservations', t('reservations.title'), reservationsShown),
    ...tab('commands', t('stations.ocppCommands')),
    ...tab('simulate', t('simulate.tab'), station.isSimulator && canWriteStations),
    ...tab('messages', t('stations.displayMessages'), !isOcpp16),
    ...tab('events', t('stations.events'), !isOcpp16),
    ...tab('payment-terminals', t('paymentTerminals.title'), showTerminalsTab),
    ...tab('qr', t('stations.qrCodes')),
    ...tab('pricing', t('stations.pricing')),
    ...tab('local-auth', t('stations.localAuthList'), canReadAuthorizeLog),
    ...tab('authorize-log', t('tokens.authorizeLog'), canReadAuthorizeLog),
    ...tab('connectivity', t('stations.sim.tab'), simEnabled),
    ...tab('configurations', t('stations.configurations')),
    ...tab('data-plan', t('dataPlan.title')),
    ...tab('firmware-history', t('stations.firmwareUpdates')),
    ...tab('security', t('stations.security')),
    ...tab('certificates', t('pnc.certificates'), canReadCertificates),
    ...tab('ai-insights', t('aiInsights.list.title'), showInsightsTab),
    ...tab('history', t('audit.history'), canReadAudit),
  ];

  return (
    <SiteTimeZone timezone={station.siteTimezone}>
      <DetailPage
        backTo="/stations"
        title={station.stationId}
        subtitle={<CopyableId id={station.id} />}
        badges={
          <>
            <StationOnlineBadge
              isOnline={station.isOnline}
              viaLocalController={station.offlineViaLocalController === true}
            />
            <StationStatusBadge status={station.status} statusReason={station.statusReason} />
            {station.isSimulator && <Badge variant="info">{t('stations.simulator')}</Badge>}
            {station.siteFreeVendEnabled && <Badge variant="info">{t('stations.freeVend')}</Badge>}
            {station.onboardingStatus === 'pending' && (
              <Badge variant="warning">{t('status.pending')}</Badge>
            )}
            {station.onboardingStatus === 'blocked' && (
              <Badge variant="destructive">{t('status.blocked')}</Badge>
            )}
          </>
        }
        nav={<EntityNavButtons resource="stations" basePath="/stations" currentId={id} />}
        actions={
          <>
            {(!station.isOnline || station.status === 'faulted') && (
              <ExplainButton context={explainContext} size="header" />
            )}
            {canWriteStations && localControllerEnabled && (
              <StationLocalControllerAction
                station={station}
                onChanged={() => {
                  void queryClient.invalidateQueries({ queryKey: ['stations', id] });
                }}
              />
            )}
            {canWriteStations && availabilityActions.enable && (
              <EnableButton
                access="stations:write"
                label={t('stations.enableStation')}
                size="header"
                onClick={() => {
                  setAvailabilityConfirm('available');
                }}
              />
            )}
            {canWriteStations && availabilityActions.disable && (
              <DisableButton
                access="stations:write"
                label={t('stations.disableStation')}
                size="header"
                onClick={() => {
                  setAvailabilityConfirm('unavailable');
                }}
              />
            )}
          </>
        }
      >
        <ConfirmDialog
          open={availabilityConfirm != null}
          onOpenChange={(open) => {
            if (!open) setAvailabilityConfirm(null);
          }}
          title={
            availabilityConfirm === 'available'
              ? t('stations.enableStationTitle')
              : t('stations.disableStationTitle')
          }
          description={
            availabilityConfirm === 'available'
              ? t(
                  station.underMaintenance === true
                    ? 'stations.enableStationInMaintenance'
                    : 'stations.enableStationDescription',
                )
              : t('stations.disableStationDescription')
          }
          confirmLabel={
            availabilityConfirm === 'available'
              ? t('stations.enableStation')
              : t('stations.disableStation')
          }
          variant={availabilityConfirm === 'available' ? 'default' : 'destructive'}
          isPending={availabilityMutation.isPending}
          onConfirm={() => {
            if (availabilityConfirm != null) availabilityMutation.mutate(availabilityConfirm);
            return false;
          }}
        />

        <ConfirmDialog
          open={rejectConfirmOpen}
          onOpenChange={setRejectConfirmOpen}
          title={t('stations.rejectStationTitle')}
          description={t('stations.rejectStationDescription')}
          confirmLabel={t('stations.reject')}
          variant="destructive"
          isPending={rejectMutation.isPending}
          onConfirm={() => {
            rejectMutation.mutate(undefined, {
              onSettled: () => {
                setRejectConfirmOpen(false);
              },
            });
            return false;
          }}
        />

        {localControllerEnabled && <StationLocalControllerNotice station={station} />}

        {station.isSimulator && station.simulatorConflictAt != null && (
          <StationSimulatorConflict
            stationDbId={station.id}
            stationId={station.stationId}
            conflictAt={station.simulatorConflictAt}
            timezone={siteTimezone}
          />
        )}

        {station.onboardingStatus === 'pending' && (
          <Alert variant="warning" className="flex-col items-stretch sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <AlertDescription>
                {canWriteStations
                  ? t('stations.pendingApproval')
                  : t('stations.pendingApprovalReadOnly')}
              </AlertDescription>
            </div>
            {canWriteStations && (
              <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0 sm:shrink-0">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setRejectConfirmOpen(true);
                  }}
                  disabled={rejectMutation.isPending}
                >
                  {t('stations.reject')}
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    approveMutation.mutate();
                  }}
                  disabled={approveMutation.isPending}
                >
                  {t('stations.approve')}
                </Button>
              </div>
            )}
          </Alert>
        )}
        {station.onboardingStatus === 'blocked' && (
          <Alert variant="destructive" className="justify-between">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <AlertDescription>
                {canWriteStations ? t('stations.blockedInfo') : t('stations.blockedInfoReadOnly')}
              </AlertDescription>
            </div>
            {canWriteStations && (
              <Button
                size="sm"
                className="shrink-0"
                onClick={() => {
                  unblockMutation.mutate();
                }}
                disabled={unblockMutation.isPending}
              >
                {t('stations.unblock')}
              </Button>
            )}
          </Alert>
        )}

        {showInsightsTab && (
          <RecordInsight
            filter={{ stationId: station.id }}
            onOpen={() => {
              setDetailsTab('ai-insights');
            }}
          />
        )}

        <Tabs value={detailsTab} onValueChange={setDetailsTab}>
          <TabsList>
            {tabs.map(({ value, label }) => (
              <TabsTrigger key={value} value={value}>
                {label}
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="info">
            <StationInfoTab
              station={station}
              stationId={id ?? ''}
              siteTimezone={siteTimezone}
              simEnabled={simEnabled}
            />
          </TabsContent>

          <TabsContent value="images">
            <StationImages stationId={id ?? ''} />
          </TabsContent>

          <TabsContent value="metrics">
            <EntityMetricsTab kind="station" id={id ?? ''} />
          </TabsContent>

          {canReadSessions && (
            <TabsContent value="sessions">
              <StationSessionsTab stationId={id ?? ''} timezone={siteTimezone} />
            </TabsContent>
          )}

          <TabsContent value="connectors">
            <ConnectorStatus
              data={connectorsData}
              isLoading={connectorsLoading || unitsLoading}
              isError={connectorsError}
              unitsError={unitsError}
              onRetry={() => {
                void refetchConnectors();
                void refetchUnits();
              }}
              stationId={station.id}
              stationOcppId={station.stationId}
              ocppProtocol={station.ocppProtocol}
              isOnline={station.isOnline}
              isSimulator={station.isSimulator}
              units={units}
              usesUnits={station.usesUnits}
              stationStatus={station.status}
              statusReason={station.statusReason}
            />
          </TabsContent>

          {showTerminalsTab && (
            <TabsContent value="payment-terminals">
              <StationPaymentTerminalsCard stationId={station.id} />
            </TabsContent>
          )}

          <TabsContent value="commands">
            <StationCommands
              stationId={station.stationId}
              ocppProtocol={station.ocppProtocol}
              isLocalController={station.kind === 'local_controller'}
            />
            <OcppMessageLog stationDbId={station.id} timezone={siteTimezone} />
          </TabsContent>

          {simEnabled && (
            <TabsContent value="connectivity">
              <StationConnectivityTab
                stationId={id ?? ''}
                iccid={station.iccid}
                timezone={siteTimezone}
                stationSignalEnabled={simStationSignalEnabled}
              />
            </TabsContent>
          )}

          <TabsContent value="security">
            <StationSecurity
              stationId={station.stationId}
              stationDbId={station.id}
              securityProfile={station.securityProfile}
              pendingSecurityProfile={station.pendingSecurityProfile}
              hasPassword={station.hasPassword}
              certificateSignIn={station.certificateSignIn}
              offeredPassword={station.offeredPassword}
              isOnline={station.isOnline}
              timezone={siteTimezone}
              ocppProtocol={station.ocppProtocol}
            />
          </TabsContent>

          {canReadCertificates && (
            <TabsContent value="certificates">
              <StationCertificateCard stationId={station.id} timezone={siteTimezone} />
              <StationCertificates stationId={station.id} ocppProtocol={station.ocppProtocol} />
            </TabsContent>
          )}

          {station.ocppProtocol !== 'ocpp1.6' && (
            <TabsContent value="messages">
              <StationDisplayMessages
                stationId={station.id}
                isOnline={station.isOnline}
                timezone={siteTimezone}
                ocppProtocol={station.ocppProtocol}
              />
            </TabsContent>
          )}

          <TabsContent value="meter-values">
            <MeterValuesTable
              queryKey={['stations', station.id, 'meter-values']}
              url={`/v1/stations/${station.id}/standalone-meter-values`}
              description={t('stations.meterValuesDescription')}
            />
          </TabsContent>

          <TabsContent value="events">
            <StationEventsTab stationId={station.id} timezone={siteTimezone} />
          </TabsContent>

          <TabsContent value="configurations">
            <StationConfigDrift
              stationId={station.id}
              ocppProtocol={station.ocppProtocol}
              isOnline={station.isOnline}
            />
            <StationConfigurationsTab
              stationId={station.id}
              stationOcppId={station.stationId}
              isOnline={station.isOnline}
              ocppProtocol={station.ocppProtocol}
            />
          </TabsContent>

          <TabsContent value="data-plan">
            <StationDataPlanCard station={station} />
          </TabsContent>

          <TabsContent value="firmware-history">
            <StationFirmwareTab stationId={station.id} timezone={siteTimezone} />
          </TabsContent>

          {canReadSmartCharging && (
            <TabsContent value="smart-charging">
              <StationChargingProfilesTab
                stationId={station.id}
                timezone={siteTimezone}
                isOnline={station.isOnline}
                ocppProtocol={station.ocppProtocol}
              />
            </TabsContent>
          )}

          {station.ocppProtocol !== 'ocpp1.6' && (
            <TabsContent value="charging-needs">
              <StationChargingNeedsTab
                stationId={station.id}
                isOnline={station.isOnline}
                timezone={siteTimezone}
                ocppProtocol={station.ocppProtocol}
              />
            </TabsContent>
          )}

          <TabsContent value="qr">
            <StationQrTab
              stationId={id ?? ''}
              stationOcppId={station.stationId}
              guestChargingEnabled={guestChargingEnabled}
              ocppProtocol={station.ocppProtocol}
              isOnline={station.isOnline}
              portalListed={station.portalListed}
            />
          </TabsContent>

          <TabsContent value="pricing">
            <StationPricingTab
              stationId={id ?? ''}
              siteTimezone={station.siteTimezone ?? undefined}
            />
          </TabsContent>

          {canReadAuthorizeLog && (
            <TabsContent value="local-auth">
              <StationLocalAuthList
                stationId={station.id}
                isOnline={station.isOnline}
                timezone={siteTimezone}
              />
            </TabsContent>
          )}

          {canReadAuthorizeLog && (
            <TabsContent value="authorize-log">
              <AuthorizeLogView
                title={t('tokens.authorizeLog')}
                fixedFilters={{ stationId: station.stationId }}
                hideStationColumn
              />
            </TabsContent>
          )}

          {reservationsShown && (
            <TabsContent value="reservations">
              <StationReservationsTab station={station} timezone={siteTimezone} />
            </TabsContent>
          )}

          {station.isSimulator && canWriteStations && (
            <TabsContent value="simulate">
              <StationSimulate
                stationId={station.stationId}
                evseIds={connectorsData?.map((e) => e.evseId) ?? [1]}
                evses={connectorsData}
                isOnline={station.isOnline}
                ocppProtocol={station.ocppProtocol}
              />
            </TabsContent>
          )}

          {showInsightsTab && (
            <TabsContent value="ai-insights">
              <RecordInsightsTab filter={{ stationId: station.id }} />
            </TabsContent>
          )}
          <TabsContent value="history">
            <EntityHistoryTab entityType="station" entityId={station.id} />
          </TabsContent>
        </Tabs>
      </DetailPage>
    </SiteTimeZone>
  );
}
