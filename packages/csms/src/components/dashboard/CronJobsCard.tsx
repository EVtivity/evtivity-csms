// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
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
import { ChartBody, type QueryState } from '@/components/charts/ChartBody';
import { ChartCard } from '@/components/charts/ChartCard';
import { durationSeconds } from '@/components/charts/WorkerJobDurationChart';
import type {
  WorkerDashboardCron,
  WorkerDashboardData,
} from '@/components/charts/worker-dashboard-data';
import { formatNumber, formatNumberUpTo } from '@/lib/formatting';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';

/** Card body height while loading, failed or empty: about five table rows. */
const TABLE_BODY_HEIGHT = 240;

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

/** Every cron job with its last run: failed first, then overdue, then by name. */
export function CronJobsCard({
  data,
  info,
  state,
  footer,
}: {
  data: WorkerDashboardData | undefined;
  info?: string | undefined;
  state: QueryState;
  footer?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const crons = data?.crons;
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
        state={state}
        isEmpty={(crons?.total ?? 0) === 0}
        emptyText={t('dashboard.worker.noCronJobs')}
        height={TABLE_BODY_HEIGHT}
      >
        <Table data-testid="cron-jobs-table">
          <TableHeader>
            <TableRow>
              <TableHead>{t('dashboard.worker.columns.name')}</TableHead>
              <TableHead>{t('dashboard.worker.columns.status')}</TableHead>
              <TableHead>{t('dashboard.worker.columns.lastRun')}</TableHead>
              <TableHead className="text-right">{t('dashboard.worker.columns.duration')}</TableHead>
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
      </ChartBody>
    </ChartCard>
  );
}
