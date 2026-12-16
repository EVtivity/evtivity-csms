// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { DetailPage } from '@/components/ui/detail-page';
import { CopyableId } from '@/components/copyable-id';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { LoadingLogo } from '@/components/loading-logo';
import { Badge } from '@/components/ui/badge';
import { ErrorState } from '@/components/ui/content-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LocalControllerDetailsTab } from '@/components/local-controllers/LocalControllerDetailsTab';
import { LocalControllerMembersTab } from '@/components/local-controllers/LocalControllerMembersTab';
import { LocalControllerDelegationTab } from '@/components/local-controllers/LocalControllerDelegationTab';
import { StationLocalAuthList } from '@/components/StationLocalAuthList';
import {
  localControllerKey,
  type LocalControllerDetail as Detail,
} from '@/components/local-controllers/local-controller-types';
import { useTab } from '@/hooks/use-tab';
import { api, ApiError } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';

/** One Local Controller: Details, Members, Load Management, Local Auth List and History tabs. */
export function LocalControllerDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const controller = useQuery({
    queryKey: localControllerKey(id),
    queryFn: () => api.get<Detail>(`/v1/local-controllers/${id}`),
    enabled: id !== '',
    retry: false,
  });

  if (controller.isLoading) return <LoadingLogo />;
  if (controller.data == null) {
    const notFound = controller.error instanceof ApiError && controller.error.status === 404;
    return (
      <DetailPage backTo="/local-controllers" title={t('localControllers.title')}>
        {notFound ? (
          <p className="text-center text-sm text-muted-foreground">
            {t('localControllers.detail.notFound')}
          </p>
        ) : (
          <ErrorState
            onRetry={() => {
              void controller.refetch();
            }}
          />
        )}
      </DetailPage>
    );
  }
  return <LocalControllerDetailView controller={controller.data} />;
}

function LocalControllerDetailView({ controller }: { controller: Detail }): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canReadAudit = useHasPermission('audit:read');
  const canReadLoadManagement = useHasPermission('loadManagement:read');
  const canReadTokens = useHasPermission('tokens:read');
  const [activeTab, setActiveTab] = useTab('details');

  return (
    <DetailPage
      backTo="/local-controllers"
      title={controller.stationId}
      subtitle={<CopyableId id={controller.id} />}
      badges={
        <>
          <Badge variant={controller.isOnline ? 'success' : 'outline'}>
            {controller.isOnline ? t('localControllers.online') : t('localControllers.offline')}
          </Badge>
          {controller.firmwareVersion != null && !controller.versionCompatible && (
            <Badge variant="destructive">{t('localControllers.versionUnsupported')}</Badge>
          )}
        </>
      }
      nav={
        <EntityNavButtons
          resource="local-controllers"
          basePath="/local-controllers"
          currentId={controller.id}
        />
      }
    >
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
          <TabsTrigger value="members">{t('localControllers.detail.tabs.members')}</TabsTrigger>
          {canReadLoadManagement && (
            <TabsTrigger value="load-management">
              {t('localControllers.detail.tabs.loadManagement')}
            </TabsTrigger>
          )}
          {canReadTokens && (
            <TabsTrigger value="local-auth">{t('stations.localAuthList')}</TabsTrigger>
          )}
          {canReadAudit && <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>}
        </TabsList>

        <TabsContent value="details">
          <LocalControllerDetailsTab
            controller={controller}
            onDeleted={() => {
              void navigate('/local-controllers');
            }}
          />
        </TabsContent>

        <TabsContent value="members">
          <LocalControllerMembersTab controller={controller} />
        </TabsContent>

        {canReadLoadManagement && (
          <TabsContent value="load-management">
            <LocalControllerDelegationTab controller={controller} />
          </TabsContent>
        )}

        {canReadTokens && (
          <TabsContent value="local-auth">
            <StationLocalAuthList
              stationId={controller.id}
              isOnline={controller.isOnline}
              timezone={controller.siteTimezone ?? 'America/New_York'}
            />
          </TabsContent>
        )}

        {canReadAudit && (
          <TabsContent value="history">
            <EntityHistoryTab entityType="station" entityId={controller.id} />
          </TabsContent>
        )}
      </Tabs>
    </DetailPage>
  );
}
