// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { DetailPage } from '@/components/ui/detail-page';
import { CopyableId } from '@/components/copyable-id';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { LoadingLogo } from '@/components/loading-logo';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SimRefreshRangeDialog } from '@/components/sim/SimRefreshControls';
import { useSimRefresh } from '@/components/sim/use-sim-refresh';
import { SimAttachmentsTab } from '@/components/sims/SimAttachmentsTab';
import { SimDetailsTab } from '@/components/sims/SimDetailsTab';
import { SimProviderDataTab } from '@/components/sims/SimProviderDataTab';
import { simDetailKey, type SimDetailData } from '@/components/sims/sim-detail';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { useTab } from '@/hooks/use-tab';
import { api, ApiError } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';
import { ErrorState } from '@/components/ui/content-state';

/**
 * One SIM of the inventory. The page follows the SIM features (a SIM provider
 * or station signal reads): while both are off the API refuses every SIM
 * route, so the page says so instead of reading.
 */
export function SimDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const { flags, isLoading } = useFeatureFlags();
  if (isLoading) return <LoadingLogo />;
  if (!flags.simEnabled) {
    return (
      <DetailPage backTo="/sims" title={t('sims.title')}>
        <Card>
          <CardContent className="p-6 text-center text-muted-foreground">
            {t('sims.featureOff')}
          </CardContent>
        </Card>
      </DetailPage>
    );
  }
  return <SimDetailLoader id={id} />;
}

function SimDetailLoader({ id }: { id: string }): React.JSX.Element {
  const { t } = useTranslation();
  const sim = useQuery({
    queryKey: simDetailKey(id),
    queryFn: () => api.get<SimDetailData>(`/v1/sims/${id}`),
    enabled: id !== '',
    retry: false,
  });

  if (sim.isLoading) return <LoadingLogo />;
  if (sim.data == null) {
    const notFound = sim.error instanceof ApiError && sim.error.status === 404;
    return (
      <DetailPage backTo="/sims" title={t('sims.title')}>
        {notFound ? (
          <p className="text-center text-sm text-muted-foreground">{t('sims.detail.notFound')}</p>
        ) : (
          <ErrorState
            onRetry={() => {
              void sim.refetch();
            }}
          />
        )}
      </DetailPage>
    );
  }
  // Keyed by id: Prev and Next start the Refresh state of the next SIM afresh.
  return <SimDetailView key={sim.data.id} sim={sim.data} />;
}

function SimDetailView({ sim }: { sim: SimDetailData }): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const canReadAudit = useHasPermission('audit:read');
  const [activeTab, setActiveTab] = useTab('details');
  // The Refresh state of the Provider Data tab lives here, so it survives a tab switch.
  const controller = useSimRefresh({ kind: 'sim', simId: sim.id }, sim);

  return (
    <DetailPage
      backTo="/sims"
      title={sim.label ?? sim.iccid}
      subtitle={<CopyableId id={sim.id} />}
      nav={<EntityNavButtons resource="sims" basePath="/sims" currentId={sim.id} />}
    >
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="details">{t('sims.detail.tabs.details')}</TabsTrigger>
          <TabsTrigger value="provider-data">{t('sims.detail.tabs.providerData')}</TabsTrigger>
          <TabsTrigger value="attachments">{t('sims.detail.tabs.attachments')}</TabsTrigger>
          {canReadAudit && (
            <TabsTrigger value="history">{t('sims.detail.tabs.history')}</TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="details">
          <SimDetailsTab sim={sim} timezone={timezone} />
        </TabsContent>

        <TabsContent value="provider-data">
          <SimProviderDataTab sim={sim} controller={controller} timezone={timezone} />
        </TabsContent>

        <TabsContent value="attachments">
          <SimAttachmentsTab sim={sim} timezone={timezone} />
        </TabsContent>

        {canReadAudit && (
          <TabsContent value="history">
            <EntityHistoryTab entityType="sim" entityId={sim.id} />
          </TabsContent>
        )}
      </Tabs>

      <SimRefreshRangeDialog controller={controller} />
    </DetailPage>
  );
}
