// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { CopyableId } from '@/components/copyable-id';
import { ConfigTemplateDetailsTab } from '@/components/config-template/DetailsTab';
import type { TemplateDetail } from '@/components/config-template/DetailsTab';
import { ConfigTemplatePushesTab } from '@/components/config-template/PushesTab';
import { ConfigTemplateMatchingStationsTab } from '@/components/config-template/MatchingStationsTab';
import { DetailPage } from '@/components/ui/detail-page';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { useTab } from '@/hooks/use-tab';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { LoadingLogo } from '@/components/loading-logo';

export function ConfigTemplateDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const canReadAudit = useHasPermission('audit:read');
  const { id } = useParams<{ id: string }>();
  const templateId = id ?? '';
  const [activeTab, setActiveTab] = useTab('details');

  const {
    data: template,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['config-templates', templateId],
    queryFn: () => api.get<TemplateDetail>(`/v1/config-templates/${templateId}`),
    enabled: templateId !== '',
  });

  // Lightweight count fetch for the Matching Stations tab badge. Independent
  // of the in-tab paginated/filtered query so the badge always reflects the
  // total match count regardless of the user's status filter selection.
  const { data: matchingTotal } = useQuery({
    queryKey: ['config-templates', templateId, 'matching-stations', 'count'],
    queryFn: () =>
      api.get<{ total: number }>(
        `/v1/config-templates/${templateId}/matching-stations?page=1&limit=1`,
      ),
    enabled: templateId !== '',
  });

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (template == null) {
    return (
      <DetailLoadError
        backTo="/settings?tab=configuration"
        title={t('configTemplates.title')}
        error={error}
        onRetry={refetch}
      />
    );
  }

  return (
    <DetailPage
      backTo="/settings?tab=configuration"
      title={template.name}
      subtitle={<CopyableId id={template.id} />}
      nav={
        <EntityNavButtons
          resource="config-templates"
          basePath="/station-configurations"
          currentId={id}
        />
      }
    >
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
          <TabsTrigger value="pushes">{t('configTemplates.pushes')}</TabsTrigger>
          <TabsTrigger value="matching" className="gap-2">
            {t('firmwareCampaigns.matchingStations')}
            <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-foreground/15 px-1.5 text-xs font-semibold">
              {matchingTotal?.total ?? 0}
            </span>
          </TabsTrigger>
          {canReadAudit && <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>}
        </TabsList>
        <TabsContent value="details">
          <ConfigTemplateDetailsTab template={template} />
        </TabsContent>
        <TabsContent value="pushes">
          <ConfigTemplatePushesTab templateId={templateId} />
        </TabsContent>
        <TabsContent value="matching">
          <ConfigTemplateMatchingStationsTab templateId={templateId} />
        </TabsContent>
        <TabsContent value="history">
          <EntityHistoryTab entityType="config_template" entityId={templateId} />
        </TabsContent>
      </Tabs>
    </DetailPage>
  );
}
