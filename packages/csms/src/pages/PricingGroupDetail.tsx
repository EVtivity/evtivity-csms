// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ErrorState } from '@/components/ui/content-state';
import { useParams, useNavigate } from 'react-router';
import { useTab } from '@/hooks/use-tab';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { CopyableId } from '@/components/copyable-id';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { PricingGroupDetailsTab } from '@/components/pricing/PricingGroupDetailsTab';
import { PricingGroupTariffsTab } from '@/components/pricing/PricingGroupTariffsTab';
import { PricingGroupScheduleTab } from '@/components/pricing/PricingGroupScheduleTab';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';
import type { PricingGroup } from '@/lib/types';
import { LoadingLogo } from '@/components/loading-logo';

export function PricingGroupDetail(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const canReadAudit = useHasPermission('audit:read');

  const [tab, setTab] = useTab('details');

  const {
    data: group,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['pricing-groups', id],
    queryFn: () => api.get<PricingGroup>(`/v1/pricing-groups/${id ?? ''}`),
    enabled: id != null,
  });

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (group == null) {
    return (
      <DetailPage backTo="/pricing" title={t('nav.pricing')}>
        <ErrorState
          error={error}
          onRetry={() => {
            void refetch();
          }}
        />
      </DetailPage>
    );
  }

  return (
    <DetailPage
      backTo="/pricing"
      title={group.name}
      subtitle={<CopyableId id={group.id} />}
      nav={<EntityNavButtons resource="pricing-groups" basePath="/pricing" currentId={id} />}
    >
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
          <TabsTrigger value="tariffs">{t('pricing.tariffs')}</TabsTrigger>
          <TabsTrigger value="schedule">{t('pricing.schedule')}</TabsTrigger>
          {canReadAudit && <TabsTrigger value="history">{t('common.history')}</TabsTrigger>}
        </TabsList>

        <TabsContent value="details">
          <PricingGroupDetailsTab
            group={group}
            timezone={timezone}
            onDeleted={() => {
              void navigate('/pricing');
            }}
          />
        </TabsContent>

        <TabsContent value="tariffs">
          <PricingGroupTariffsTab groupId={id ?? ''} />
        </TabsContent>

        <TabsContent value="schedule">
          <PricingGroupScheduleTab groupId={id ?? ''} />
        </TabsContent>

        <TabsContent value="history">
          <EntityHistoryTab entityType="pricing_group" entityId={id ?? ''} />
        </TabsContent>
      </Tabs>
    </DetailPage>
  );
}
