// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { Link } from 'react-router';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DetachButton } from '@/components/detach-button';
import { ResetButton } from '@/components/reset-button';
import { VerifyButton } from '@/components/verify-button';
import { Button, buttonVariants } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { TabPanel } from '@/components/ui/tab-panel';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { SimConnectivityCard } from '@/components/sim/SimConnectivityCard';
import { SimProviderStatus } from '@/components/sim/SimProviderStatus';
import { SimRefreshRangeDialog } from '@/components/sim/SimRefreshControls';
import { SimTimelineCard } from '@/components/sim/SimTimelineCard';
import {
  providerName,
  resetSuccessKey,
  simErrorMessage,
  stationSimKey,
  useStationSim,
  type StationSimAttachment,
  type StationSimStatus,
} from '@/components/sim/sim-connectivity';
import { useSimRefresh, type SimRefreshController } from '@/components/sim/use-sim-refresh';
import { api, getApiErrorCode } from '@/lib/api';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { useRoleCeilingAllows } from '@/lib/permission-ceiling';
import { getErrorMessage } from '@/lib/error-message';
import { SimStationCard } from './SimStationCard';
import { SimChangedNotice, StationSimHistory } from './StationSimHistory';

interface StationConnectivityTabProps {
  stationId: string;
  /** The ICCID the station reported or an operator entered. */
  iccid: string | null;
  timezone: string;
  /** Station signal reads are on: a Refresh also sends one OCPP request to the station. */
  stationSignalEnabled: boolean;
}

