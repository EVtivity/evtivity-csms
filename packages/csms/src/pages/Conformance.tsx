// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ocppVersionLabel } from '@/lib/ocpp-version';
import type { TFunction } from 'i18next';
import { stateText } from '@/lib/state-text';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Play } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { StartButton } from '@/components/start-button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { Pagination } from '@/components/ui/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { formatPercentFixed } from '@/lib/formatting';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { LoadingState, EmptyState, ErrorState } from '@/components/ui/content-state';
import { useListPage } from '@/hooks/use-list-page';

interface OcttRun {
  id: number;
  status: string;
  ocppVersion: string;
  sutType: string;
  totalTests: number;
  passed: number;
  failed: number;
  skipped: number;
  errors: number;
  notApplicable: number;
  durationMs: number | null;
  triggeredBy: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

function runsUrl(page: number, pageSize: number): string {
  const offset = (page - 1) * pageSize;
  return `/v1/octt/runs?limit=${String(pageSize)}&offset=${String(offset)}`;
}

function statusBadge(t: TFunction, status: string): React.JSX.Element {
  const variants: Record<string, 'success' | 'destructive' | 'secondary' | 'warning' | 'default'> =
    {
      completed: 'success',
      failed: 'destructive',
      pending: 'secondary',
      running: 'warning',
    };
  return <Badge variant={variants[status] ?? 'default'}>{stateText(t, status)}</Badge>;
}

/** Pass rate over the tests that apply: the PICS excludes notApplicable tests. */
function passRate(run: OcttRun): string {
  const applicable = run.totalTests - run.notApplicable;
  if (applicable <= 0) return '-';
  return formatPercentFixed((run.passed / applicable) * 100, 1);
}

/** A run creates temporary stations, a test driver and tokens, and changes settings. */
function EnvironmentWarning(): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Alert variant="warning" data-testid="conformance-environment-warning">
      <AlertTriangle />
      <AlertDescription>{t('conformance.environmentWarning')}</AlertDescription>
    </Alert>
  );
}

function formatDuration(ms: number | null): string {
  if (ms == null) return '-';
  if (ms < 1000) return `${String(ms)}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${String(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${String(minutes)}m ${String(remainingSeconds)}s`;
}

