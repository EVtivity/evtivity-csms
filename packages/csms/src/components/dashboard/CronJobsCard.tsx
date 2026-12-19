// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Tooltip } from '@/components/ui/tooltip';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { ChartBody, queryState } from '@/components/charts/ChartBody';
import { ChartCard } from '@/components/charts/ChartCard';
import { durationSeconds } from '@/components/charts/WorkerJobDurationChart';
import {
  WORKER_DASHBOARD_KEY,
  type WorkerDashboardCron,
  type WorkerDashboardData,
} from '@/components/charts/worker-dashboard-data';
import { useListPage } from '@/hooks/use-list-page';
import { api } from '@/lib/api';
import { formatNumber, formatNumberUpTo } from '@/lib/formatting';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';

/** Card body height while loading, failed or empty: about five table rows. */
const TABLE_BODY_HEIGHT = 240;

/** How often the card reads the crons again, as the other worker items. */
const REFETCH_INTERVAL = 60_000;

/** The request of one page of the cron jobs. */
export function cronJobsPath(page: number, pageSize: number): string {
  return `/v1/worker-logs/dashboard?${new URLSearchParams({
    parts: 'crons',
    cronPage: String(page),
    cronLimit: String(pageSize),
  }).toString()}`;
}

/** The badge of each cron status; an unknown status shows as Not Run Yet. */
const STATUS_BADGE = {
  completed: { label: 'dashboard.worker.cronStatus.completed', variant: 'success' },
  failed: { label: 'dashboard.worker.cronStatus.failed', variant: 'destructive' },
  running: { label: 'dashboard.worker.cronStatus.running', variant: 'info' },
  pending: { label: 'dashboard.worker.cronStatus.pending', variant: 'secondary' },
} as const;

function statusBadge(status: string): (typeof STATUS_BADGE)[keyof typeof STATUS_BADGE] {
  return status in STATUS_BADGE
    ? STATUS_BADGE[status as keyof typeof STATUS_BADGE]
    : STATUS_BADGE.pending;
}

function CronStatus({ cron }: { cron: WorkerDashboardCron }): React.JSX.Element {
  const { t } = useTranslation();
  const badge = statusBadge(cron.status);
  return (
    <div className="flex flex-wrap gap-1">
      <Badge variant={badge.variant}>{t(badge.label)}</Badge>
      {cron.overdue && <Badge variant="warning">{t('dashboard.worker.overdue')}</Badge>}
    </div>
  );
}

/**
 * The cron jobs with their last run, failed first, then overdue, then by
 * name, one page at a time at the list page size; the summary counts every
 * cron. The card reads its own page of the worker Dashboard reply.
 */
export function CronJobsCard({
  info,
  footer,
}: {
  info?: string | undefined;
  footer?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const { page, setPage, pageSize, pageCount } = useListPage();
  const query = useQuery({
    queryKey: [...WORKER_DASHBOARD_KEY, 'crons', page, pageSize],
    queryFn: () => api.get<WorkerDashboardData>(cronJobsPath(page, pageSize)),
    refetchInterval: REFETCH_INTERVAL,
    // Keeps the current rows on screen while the next page loads.
    placeholderData: (previous) => previous,
  });
  const crons = query.data?.crons;
  const totalPages = pageCount(crons?.total ?? 0);
  // Crons are removed while the card is open: step back when the page runs past the end.
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages, setPage]);
  return (
    <ChartCard
      title={t('dashboard.worker.cronJobsTitle')}
      info={info}
      description={
        crons == null
          ? undefined
          : t('dashboard.worker.cronSummary', {
              count: crons.total,
              formatted: formatNumber(crons.total, 0),
              failed: formatNumber(crons.failed, 0),
              overdue: formatNumber(crons.overdue, 0),
            })
      }
      footer={footer}
      testId="cron-jobs-card"
    >
      <ChartBody
        state={queryState(query)}
        isEmpty={(crons?.total ?? 0) === 0}
        emptyText={t('dashboard.worker.noCronJobs')}
        height={TABLE_BODY_HEIGHT}
      >
        <div className="flex flex-col gap-3">
          <Table data-testid="cron-jobs-table">
            <TableHeader>
              <TableRow>
                <TableHead>{t('dashboard.worker.columns.name')}</TableHead>
                <TableHead>{t('dashboard.worker.columns.status')}</TableHead>
                <TableHead>{t('dashboard.worker.columns.lastRun')}</TableHead>
                <TableHead className="text-right">
                  {t('dashboard.worker.columns.duration')}
                </TableHead>
                <TableHead>{t('dashboard.worker.columns.schedule')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(crons?.jobs ?? []).map((cron) => (
                <TableRow key={cron.name}>
                  <TableCell className="max-w-72">
                    <div className="font-medium break-all">{cron.name}</div>
                    {cron.status === 'failed' && cron.error != null && (
                      <Tooltip content={cron.error}>
                        <div className="text-xs text-destructive line-clamp-2">{cron.error}</div>
                      </Tooltip>
                    )}
                  </TableCell>
                  <TableCell>
                    <CronStatus cron={cron} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {cron.lastRunAt == null
                      ? t('dashboard.worker.cronStatus.pending')
                      : formatDateTime(cron.lastRunAt, timezone)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums whitespace-nowrap">
                    {/* The stored duration is the last completed run's: shown only beside Completed. */}
                    {cron.status !== 'completed' || cron.durationMs == null
                      ? t('common.na')
                      : t('dashboard.worker.seconds', {
                          value: formatNumberUpTo(durationSeconds(cron.durationMs), 2),
                        })}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{cron.schedule}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </div>
      </ChartBody>
    </ChartCard>
  );
}
