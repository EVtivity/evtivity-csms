// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { CopyableId } from '@/components/copyable-id';
import {
  FirmwareCampaignDetailsTab,
  type CampaignDetail,
} from '@/components/firmware-campaign/DetailsTab';
import { FirmwareCampaignsTab } from '@/components/firmware-campaign/CampaignsTab';
import { FirmwareCampaignMatchingStationsTab } from '@/components/firmware-campaign/MatchingStationsTab';
import { Badge } from '@/components/ui/badge';
import { DetailPage } from '@/components/ui/detail-page';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { useTab } from '@/hooks/use-tab';
import { api } from '@/lib/api';
import { LoadingLogo } from '@/components/loading-logo';
import { FieldError } from '@/components/ui/field-error';

const STATUS_VARIANT: Record<
  string,
  'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning'
> = {
  draft: 'outline',
  active: 'warning',
  completed: 'success',
  cancelled: 'secondary',
};

export function FirmwareCampaignDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const campaignId = id ?? '';
  const [activeTab, setActiveTab] = useTab('details');

  const { data: campaign, isLoading } = useQuery({
    queryKey: ['firmware-campaigns', campaignId],
    queryFn: () => api.get<CampaignDetail>(`/v1/firmware-campaigns/${campaignId}`),
    enabled: campaignId !== '',
  });

  // Lightweight count query for the Matching Stations tab badge.
  const { data: matchingTotal } = useQuery({
    queryKey: ['firmware-campaigns', campaignId, 'matching-stations', 'count'],
    queryFn: () =>
      api.get<{ total: number }>(
        `/v1/firmware-campaigns/${campaignId}/matching-stations?page=1&limit=1`,
      ),
    enabled: campaignId !== '',
  });

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (campaign == null) {
    return <FieldError>{t('firmwareCampaigns.notFound')}</FieldError>;
  }

  return (
    <DetailPage
      backTo="/settings?tab=firmware"
      title={campaign.name}
      subtitle={<CopyableId id={campaign.id} />}
      badges={
        <Badge variant={STATUS_VARIANT[campaign.status] ?? 'outline'}>
          {t(`firmwareCampaigns.statuses.${campaign.status}`, { defaultValue: campaign.status })}
        </Badge>
      }
      nav={
        <EntityNavButtons
          resource="firmware-campaigns"
          basePath="/firmware-campaigns"
          currentId={id}
        />
      }
    >
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
          <TabsTrigger value="history">{t('firmwareCampaigns.progress')}</TabsTrigger>
          <TabsTrigger value="matching" className="gap-2">
            {t('firmwareCampaigns.matchingStations')}
            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-foreground/15 px-1.5 text-xs font-semibold">
              {matchingTotal?.total ?? 0}
            </span>
          </TabsTrigger>
          <TabsTrigger value="audit-history">{t('audit.history')}</TabsTrigger>
        </TabsList>
        <TabsContent value="details">
          <FirmwareCampaignDetailsTab campaign={campaign} />
        </TabsContent>
        <TabsContent value="history">
          <FirmwareCampaignsTab campaignId={campaignId} />
        </TabsContent>
        <TabsContent value="matching">
          <FirmwareCampaignMatchingStationsTab campaignId={campaignId} />
        </TabsContent>
        <TabsContent value="audit-history">
          <EntityHistoryTab entityType="firmware_campaign" entityId={campaignId} />
        </TabsContent>
      </Tabs>
    </DetailPage>
  );
}