export function Conformance({ embedded }: { embedded?: boolean } = {}): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // Starting a run is company-wide: the API answers 404 to a site-restricted user.
  const canRun = useHasCompanyWidePermission('conformance:write');
  const [selectedVersion, setSelectedVersion] = useState('all');
  const [selectedSut, setSelectedSut] = useState<'csms' | 'cs'>('csms');
  const [confirmOpen, setConfirmOpen] = useState(false);

  const { page, setPage, pageSize, pageCount } = useListPage();

  // The first page holds the newest runs, so it also tells whether a run is still going.
  const firstPage = useQuery({
    queryKey: ['octt-runs', 'list', 1, pageSize],
    queryFn: () => api.get<{ data: OcttRun[]; total: number }>(runsUrl(1, pageSize)),
    refetchInterval: (query) => {
      const runs = query.state.data?.data;
      if (runs?.some((r) => r.status === 'running' || r.status === 'pending')) return 3000;
      return false;
    },
  });
  const laterPage = useQuery({
    queryKey: ['octt-runs', 'list', page, pageSize],
    queryFn: () => api.get<{ data: OcttRun[]; total: number }>(runsUrl(page, pageSize)),
    enabled: page > 1,
    placeholderData: keepPreviousData,
  });
  const { data, isLoading, isLoadingError, refetch } = page > 1 ? laterPage : firstPage;
  const totalPages = pageCount(data?.total ?? 0);
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages, setPage]);

  const hasRunningRun = firstPage.data?.data.some(
    (r) => r.status === 'running' || r.status === 'pending',
  );

  const triggerRun = useMutation({
    mutationFn: (body: { ocppVersion: string; sutType: string }) =>
      api.post<OcttRun>('/v1/octt/runs', body),
    onSuccess: () => {
      toast({ variant: 'success', title: t('conformance.runStarted') });
      void queryClient.invalidateQueries({ queryKey: ['octt-runs'] });
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  const runControls = canRun ? (
    <div className="grid grid-cols-2 gap-2 sm:ml-auto sm:flex sm:items-center">
      <Select
        aria-label={t('conformance.systemUnderTest')}
        className="sm:w-[220px]"
        value={selectedSut}
        onChange={(e) => {
          setSelectedSut(e.target.value === 'cs' ? 'cs' : 'csms');
        }}
      >
        <option value="csms">{t('conformance.sutCsms')}</option>
        <option value="cs">{t('conformance.sutCs')}</option>
      </Select>
      <Select
        aria-label={t('conformance.ocppVersion')}
        className="sm:w-[140px]"
        value={selectedVersion}
        onChange={(e) => {
          setSelectedVersion(e.target.value);
        }}
      >
        <option value="all">{t('conformance.runAll')}</option>
        <option value="ocpp2.1">OCPP 2.1</option>
        <option value="ocpp2.0.1">OCPP 2.0.1</option>
        <option value="ocpp1.6">OCPP 1.6</option>
      </Select>
      <StartButton
        label={t('conformance.runTests')}
        access={canRun}
        disabled={hasRunningRun === true}
        pending={triggerRun.isPending}
        onClick={() => {
          setConfirmOpen(true);
        }}
        className="col-span-2 sm:col-span-1"
      />
    </div>
  ) : null;

  return (
    <div className="space-y-6">
      {embedded ? (
        <div className="flex flex-col gap-4 *:w-full sm:flex-row sm:items-start sm:justify-between sm:*:w-auto">
          {runControls}
        </div>
      ) : (
        <ListPageHeader
          title={t('conformance.title')}
          subtitle={t('conformance.subtitle')}
          actions={runControls}
        />
      )}

      <EnvironmentWarning />

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t('conformance.startRunTitle')}
        description={
          selectedSut === 'cs'
            ? t('conformance.startRunCsDescription')
            : t('conformance.startRunDescription')
        }
        confirmLabel={t('conformance.runTests')}
        confirmIcon={<Play className="h-4 w-4" />}
        variant="default"
        onConfirm={() => {
          triggerRun.mutate({ ocppVersion: selectedVersion, sutType: selectedSut });
        }}
      >
        <EnvironmentWarning />
      </ConfirmDialog>

      <Card>
        <CardContent className="overflow-x-auto p-0">
          {isLoading ? (
            <LoadingState />
          ) : isLoadingError ? (
            <ErrorState
              onRetry={() => {
                void refetch();
              }}
            />
          ) : (data?.data.length ?? 0) === 0 ? (
            <EmptyState>{t(canRun ? 'conformance.noRuns' : 'conformance.noRunsView')}</EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('conformance.date')}</TableHead>
                    <TableHead>{t('conformance.version')}</TableHead>
                    <TableHead>{t('conformance.systemUnderTest')}</TableHead>
                    <TableHead>{t('conformance.status')}</TableHead>
                    <TableHead className="text-right">{t('conformance.passed')}</TableHead>
                    <TableHead className="text-right">{t('conformance.failed')}</TableHead>
                    <TableHead className="text-right">{t('conformance.errors')}</TableHead>
                    <TableHead className="text-right">{t('conformance.notApplicable')}</TableHead>
                    <TableHead className="text-right">{t('conformance.passRate')}</TableHead>
                    <TableHead className="text-right">{t('conformance.duration')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data?.data.map((run) => (
                    <TableRow
                      key={run.id}
                      className="cursor-pointer hover:bg-muted/50"
                      data-testid={`conformance-run-row-${String(run.id)}`}
                      onClick={() => {
                        void navigate(`/conformance/${String(run.id)}`);
                      }}
                    >
                      <TableCell className="text-xs" data-testid="row-click-target">
                        {formatDateTime(run.createdAt, timezone)}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">{ocppVersionLabel(run.ocppVersion)}</Badge>
                      </TableCell>
                      <TableCell className="text-xs">
                        {run.sutType === 'cs' ? t('conformance.sutCs') : t('conformance.sutCsms')}
                      </TableCell>
                      <TableCell>{statusBadge(t, run.status)}</TableCell>
                      <TableCell className="text-right text-success">{run.passed}</TableCell>
                      <TableCell className="text-right text-destructive">{run.failed}</TableCell>
                      <TableCell className="text-right text-warning-text">{run.errors}</TableCell>
                      <TableCell className="text-right text-muted-foreground">
                        {run.notApplicable}
                      </TableCell>
                      <TableCell className="text-right font-medium">{passRate(run)}</TableCell>
                      <TableCell className="text-right text-xs text-muted-foreground">
                        {formatDuration(run.durationMs)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
