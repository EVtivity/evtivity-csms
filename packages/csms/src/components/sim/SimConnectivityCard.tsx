// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Separator } from '@/components/ui/separator';
import { TabPanel } from '@/components/ui/tab-panel';
import { formatDateTime } from '@/lib/timezone';
import { SimRefreshControls, SimRefreshResult } from './SimRefreshControls';
import type { SimRefreshController } from './use-sim-refresh';

interface SimConnectivityCardProps {
  /** The tab label: the first card of the tab. */
  title: string;
  controller: SimRefreshController;
  /** The Refresh controls; null for a viewer whose role may not refresh. */
  refresh: {
    /** What a Refresh reads, under the controls. */
    hint: string;
    /** Set while a Refresh is refused (an inactive SIM): the controls show this reason. */
    disabledReason?: string | null;
  } | null;
  /**
   * When the last Refresh stored the provider status, shown under the controls.
   * Left out while the card shows an empty state, which says it itself.
   */
  statusFetchedAt?: string | null | undefined;
  timezone: string;
  /** Actions on the right of the title (Confirm SIM, Reset Network, Detach SIM). */
  actions?: React.ReactNode;
  /** The provider status, or the empty state when no provider status can show. */
  children: React.ReactNode;
}

/**
 * The one connectivity card of a SIM source: the Refresh controls, the time the
 * provider status was fetched and the last Refresh result on top, the provider
 * status (or its empty state) below. Shared by the station Connectivity tab and
 * the SIM page Provider Data tab.
 */
export function SimConnectivityCard({
  title,
  controller,
  refresh,
  statusFetchedAt,
  timezone,
  actions,
  children,
}: SimConnectivityCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const hasTop = refresh != null || statusFetchedAt !== undefined;
  return (
    <TabPanel title={title} actions={actions} bodyClassName="space-y-4">
      {refresh != null && (
        <SimRefreshControls
          controller={controller}
          hint={refresh.hint}
          disabledReason={refresh.disabledReason ?? null}
        />
      )}
      {statusFetchedAt !== undefined && (
        <p className="text-xs text-muted-foreground" data-testid="sim-fetched-at">
          {statusFetchedAt == null
            ? t('stations.sim.notFetchedYet')
            : t('stations.sim.fetchedAt', { time: formatDateTime(statusFetchedAt, timezone) })}
        </p>
      )}
      {refresh != null && <SimRefreshResult controller={controller} />}
      {hasTop && <Separator />}
      {children}
    </TabPanel>
  );
}
