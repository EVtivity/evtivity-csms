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
  simResetErrorMessage,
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
  'SIM_NOT_FOUND',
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
  // Changing the SIM of a station needs the right to SIMs as well, as on the page of the SIM.
  const canWriteStations = useHasPermission('stations:write');
  const canWriteSims = useHasPermission('sims:write');
  const canWrite = canWriteStations && canWriteSims;
  const canReadSims = useHasPermission('sims:read');
  const allSites = useHasAllSiteAccess();
  const canReadIntegrations = useHasPermission('settings.integrations:read') && allSites;
  // The attachment the person has in front of them in the window; null while it is closed.
  const [confirmFor, setConfirmFor] = useState<number | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [detachFor, setDetachFor] = useState<number | null>(null);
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

  // The SIM decides the data plan of the station, which its other tabs show.
  const reloadAfterChange = (): void => {
    void queryClient.invalidateQueries({ queryKey: stationSimKey(stationId) });
    void queryClient.invalidateQueries({ queryKey: ['stations', stationId] });
    void queryClient.invalidateQueries({ queryKey: ['sims'] });
  };

  const confirm = useMutation({
    // The attachment the dialog shows: one that changed since is refused, never confirmed.
    mutationFn: (attachmentId: number) =>
      api.post(`/v1/stations/${stationId}/sim/attachment/confirm`, { attachmentId }),
    onSuccess: () => {
      setConfirmFor(null);
      toast({ variant: 'success', title: t('stations.sim.confirmSuccess') });
      reloadAfterChange();
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: simErrorMessage(err, t) });
      // The dialog stays open and says that the station has another SIM now.
      reloadOnStale(err);
    },
  });

  const detach = useMutation({
    // The attachment the window was opened for: another one is refused, never taken out.
    mutationFn: (attachmentId: number) =>
      api.delete(`/v1/stations/${stationId}/sim/attachment?attachmentId=${String(attachmentId)}`),
    onSuccess: () => {
      setDetachFor(null);
      toast({ variant: 'success', title: t('stations.sim.detachSimSuccess') });
      reloadAfterChange();
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: simErrorMessage(err, t) });
      reloadOnStale(err);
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
      toast({ variant: 'destructive', title: simResetErrorMessage(err, t, sim.provider) });
      reloadOnStale(err);
    },
  });

  // Null while no provider knows the SIM yet: it can be confirmed and detached all the same.
  const provider = sim.provider == null ? null : providerName(sim.provider);
  const attachment = sim.attachment;
  const confirmed = attachment?.confirmedAt != null;
  // The number from the same reply as the attachment: what is confirmed is what is read.
  const iccidOf = (id: number): string | undefined =>
    sim.simHistory?.find((item) => item.id === id)?.iccid;
  const currentIccid = (attachment == null ? undefined : iccidOf(attachment.id)) ?? iccid;
  const changedInWindow = confirmFor != null && attachment != null && attachment.id !== confirmFor;
  const shownIccid = (confirmFor == null ? undefined : iccidOf(confirmFor)) ?? currentIccid;
  if (confirmFor != null && (attachment == null || confirmed)) setConfirmFor(null);
  const canReset = canWrite && sim.capabilities?.networkReset === true;
  // A site-restricted user sees a SIM only through a confirmed attachment.
  const viewSimId =
    canReadSims && attachment != null && (confirmed || allSites) ? attachment.simId : null;
  const na = t('common.na');
  const resetButton = (disabled: boolean): React.JSX.Element => (
    <ResetButton
      access={['stations:write', 'sims:write']}
      label={t('stations.sim.resetNetwork')}
      disabled={disabled}
      onClick={() => {
        setResetOpen(true);
      }}
    />
  );

  const viewSim =
    viewSimId != null ? (
      <p>
        <EntityLink
          fallback={null}
          to={`/sims/${encodeURIComponent(viewSimId)}`}
          className="text-sm text-link hover:underline"
        >
          {t('stations.sim.viewSim')}
        </EntityLink>
      </p>
    ) : null;
  const actions = (
    <>
      {attachment != null && !confirmed && canWrite && allSites && (
        <VerifyButton
          access={['stations:write', 'sims:write']}
          label={t('stations.sim.confirmSim')}
          onClick={() => {
            setConfirmFor(attachment.id);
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
          access={['stations:write', 'sims:write']}
          label={t('stations.sim.detachSim')}
          onClick={() => {
            setDetachFor(attachment.id);
          }}
        />
      )}
    </>
  );
  const dialogs = (
    <>
      <ConfirmDialog
        open={confirmFor != null}
        onOpenChange={(open) => {
          if (!open) setConfirmFor(null);
        }}
        variant="default"
        title={t('stations.sim.confirmSim')}
        description={
          provider == null
            ? t('stations.sim.confirmDescriptionNoProvider', { iccid: shownIccid ?? na })
            : t('stations.sim.confirmDescription', { iccid: shownIccid ?? na, provider })
        }
        confirmLabel={t('stations.sim.confirmSim')}
        isPending={confirm.isPending}
        confirmDisabledReason={changedInWindow ? t('stations.sim.confirmChanged') : null}
        onConfirm={() => {
          if (confirmFor != null) confirm.mutate(confirmFor);
          return false;
        }}
      >
        {attachment != null && !changedInWindow && (
          <p className="text-sm text-muted-foreground" data-testid="sim-confirm-source">
            {attachmentSourceText(attachment, t)}
          </p>
        )}
        {attachment != null && changedInWindow && (
          <Alert variant="warning" data-testid="sim-confirm-changed">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="space-y-2">
              <p>{t('stations.sim.confirmChanged')}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setConfirmFor(attachment.id);
                }}
              >
                {t('stations.sim.confirmShowNew')}
              </Button>
            </AlertDescription>
          </Alert>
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
        // Closes when the station gets another SIM: only the one it was opened for is taken out.
        open={detachFor != null && attachment?.id === detachFor}
        onOpenChange={(open) => {
          if (!open) setDetachFor(null);
        }}
        title={t('stations.sim.detachSim')}
        description={t('stations.sim.detachSimDescription')}
        confirmLabel={t('stations.sim.detachSim')}
        isPending={detach.isPending}
        onConfirm={() => {
          if (detachFor != null) detach.mutate(detachFor);
          return false;
        }}
      />
    </>
  );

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
      actions,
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
          {attachment != null && !confirmed && (
            <Alert variant="warning" className="text-left">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{t('stations.sim.unconfirmedNoticeNoProvider')}</AlertDescription>
            </Alert>
          )}
          {viewSim}
          {dialogs}
        </div>
      ),
    });
  }

  return card({
    statusFetchedAt: sim.statusFetchedAt,
    actions,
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
              {viewSim}
            </>
          }
        />
        {dialogs}
      </>
    ),
  });
}
