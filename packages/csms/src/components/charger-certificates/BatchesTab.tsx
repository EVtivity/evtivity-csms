// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { CreateButton } from '@/components/create-button';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';
import { Progress } from '@/components/ui/progress';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useListPage } from '@/hooks/use-list-page';
import { api } from '@/lib/api';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import {
  BATCHES_KEY,
  BATCH_REFRESH_MS,
  NEW_BATCH_PATH,
  STATUS_BADGE,
  batchPath,
  endedChargers,
  kindText,
  scopeText,
  useCanChangeCertificates,
  type CertificateBatch,
} from './batches';

/** The certificate batches, newest first. */
export function BatchesTab(): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const navigate = useNavigate();
  const canChange = useCanChangeCertificates();
  const { page, setPage, pageSize, pageCount } = useListPage();
  const { data, isLoading, isLoadingError, refetch } = useQuery({
    queryKey: [...BATCHES_KEY, page, pageSize],
    queryFn: () =>
      api.get<{ data: CertificateBatch[]; total: number }>(
        `/v1/certificate-batches?page=${String(page)}&limit=${String(pageSize)}`,
      ),
    placeholderData: keepPreviousData,
    refetchInterval: ({ state }) =>
      state.data?.data.some((batch) => batch.status === 'running') === true
        ? BATCH_REFRESH_MS
        : false,
  });

  return (
    <TabPanel
      title={t('chargerCertificates.batchesTab')}
      description={t('chargerCertificates.batch.newSubtitle')}
      body="flush"
      isLoading={isLoading}
      isError={isLoadingError}
      onRetry={() => {
        void refetch();
      }}
      actions={
        <CreateButton
          access={canChange}
          label={t('chargerCertificates.batch.new')}
          onClick={() => {
            void navigate(NEW_BATCH_PATH);
          }}
        />
      }
    >
      {data?.total === 0 ? (
        <EmptyState>{t('chargerCertificates.batch.none')}</EmptyState>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('chargerCertificates.batch.startedAt')}</TableHead>
              <TableHead>{t('chargerCertificates.batch.action')}</TableHead>
              <TableHead>{t('chargerCertificates.batch.chargers')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead>{t('chargerCertificates.batch.progress')}</TableHead>
              <TableHead>{t('chargerCertificates.run.startedByLabel')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data?.data.map((batch) => (
              <TableRow
                key={batch.id}
                data-testid={`batch-${batch.id}`}
                className="cursor-pointer"
                onClick={() => {
                  void navigate(batchPath(batch.id));
                }}
              >
                <TableCell
                  className="font-medium whitespace-nowrap text-link"
                  data-testid="row-click-target"
                >
                  {formatDateTime(batch.createdAt, timezone)}
                </TableCell>
                <TableCell>{kindText(batch, t)}</TableCell>
                <TableCell>{scopeText(batch, t)}</TableCell>
                <TableCell>
                  <Badge variant={STATUS_BADGE[batch.status]}>
                    {t(`chargerCertificates.batch.status.${batch.status}`)}
                  </Badge>
                </TableCell>
                <TableCell className="min-w-40">
                  <span className="block text-xs text-muted-foreground">
                    {t('chargerCertificates.batch.doneOf', {
                      done: batch.counts.done,
                      total: batch.total,
                    })}
                  </span>
                  <Progress
                    className="mt-1"
                    value={batch.total === 0 ? 0 : (endedChargers(batch) / batch.total) * 100}
                    aria-label={t('chargerCertificates.batch.progress')}
                  />
                </TableCell>
                <TableCell>{batch.startedByName ?? '-'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Pagination page={page} totalPages={pageCount(data?.total ?? 0)} onPageChange={setPage} />
    </TabPanel>
  );
}