export function StationConnectivityTab({
  stationId,
  iccid,
  timezone,
  stationSignalEnabled,
}: StationConnectivityTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const {
    data: sim,
    isLoading,
    isLoadingError: isError,
    error,
    refetch,
  } = useStationSim(stationId);

  if (isLoading || isError || sim == null) {
    return (
      <TabPanel
        title={t('stations.sim.tab')}
        isLoading={isLoading}
        isError
        errorMessage={getErrorMessage(error, t, 'common.loadError')}
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }
  return (
    <ConnectivityContent
      stationId={stationId}
      iccid={iccid}
      timezone={timezone}
      stationSignalEnabled={stationSignalEnabled}
      sim={sim}
    />
  );
}

function ConnectivityContent({
  stationId,
  iccid,
  timezone,
  stationSignalEnabled,
  sim,
}: StationConnectivityTabProps & { sim: StationSimStatus }): React.JSX.Element {
  const { t } = useTranslation();
  const controller = useSimRefresh({ kind: 'station', stationId }, sim);
  // The refresh asks the station and the SIM provider: the role ceiling must allow station writes.
  const canRefresh = useRoleCeilingAllows('stations:write');

  return (
    <div className="space-y-6">
      <SimChangedNotice history={sim.simHistory ?? []} iccid={iccid} timezone={timezone} />

      <SimCard
        stationId={stationId}
        iccid={iccid}
        timezone={timezone}
        sim={sim}
        controller={controller}
        refreshHint={
          canRefresh
            ? stationSignalEnabled
              ? t('stations.sim.refreshHint')
              : t('stations.sim.refreshHintProviderOnly')
            : null
        }
        onLookUpAgain={
          canRefresh
            ? () => {
                controller.refreshWithDays(true);
              }
            : undefined
        }
      />

      <StationSimHistory history={sim.simHistory ?? []} timezone={timezone} />

      {sim.station != null && (
        <SimStationCard stationId={stationId} timezone={timezone} station={sim.station} />
      )}

      <SimTimelineCard
        controller={controller}
        timezone={timezone}
        lastFetchedAt={sim.lastFetchedAt}
        reportingDelayHours={sim.reportingDelayHours}
        disabledReason={canRefresh ? null : t('common.noAccess')}
      />

      <SimRefreshRangeDialog controller={controller} />
    </div>
  );
}

/** Errors after which the SIM shown is out of date: the status is read again. */
const STALE_SIM_CODES = new Set([
  'SIM_ATTACHMENT_CHANGED',
  'SIM_INACTIVE',
  'SIM_ATTACHMENT_NOT_CONFIRMED',
]);

/** Where the ICCID of an attachment came from, in plain words, with the person when known. */
function attachmentSourceText(attachment: StationSimAttachment, t: TFunction): string {
  if (attachment.source === 'reported') return t('stations.sim.confirmSource.reported');
  const name = attachment.attachedBy?.name ?? null;
  return name == null
    ? t(`stations.sim.confirmSource.${attachment.source}Unknown`)
    : t(`stations.sim.confirmSource.${attachment.source}`, { name });
}

/**
 * The one Connectivity card: the Refresh controls, the fetched time and the
 * result on top, the provider status with its actions or the empty state below.
 */
function SimCard({
  stationId,
  iccid,
  timezone,
  sim,
  controller,
  refreshHint,
  onLookUpAgain,
}: {
  stationId: string;
  iccid: string | null;
  timezone: string;
  sim: StationSimStatus;
  controller: SimRefreshController;
  /** What a Refresh reads; null for a viewer whose role may not refresh (no controls). */
  refreshHint: string | null;
  /** Looks the SIM up again; left out for a viewer whose role may not refresh. */
  onLookUpAgain?: (() => void) | undefined;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('stations:write');
  const canReadSims = useHasPermission('sims:read');
  const allSites = useHasAllSiteAccess();
  const canReadIntegrations = useHasPermission('settings.integrations:read') && allSites;
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [detachOpen, setDetachOpen] = useState(false);
  const lookingUp = controller.refresh.isPending;
  const card = (content: {
    children: React.ReactNode;
    actions?: React.ReactNode;
    statusFetchedAt?: string | null;
  }): React.JSX.Element => (
    <SimConnectivityCard
      title={t('stations.sim.tab')}
      controller={controller}
      refresh={refreshHint == null ? null : { hint: refreshHint }}
      statusFetchedAt={content.statusFetchedAt}
      timezone={timezone}
      actions={content.actions}
    >
      {content.children}
    </SimConnectivityCard>
  );

  const reloadOnStale = (err: unknown): void => {
    const code = getApiErrorCode(err);
    if (code != null && STALE_SIM_CODES.has(code)) {
      void queryClient.invalidateQueries({ queryKey: stationSimKey(stationId) });
    }
  };

  const confirm = useMutation({
    // The attachment the dialog shows: one that changed since is refused, never confirmed.
    mutationFn: (attachmentId: number) =>
      api.post(`/v1/stations/${stationId}/sim/attachment/confirm`, { attachmentId }),
    onSuccess: () => {
      setConfirmOpen(false);
      toast({ variant: 'success', title: t('stations.sim.confirmSuccess') });
      void queryClient.invalidateQueries({ queryKey: stationSimKey(stationId) });
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: simErrorMessage(err, t) });
      // The dialog stays open on the reloaded attachment, so the person sees what they confirm.
      reloadOnStale(err);
    },
  });

  const detach = useMutation({
    mutationFn: () => api.delete(`/v1/stations/${stationId}/sim/attachment`),
    onSuccess: () => {
      setDetachOpen(false);
      toast({ variant: 'success', title: t('stations.sim.detachSimSuccess') });
      void queryClient.invalidateQueries({ queryKey: stationSimKey(stationId) });
      void queryClient.invalidateQueries({ queryKey: ['sims'] });
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: simErrorMessage(err, t) });
    },
  });

  const reset = useMutation({
    mutationFn: () => api.post(`/v1/stations/${stationId}/sim/network-reset`, {}),
    onSuccess: (reply) => {
      setResetOpen(false);
      toast({ variant: 'success', title: t(resetSuccessKey(reply)) });
      void queryClient.invalidateQueries({ queryKey: stationSimKey(stationId) });
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: simErrorMessage(err, t) });
      reloadOnStale(err);
    },
  });

  if (sim.provider == null) {
    // Only an all-site user is sure to see a SIM that is not attached here; the SIM list finds it by the ICCID.
    const findSim =
      canReadSims && allSites && iccid != null ? (
        <Link
          to={`/sims?search=${encodeURIComponent(iccid)}`}
          className="text-sm text-link hover:underline"
        >
          {t('stations.sim.findSim')}
        </Link>
      ) : null;
    return card({
      children: (
        <div className="space-y-3 text-center" data-testid={`sim-empty-${sim.reason ?? ''}`}>
          {sim.reason === 'no_iccid' && (
            <>
              <p className="text-sm text-muted-foreground">{t('stations.sim.emptyNoIccid')}</p>
              <Link to="?tab=info" className={buttonVariants({ variant: 'link', size: 'inline' })}>
                {t('stations.sim.goToDetails')}
              </Link>
            </>
          )}
          {sim.reason === 'no_provider_configured' && (
            <>
              <p className="text-sm text-muted-foreground">{t('stations.sim.emptyNoProvider')}</p>
              {canReadIntegrations && (
                <Link
                  to="/settings?tab=integrations&sub=simProviders"
                  className={buttonVariants({ variant: 'link', size: 'inline' })}
                >
                  {t('stations.sim.goToSettings')}
                </Link>
              )}
            </>
          )}
          {sim.reason === 'not_looked_up' && (
            <p className="text-sm text-muted-foreground">{t('stations.sim.notFetchedYet')}</p>
          )}
          {sim.reason === 'not_found' && (
            <>
              <p className="text-sm text-muted-foreground">{t('stations.sim.emptyNotFound')}</p>
              {onLookUpAgain != null && (
                <Button variant="outline" disabled={lookingUp} onClick={onLookUpAgain}>
                  {t('stations.sim.lookUpAgain')}
                </Button>
              )}
            </>
          )}
          {sim.reason === 'attached_elsewhere' && (
            <>
              <p className="text-sm text-muted-foreground">
                {t('stations.sim.emptyAttachedElsewhere')}
              </p>
              {findSim}
            </>
          )}
          {sim.reason === 'sim_inactive' && (
            <>
              <p className="text-sm text-muted-foreground">{t('stations.sim.emptySimInactive')}</p>
              {findSim}
            </>
          )}
        </div>
      ),
    });
  }

  const provider = providerName(sim.provider);
  const attachment = sim.attachment;
  const confirmed = attachment?.confirmedAt != null;
  const canReset = canWrite && sim.capabilities?.networkReset === true;
  // A site-restricted user sees a SIM only through a confirmed attachment.
  const viewSimId =
    canReadSims && attachment != null && (confirmed || allSites) ? attachment.simId : null;
  const na = t('common.na');
  const resetButton = (disabled: boolean): React.JSX.Element => (
    <ResetButton
      access="stations:write"
      label={t('stations.sim.resetNetwork')}
      disabled={disabled}
      onClick={() => {
        setResetOpen(true);
      }}
    />
  );

  return card({
    statusFetchedAt: sim.statusFetchedAt,
    actions: (
      <>
        {attachment != null && !confirmed && canWrite && allSites && (
          <VerifyButton
            access="stations:write"
            label={t('stations.sim.confirmSim')}
            onClick={() => {
              setConfirmOpen(true);
            }}
          />
        )}
        {canReset &&
          (confirmed ? (
            resetButton(false)
          ) : (
            <DisabledWithReason
              reason={t('stations.sim.resetNeedsConfirm')}
              testId="sim-reset-disabled"
            >
              {resetButton(true)}
            </DisabledWithReason>
          ))}
        {canWrite && attachment != null && (
          <DetachButton
            access="stations:write"
            label={t('stations.sim.detachSim')}
            onClick={() => {
              setDetachOpen(true);
            }}
          />
        )}
      </>
    ),
    children: (
      <>
        <SimProviderStatus
          provider={sim.provider}
          capabilities={sim.capabilities}
          status={sim.status}
          network={sim.network}
          recentAlerts={sim.recentAlerts}
          showRecentAlerts={confirmed}
          timezone={timezone}
          notice={
            <>
              {!confirmed && (
                <Alert variant="warning">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription>
                    {t('stations.sim.unconfirmedNotice', { provider })}
                  </AlertDescription>
                </Alert>
              )}
              {viewSimId != null && (
                <p>
                  <EntityLink
                    fallback={null}
                    to={`/sims/${encodeURIComponent(viewSimId)}`}
                    className="text-sm text-link hover:underline"
                  >
                    {t('stations.sim.viewSim')}
                  </EntityLink>
                </p>
              )}
            </>
          }
        />
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          variant="default"
          title={t('stations.sim.confirmSim')}
          description={t('stations.sim.confirmDescription', {
            iccid: iccid ?? na,
            provider,
          })}
          confirmLabel={t('stations.sim.confirmSim')}
          isPending={confirm.isPending}
          onConfirm={() => {
            if (attachment != null) confirm.mutate(attachment.id);
            return false;
          }}
        >
          {attachment != null && (
            <p className="text-sm text-muted-foreground" data-testid="sim-confirm-source">
              {attachmentSourceText(attachment, t)}
            </p>
          )}
        </ConfirmDialog>
        <ConfirmDialog
          open={resetOpen}
          onOpenChange={setResetOpen}
          title={t('stations.sim.resetNetwork')}
          description={t('stations.sim.resetDescription')}
          confirmLabel={t('stations.sim.resetNetwork')}
          isPending={reset.isPending}
          onConfirm={() => {
            reset.mutate();
            return false;
          }}
        />
        <ConfirmDialog
          open={detachOpen}
          onOpenChange={setDetachOpen}
          title={t('stations.sim.detachSim')}
          description={t('stations.sim.detachSimDescription')}
          confirmLabel={t('stations.sim.detachSim')}
          isPending={detach.isPending}
          onConfirm={() => {
            detach.mutate();
            return false;
          }}
        />
      </>
    ),
  });
}
