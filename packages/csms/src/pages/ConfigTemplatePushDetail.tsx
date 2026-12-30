// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { stateText } from '@/lib/state-text';
import { pushProgress } from '@/lib/push-progress';
import { stationErrorText } from '@/lib/station-error-text';
import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { DetailPage } from '@/components/ui/detail-page';
import { useListSort } from '@/hooks/use-list-sort';
import { stateTexts } from '@/lib/sort-texts';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/timezone';
import { useUserTimezone } from '@/lib/timezone';
import { LoadingLogo } from '@/components/loading-logo';
import { EmptyState } from '@/components/ui/content-state';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { Progress } from '@/components/ui/progress';
import { useListPage } from '@/hooks/use-list-page';

/** The sort keys of `GET /v1/config-template-pushes/:pushId (stations)` (the API list sort definition in `lib/sorts/`). */
const PUSH_STATION_SORT_KEYS = ['station', 'status', 'updatedAt'] as const;

interface PushStation {
  id: number;
  stationId: string;
  stationName: string;
  status: string;
  errorInfo: string | null;
  updatedAt: string;
}

interface PushDetail {
  id: string;
  templateId: string;
  status: string;
  stationCount: number;
  acceptedCount: number;
  rejectedCount: number;
  failedCount: number;
  pendingCount: number;
  createdAt: string;
  updatedAt: string;
  stations: PushStation[];
  stationsTotal: number;
}

const STATION_STATUS_VARIANT: Record<string, 'outline' | 'success' | 'warning' | 'destructive'> = {
  pending: 'outline',
  accepted: 'success',
  rejected: 'warning',
  failed: 'destructive',
};

export function ConfigTemplatePushDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const { pushId } = useParams<{ pushId: string }>();
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const listSort = useListSort(PUSH_STATION_SORT_KEYS, {
    status: stateTexts(t, ['pending', 'accepted', 'rejected', 'failed']),
  });
  // A new sort starts again at page 1.
  const sort = {
    ...listSort,
    toggle: (key: (typeof PUSH_STATION_SORT_KEYS)[number]) => {
      setPage(1);
      listSort.toggle(key);
    },
  };
  const sortQuery = new URLSearchParams(listSort.params).toString();

  const {
    data: push,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['config-template-pushes', pushId, page, limit, listSort.params],
    queryFn: () =>
      api.get<PushDetail>(
        `/v1/config-template-pushes/${pushId ?? ''}?page=${String(page)}&limit=${String(limit)}${sortQuery ? `&${sortQuery}` : ''}`,
      ),
    enabled: pushId != null,
    refetchInterval: (query) => {
      const data = query.state.data;
      // Nothing loaded: the page shows the error and waits for Retry.
      if (data == null) return false;
      if (data.status === 'active') return 3000;
      // Still has pending stations, keep polling
      if (data.pendingCount > 0) return 3000;
      return false;
    },
  });

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (push == null) {
    return (
      <DetailLoadError
        backTo="/settings?tab=configuration"
        title={t('configTemplates.pushProgress')}
        error={error}
        onRetry={refetch}
      />
    );
  }

  const stations = push.stations;
  const total = push.stationCount;
  const accepted = push.acceptedCount;
  const rejected = push.rejectedCount;
  const failed = push.failedCount;
  const progress = pushProgress(push);
  const totalPages = pageCount(push.stationsTotal);

  return (
    <DetailPage
      backForceTo={`/station-configurations/${push.templateId}?tab=pushes`}
      title={t('configTemplates.pushProgress')}
      subtitle={
        <p className="text-sm text-muted-foreground">{formatDateTime(push.createdAt, timezone)}</p>
      }
    >
      <Card>
        <CardHeader>
          <CardTitle>{t('configTemplates.pushProgress')}</CardTitle>
        </CardHeader>
        <CardContent>
          <DescriptionList layout="bar" className="mb-4">
            <DescriptionItem label={t('firmwareCampaigns.totalStations')}>{total}</DescriptionItem>
            <DescriptionItem label={t('configTemplates.accepted')}>{accepted}</DescriptionItem>
            {rejected > 0 && (
              <DescriptionItem
                label={t('configTemplates.rejected')}
                valueClassName="text-warning-text"
              >
                {rejected}
              </DescriptionItem>
            )}
            {failed > 0 && (
              <DescriptionItem
                label={t('configTemplates.failed')}
                valueClassName="text-destructive"
              >
                {failed}
              </DescriptionItem>
            )}
          </DescriptionList>

          {progress != null && <Progress value={progress} className="mb-4" />}

          {stations.length === 0 ? (
            <EmptyState>{t('smartCharging.pushStationsDeleted')}</EmptyState>
          ) : (
            <>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <SortableTableHead sortKey="station" sort={sort}>
                        {t('nav.stations')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="status" sort={sort}>
                        {t('common.status')}
                      </SortableTableHead>
                      <TableHead>{t('firmwareCampaigns.error')}</TableHead>
                      <SortableTableHead sortKey="updatedAt" sort={sort}>
                        {t('common.lastUpdated')}
                      </SortableTableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {stations.map((station) => (
                      <TableRow key={station.id}>
                        <TableCell className="font-medium">{station.stationName}</TableCell>
                        <TableCell>
                          <Badge variant={STATION_STATUS_VARIANT[station.status] ?? 'outline'}>
                            {stateText(t, station.status)}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs">
                          {station.errorInfo != null ? stationErrorText(t, station.errorInfo) : '-'}
                        </TableCell>
                        <TableCell className="text-xs">
                          {formatDateTime(station.updatedAt, timezone)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
            </>
          )}
        </CardContent>
      </Card>
    </DetailPage>
  );
}
