// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { DetailPage } from '@/components/ui/detail-page';
import { useListSort } from '@/hooks/use-list-sort';
import { textsAt } from '@/lib/sort-texts';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { AlertTriangle, OctagonX } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AbortButton } from '@/components/abort-button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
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
import { isMissingRecord, isStateConflict } from '@/lib/error-message';
import { CampaignStatusBadge } from '@/components/firmware-campaign/CampaignStatusBadge';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { LoadingLogo } from '@/components/loading-logo';
import { EmptyState } from '@/components/ui/content-state';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { Progress } from '@/components/ui/progress';
import { useListPage } from '@/hooks/use-list-page';
import { useWriteAllowed } from '@/lib/write-access';
import {
  CampaignPublicationsCard,
  type CampaignPublication,
} from '@/components/firmware-campaign/CampaignPublicationsCard';

/** The sort keys of `GET /v1/firmware-campaigns/:id (stations)` (the API list sort definition in `lib/sorts/`). */
const CAMPAIGN_STATION_SORT_KEYS = ['station', 'status', 'updatedAt'] as const;

interface CampaignStation {
  id: number;
  stationId: string;
  stationName: string;
  status: string;
  errorInfo: string | null;
  /** When the station accepted the update, while it has not reported on it. */
  acceptedAt?: string | null;
  updatedAt: string;
}

interface CampaignProgressData {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  stations: CampaignStation[];
  publications?: CampaignPublication[];
  stationsTotal: number;
  installedCount: number;
  failedCount: number;
}

const STATION_STATUS_VARIANT: Record<
  string,
  'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning'
> = {
  pending: 'outline',
  downloading: 'warning',
  downloaded: 'default',
  installing: 'warning',
  installed: 'success',
  failed: 'destructive',
};

const abortAccess = 'settings.firmware:write';

export function FirmwareCampaignProgressDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  const { id } = useParams<{ id: string }>();
  const campaignId = id ?? '';
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const listSort = useListSort(CAMPAIGN_STATION_SORT_KEYS, {
    status: textsAt(t, 'firmwareCampaigns.stationStatuses'),
  });
  // A new sort starts again at page 1.
  const sort = {
    ...listSort,
    toggle: (key: (typeof CAMPAIGN_STATION_SORT_KEYS)[number]) => {
      setPage(1);
      listSort.toggle(key);
    },
  };
  const sortQuery = new URLSearchParams(listSort.params).toString();
  const [cancelOpen, setCancelOpen] = useState(false);

  const cancelMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () => api.post(`/v1/firmware-campaigns/${campaignId}/cancel`, {}),
    onSuccess: () => {
      // Invalidate by parent key so the campaigns list (queryKey
      // ['firmware-campaigns', page]) also refetches. The cancel route does
      // not publish an SSE event, so without this the list view shows the
      // stale 'active' status until manual refresh.
      void queryClient.invalidateQueries({ queryKey: ['firmware-campaigns'] });
      setCancelOpen(false);
    },
    // Over or deleted meanwhile: the page reads the campaign again and shows it.
    onError: (err) => {
      if (!isStateConflict(err) && !isMissingRecord(err)) return;
      void queryClient.invalidateQueries({ queryKey: ['firmware-campaigns'] });
    },
  });

  // No refetchInterval: SSE invalidates this query when stations report status.
  const {
    data: campaign,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['firmware-campaigns', campaignId, 'progress', page, limit, listSort.params],
    queryFn: () =>
      api.get<CampaignProgressData>(
        `/v1/firmware-campaigns/${campaignId}?page=${String(page)}&limit=${String(limit)}${sortQuery ? `&${sortQuery}` : ''}`,
      ),
    enabled: campaignId !== '',
  });

  const canAbort = useWriteAllowed(abortAccess);

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (campaign == null || isMissingRecord(error)) {
    return (
      <DetailLoadError
        backForceTo={`/firmware-campaigns/${campaignId}?tab=history`}
        title={t('settings.firmware')}
        error={error}
        onRetry={refetch}
      />
    );
  }

  const stations = campaign.stations;
  const totalStations = campaign.stationsTotal;
  const installedCount = campaign.installedCount;
  const failedCount = campaign.failedCount;
  // A failed station ended, but it did not complete the update.
  const endedStations = installedCount + failedCount;
  const totalPages = pageCount(totalStations);
  const pct = totalStations > 0 ? (endedStations / totalStations) * 100 : 0;

  return (
    <DetailPage
      backForceTo={`/firmware-campaigns/${campaignId}?tab=history`}
      title={`${campaign.name}: ${t('firmwareCampaigns.progress')}`}
      badges={<CampaignStatusBadge status={campaign.status} />}
      subtitle={
        <p className="text-sm text-muted-foreground">
          {formatDateTime(campaign.updatedAt, timezone)}
        </p>
      }
    >
      <Card>
        <CardHeader>
          <CardTitle>{t('firmwareCampaigns.progress')}</CardTitle>
        </CardHeader>
        <CardContent>
          {campaign.status === 'active' && canAbort && (
            <Alert variant="warning" className="mb-4 justify-between gap-4">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <AlertDescription>{t('firmwareCampaigns.cancelWarning')}</AlertDescription>
              </div>
              <div className="shrink-0">
                <AbortButton
                  access={abortAccess}
                  onClick={() => {
                    setCancelOpen(true);
                  }}
                />
              </div>
            </Alert>
          )}

          <DescriptionList layout="bar" className="mb-4">
            <DescriptionItem label={t('firmwareCampaigns.totalStations')}>
              {totalStations}
            </DescriptionItem>
            <DescriptionItem label={t('firmwareCampaigns.installedStations')}>
              {installedCount}
            </DescriptionItem>
            {failedCount > 0 && (
              <DescriptionItem
                label={t('firmwareCampaigns.failedStations')}
                valueClassName="text-destructive"
              >
                {failedCount}
              </DescriptionItem>
            )}
            <DescriptionItem label={t('firmwareCampaigns.openStations')}>
              {totalStations - endedStations}
            </DescriptionItem>
          </DescriptionList>

          {totalStations > 0 && <Progress value={pct} className="mb-4" />}

          {stations.length === 0 ? (
            <EmptyState>{t('firmwareCampaigns.noStationsTargeted')}</EmptyState>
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
                            {t(`firmwareCampaigns.stationStatuses.${station.status}`, {
                              defaultValue: station.status,
                            })}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs">
                          {station.errorInfo != null
                            ? t(`firmwareCampaigns.stationErrors.${station.errorInfo}`, {
                                defaultValue: station.errorInfo,
                              })
                            : station.status === 'pending' && station.acceptedAt != null
                              ? t('firmwareCampaigns.acceptedNoReport', {
                                  time: formatDateTime(station.acceptedAt, timezone),
                                })
                              : '-'}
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

      <CampaignPublicationsCard publications={campaign.publications ?? []} />

      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title={t('firmwareCampaigns.confirmCancel')}
        description={t('firmwareCampaigns.confirmCancelDescription')}
        confirmLabel={t('common.abort')}
        cancelLabel={t('firmwareCampaigns.keep')}
        confirmIcon={<OctagonX className="h-4 w-4" />}
        variant="destructive"
        isPending={cancelMutation.isPending}
        onConfirm={() => {
          cancelMutation.mutate();
        }}
      />
    </DetailPage>
  );
}
