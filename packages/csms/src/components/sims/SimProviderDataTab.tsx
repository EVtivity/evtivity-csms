// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ResetButton } from '@/components/reset-button';
import { Button } from '@/components/ui/button';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { SimProviderStatusCard } from '@/components/sim/SimProviderStatusCard';
import { SimRefreshCard } from '@/components/sim/SimRefreshCard';
import { SimTimelineCard } from '@/components/sim/SimTimelineCard';
import { resetSuccessKey, simErrorMessage, simKey } from '@/components/sim/sim-connectivity';
import type { SimRefreshController } from '@/components/sim/use-sim-refresh';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import type { SimDetailData } from './sim-detail';

interface SimProviderDataTabProps {
  sim: SimDetailData;
  controller: SimRefreshController;
  timezone: string;
}

/**
 * Everything the SIM provider reports, in one place: the Refresh of the
 * provider data (period select and Custom Range), the provider status with
 * Reset Network, then the stored sessions and alerts with the coverage strip
 * (`GET /v1/sims/:id/timeline`, the shared timeline card of the station tab),
 * whose Fetch rows fill the days not fetched yet.
 */
export function SimProviderDataTab({
  sim,
  controller,
  timezone,
}: SimProviderDataTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const inactiveReason = sim.status === 'inactive' ? t('sims.detail.inactiveReason') : null;
  return (
    <div className="space-y-6">
      <SimRefreshCard
        controller={controller}
        title={t('sims.detail.refreshTitle')}
        hint={t('sims.detail.refreshHint')}
        disabledReason={inactiveReason}
      />
      <SimProviderCard sim={sim} controller={controller} timezone={timezone} />
      <SimTimelineCard
        controller={controller}
        timezone={timezone}
        lastFetchedAt={sim.lastFetchedAt}
        reportingDelayHours={sim.reportingDelayHours}
        disabledReason={inactiveReason}
      />
    </div>
  );
}

function SimProviderCard({
  sim,
  controller,
  timezone,
}: SimProviderDataTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('sims:write');
  const [resetOpen, setResetOpen] = useState(false);
  const inactive = sim.status === 'inactive';

  const reset = useMutation({
    mutationFn: () => api.post(`/v1/sims/${sim.id}/network-reset`, {}),
    onSuccess: (reply) => {
      setResetOpen(false);
      toast({ variant: 'success', title: t(resetSuccessKey(reply)) });
      void queryClient.invalidateQueries({ queryKey: simKey(sim.id) });
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: simErrorMessage(err, t) });
    },
  });

  if (sim.provider == null) {
    const notFound = sim.lookupMissReason === 'not_found';
    return (
      <TabPanel title={t('stations.sim.fromProviderTitle')}>
        <div className="space-y-3 text-center" data-testid="sim-no-provider">
          <p className="text-sm text-muted-foreground">
            {notFound ? t('sims.detail.providerNotFound') : t('sims.detail.noProvider')}
          </p>
          {notFound && !inactive && (
            <Button
              variant="outline"
              disabled={controller.refresh.isPending}
              onClick={() => {
                controller.refreshWithDays(true);
              }}
            >
              {t('stations.sim.lookUpAgain')}
            </Button>
          )}
        </div>
      </TabPanel>
    );
  }

  const canReset = canWrite && sim.capabilities?.networkReset === true;
  const resetButton = (
    <ResetButton
      access={canReset}
      label={t('stations.sim.resetNetwork')}
      disabled={inactive}
      onClick={() => {
        setResetOpen(true);
      }}
    />
  );

  return (
    <SimProviderStatusCard
      provider={sim.provider}
      capabilities={sim.capabilities}
      status={sim.lastStatus}
      statusFetchedAt={sim.statusFetchedAt}
      network={sim.network}
      recentAlerts={sim.recentAlerts}
      showRecentAlerts
      timezone={timezone}
      stateLabel={t('sims.detail.providerStatus')}
      noRecentAlertsLabel={t('sims.detail.noRecentAlerts')}
      actions={
        canReset ? (
          inactive ? (
            <DisabledWithReason
              reason={t('sims.detail.inactiveReason')}
              testId="sim-reset-disabled"
            >
              {resetButton}
            </DisabledWithReason>
          ) : (
            resetButton
          )
        ) : null
      }
    >
      <ConfirmDialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        title={t('stations.sim.resetNetwork')}
        description={t('sims.detail.resetDescription')}
        confirmLabel={t('stations.sim.resetNetwork')}
        isPending={reset.isPending}
        onConfirm={() => {
          reset.mutate();
          return false;
        }}
      />
    </SimProviderStatusCard>
  );
}
