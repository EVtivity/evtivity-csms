// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useParams } from 'react-router';
import { useTab } from '@/hooks/use-tab';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { CopyableId } from '@/components/copyable-id';
import { TokenStatusBadge } from '@/components/token/TokenStatusBadge';
import { TabPanel } from '@/components/ui/tab-panel';
import { Pagination } from '@/components/ui/pagination';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  SESSION_SORT_KEYS,
  SessionsTable,
  type Session,
  type SessionSortKey,
} from '@/components/SessionsTable';
import { useListSort } from '@/hooks/use-list-sort';
import { TokenDetailsTab } from '@/components/token/TokenDetailsTab';
import { AuthorizeLogView } from '@/components/AuthorizeLogView';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';
import { LoadingLogo } from '@/components/loading-logo';
import { FieldError } from '@/components/ui/field-error';

interface TokenData {
  id: string;
  driverId: string | null;
  idToken: string;
  tokenType: string;
  label: string | null;
  isActive: boolean;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  deactivatedBy: 'operator' | 'driver' | 'system' | null;
  prepaidBalanceCents: number | null;
  createdAt: string;
  updatedAt: string;
  driverFirstName: string | null;
  driverLastName: string | null;
  driverEmail: string | null;
}

export function TokenDetail(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const canReadAudit = useHasPermission('audit:read');
  const { id } = useParams<{ id: string }>();

  const [activeTab, setActiveTab] = useTab('details');

  const sessionsSort = useListSort<SessionSortKey>(SESSION_SORT_KEYS);
  const {
    data: sessions,
    isLoading: sessionsLoading,
    isError: sessionsError,
    refetch: refetchSessions,
    page: sessionsPage,
    totalPages: sessionsTotalPages,
    setPage: setSessionsPage,
  } = usePaginatedQuery<Session>(
    `token-sessions-${id ?? ''}`,
    `/v1/tokens/${id ?? ''}/sessions`,
    sessionsSort.params,
  );

  const { data: token, isLoading } = useQuery({
    queryKey: ['tokens', id],
    queryFn: () => api.get<TokenData>(`/v1/tokens/${id ?? ''}`),
    enabled: id != null,
  });

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (token == null) {
    return <FieldError>{t('tokens.tokenNotFound')}</FieldError>;
  }

  return (
    <DetailPage
      backTo="/tokens"
      title={token.idToken}
      subtitle={
        <>
          {token.label != null && token.label !== '' && (
            <p className="text-sm text-muted-foreground wrap-anywhere">{token.label}</p>
          )}
          <CopyableId id={token.id} />
        </>
      }
      badges={<TokenStatusBadge token={token} />}
      nav={<EntityNavButtons resource="tokens" basePath="/tokens" currentId={id} />}
    >
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
          <TabsTrigger value="sessions">{t('sessions.title')}</TabsTrigger>
          {canReadAudit && <TabsTrigger value="history">{t('tokens.history')}</TabsTrigger>}
          <TabsTrigger value="authorize-log">{t('tokens.authorizeLog')}</TabsTrigger>
        </TabsList>

        <TabsContent value="details">
          <TokenDetailsTab token={token} timezone={timezone} />
        </TabsContent>

        <TabsContent value="sessions">
          <TabPanel title={t('sessions.title')}>
            <SessionsTable
              sessions={sessions}
              page={sessionsPage}
              totalPages={sessionsTotalPages}
              onPageChange={setSessionsPage}
              timezone={timezone}
              isLoading={sessionsLoading}
              isError={sessionsError}
              onRetry={refetchSessions}
              sort={sessionsSort}
            />
            <Pagination
              page={sessionsPage}
              totalPages={sessionsTotalPages}
              onPageChange={setSessionsPage}
            />
          </TabPanel>
        </TabsContent>

        <TabsContent value="history">
          <EntityHistoryTab entityType="token" entityId={token.id} />
        </TabsContent>

        <TabsContent value="authorize-log">
          <AuthorizeLogView
            title={t('tokens.authorizeLog')}
            fixedFilters={{ matchedTokenId: token.id }}
            hideIdTokenFilter
            hideMatchedTokenColumn
            queryKey={`authorize-attempts-token-${token.id}`}
          />
        </TabsContent>
      </Tabs>
    </DetailPage>
  );
}
