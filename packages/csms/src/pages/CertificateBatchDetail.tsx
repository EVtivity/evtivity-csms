// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, AlertTriangle, Info } from 'lucide-react';
import { CancelButton } from '@/components/cancel-button';
import {
  BATCHES_KEY,
  BATCH_REFRESH_MS,
  BATCH_RESULTS,
  RESULT_BADGE,
  STATUS_BADGE,
  endedChargers,
  scopeText,
  useCanChangeCertificates,
  type BatchCharger,
  type BatchKind,
  type BatchResult,
  type CertificateBatch,
} from '@/components/charger-certificates/batches';
import { commonNameOf } from '@/components/charger-certificates/authority';
import { LostChargersNotice } from '@/components/charger-certificates/LostChargersNotice';
import { EntityLink } from '@/components/entity-link';
import { ListFilterBar } from '@/components/FilterBar';
import { LoadingLogo } from '@/components/loading-logo';
import { SearchInput } from '@/components/search-input';
import { StartButton } from '@/components/start-button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { DetailPage } from '@/components/ui/detail-page';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { Pagination } from '@/components/ui/pagination';
import { Progress } from '@/components/ui/progress';
import { Select } from '@/components/ui/select';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useListSort } from '@/hooks/use-list-sort';
import { useListPage } from '@/hooks/use-list-page';
import { api } from '@/lib/api';
import { formatNumberUpTo } from '@/lib/formatting';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';

/** The sort keys of the route (`certificateBatchChargerListSort` in the API). */
const SORT_KEYS = ['name', 'group', 'result'] as const;

type Action = 'pause' | 'resume' | 'cancel';

/** One certificate batch: how far it is, what stopped it, and where each charger stands. */
export function CertificateBatchDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();
  const { id = '' } = useParams<{ id: string }>();
  const canChange = useCanChangeCertificates();
  const [confirming, setConfirming] = useState<'resume' | 'cancel' | null>(null);
  const key = [...BATCHES_KEY, 'batch', id];
  const {
    data: batch,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: key,
    queryFn: () => api.get<CertificateBatch>(`/v1/certificate-batches/${id}`),
    // Chargers that have started go on after a stop, a pause and a cancel too.
    refetchInterval: ({ state }) =>
      state.data != null && isMoving(state.data) ? BATCH_REFRESH_MS : false,
  });
  const change = useMutation({
    mutationFn: (action: Action) =>
      api.post<CertificateBatch>(
        `/v1/certificate-batches/${id}/${action}`,
        // The number the dialog names: with another one the server changes nothing.
        action === 'resume' && batch?.status === 'stopped' ? { notBack: batch.notBack } : {},
      ),
    onSuccess: (next) => {
      queryClient.setQueryData(key, next);
      setConfirming(null);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: BATCHES_KEY }),
  });

  if (isLoading) return <LoadingLogo />;
  if (batch == null) {
    return (
      <DetailLoadError
        backTo="/certificates?tab=batches"
        title={t('chargerCertificates.batchesTab')}
        error={error}
        onRetry={refetch}
      />
    );
  }
  const { status, notBack } = batch;
  const started = formatDateTime(batch.createdAt, timezone);
  const open = status === 'running' || status === 'paused' || status === 'stopped';

  return (
    <DetailPage
      backTo="/certificates?tab=batches"
      title={`${t(`chargerCertificates.batch.kind.${batch.kind}`)}: ${scopeText(batch, t)}`}
      subtitle={
        <p className="text-sm text-muted-foreground">
          {batch.serverRootName != null && `${commonNameOf(batch.serverRootName)}. `}
          {batch.startedByName == null
            ? t('chargerCertificates.batch.startedOn', { date: started })
            : t('chargerCertificates.batch.startedBy', {
                name: batch.startedByName,
                date: started,
              })}
        </p>
      }
      badges={
        <Badge variant={STATUS_BADGE[status]}>
          {t(`chargerCertificates.batch.status.${status}`)}
        </Badge>
      }
      actions={
        canChange && open ? (
          <>
            <CancelButton
              label={t('chargerCertificates.batch.cancel')}
              disabled={change.isPending}
              onClick={() => {
                change.reset();
                setConfirming('cancel');
              }}
            />
            {status === 'running' && (
              <Button
                variant="outline"
                disabled={change.isPending}
                onClick={() => {
                  change.mutate('pause');
                }}
              >
                {t('chargerCertificates.batch.pause')}
              </Button>
            )}
            {status !== 'running' && (
              <StartButton
                access={['certificates:write', 'stations:write', 'settings.stationConfig:write']}
                label={t(
                  status === 'stopped'
                    ? 'chargerCertificates.batch.continueAnyway'
                    : 'chargerCertificates.batch.resume',
                )}
                pending={change.isPending && confirming == null}
                onClick={() => {
                  change.reset();
                  if (status === 'stopped') setConfirming('resume');
                  else change.mutate('resume');
                }}
              />
            )}
          </>
        ) : undefined
      }
    >
      {confirming == null && change.isError && <SaveError error={change.error} />}
      <Notice batch={batch} />
      {/* A stopped one names its own lost charger; a running one may wait for any other. */}
      {status === 'running' && <LostChargersNotice />}
      <Card>
        <CardHeader>
          <CardTitle>
            {t('chargerCertificates.batch.groupTitle', {
              current: batch.currentGroup,
              total: batch.groups,
            })}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Progress
            value={batch.total === 0 ? 0 : (endedChargers(batch) / batch.total) * 100}
            aria-label={t('chargerCertificates.batch.progress')}
          />
          <DescriptionList layout="bar">
            <DescriptionItem label={t('chargerCertificates.batch.chargers')}>
              {formatNumberUpTo(batch.total, 0)}
            </DescriptionItem>
            {BATCH_RESULTS.filter((result) => batch.counts[result] > 0).map((result) => (
              <DescriptionItem
                key={result}
                label={t(`chargerCertificates.batch.result.${result}`)}
                {...(result === 'failed' || result === 'not_back'
                  ? { valueClassName: 'text-destructive' }
                  : {})}
              >
                {formatNumberUpTo(batch.counts[result], 0)}
              </DescriptionItem>
            ))}
          </DescriptionList>
          {batch.hiddenChargers > 0 && (
            <p className="text-sm text-muted-foreground">
              {t('chargerCertificates.batch.hiddenChargers', { count: batch.hiddenChargers })}
            </p>
          )}
        </CardContent>
      </Card>
      <Chargers batchId={id} kind={batch.kind} moving={isMoving(batch)} canChange={canChange} />
      <ConfirmDialog
        open={confirming === 'cancel'}
        onOpenChange={() => {
          setConfirming(null);
        }}
        title={t('chargerCertificates.batch.cancelTitle')}
        description={t(
          batch.kind === 'server_root'
            ? 'chargerCertificates.batch.cancelRootDescription'
            : 'chargerCertificates.batch.cancelDescription',
        )}
        confirmLabel={t('chargerCertificates.batch.cancel')}
        cancelLabel={t('chargerCertificates.batch.keep')}
        isPending={change.isPending}
        onConfirm={() => {
          change.mutate('cancel');
          return false;
        }}
      >
        {change.isError && <SaveError error={change.error} />}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirming === 'resume'}
        onOpenChange={() => {
          setConfirming(null);
        }}
        title={t('chargerCertificates.batch.continueTitle', { count: notBack })}
        description={t('chargerCertificates.batch.continueDescription', { count: notBack })}
        confirmLabel={t('chargerCertificates.batch.continueAnyway')}
        isPending={change.isPending}
        onConfirm={() => {
          change.mutate('resume');
          return false;
        }}
      >
        {change.isError && <SaveError error={change.error} />}
      </ConfirmDialog>
    </DetailPage>
  );
}

/** A charger may still move, whatever the batch does. */
const isMoving = ({ status, counts }: CertificateBatch): boolean =>
  status === 'running' ||
  counts.installing + counts.waiting_for_car + counts.offline + counts.not_back > 0;

/** Why no further charger starts, and what to do first. */
function Notice({ batch }: { batch: CertificateBatch }): React.JSX.Element | null {
  const { t } = useTranslation();
  if (batch.status === 'stopped') {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <div>
          <AlertTitle>
            {batch.stoppedBy == null
              ? t('chargerCertificates.batch.stoppedTitleHidden')
              : t('chargerCertificates.batch.stoppedTitle', { name: batch.stoppedBy.name })}
          </AlertTitle>
          <AlertDescription>
            {t('chargerCertificates.batch.stoppedText', { count: batch.counts.not_started })}
          </AlertDescription>
        </div>
      </Alert>
    );
  }
  if (batch.status !== 'paused') return null;
  const failed = batch.pauseReason === 'group_failed';
  return (
    <Alert variant={failed ? 'warning' : 'info'}>
      {failed ? <AlertTriangle className="h-4 w-4" /> : <Info className="h-4 w-4" />}
      <AlertDescription>
        {t(
          failed
            ? 'chargerCertificates.batch.pausedFailed'
            : 'chargerCertificates.batch.pausedOperator',
        )}
      </AlertDescription>
    </Alert>
  );
}

/** A root run has its own words where the others speak of the certificate of the charger. */
const ROOT_NOW = ['installed', 'returning', 'waiting_for_car', 'done', 'cancelled'] as const;

function reasonText(
  charger: BatchCharger,
  kind: BatchKind,
  t: TFunction,
  timezone: string,
): string {
  const { result, reason, state, detail } = charger;
  const now = result === 'installing' ? (reason ?? state) : result;
  const root = kind === 'server_root' ? ROOT_NOW.find((one) => one === now) : undefined;
  if (root != null) {
    return t(`chargerCertificates.batch.rootNow.${root}`, {
      date: formatDateTime(charger.finishedAt ?? charger.stateSince, timezone),
    });
  }
  switch (result) {
    case 'failed': {
      const text = t(
        `chargerCertificates.reason.${reason ?? 'unknown'}` as 'chargerCertificates.reason.blocked',
      );
      return detail == null ? text : `${text} ${t('chargerCertificates.run.words', { detail })}`;
    }
    case 'installing':
      return t(
        `chargerCertificates.run.now.${reason ?? state}` as 'chargerCertificates.run.now.queued',
      );
    case 'not_back':
      return t('chargerCertificates.run.now.not_back', {
        date: formatDateTime(charger.awaySince ?? charger.stateSince, timezone),
      });
    default:
      return t(`chargerCertificates.batch.why.${result}`, {
        date: formatDateTime(charger.finishedAt ?? charger.stateSince, timezone),
      });
  }
}

function Chargers({
  batchId,
  kind,
  moving,
  canChange,
}: {
  batchId: string;
  kind: BatchKind;
  moving: boolean;
  canChange: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const [search, setSearch] = useState('');
  const [result, setResult] = useState<BatchResult | ''>('');
  const sort = useListSort(SORT_KEYS, { result: null });
  const filters = new URLSearchParams(sort.params);
  if (search !== '') filters.set('search', search);
  if (result !== '') filters.set('result', result);
  const { page, setPage, pageSize, pageCount } = useListPage(filters.toString());
  const query = new URLSearchParams(filters);
  query.set('page', String(page));
  query.set('limit', String(pageSize));
  const { data, isLoading, isLoadingError, refetch } = useQuery({
    queryKey: [...BATCHES_KEY, 'batch', batchId, 'chargers', query.toString()],
    queryFn: () =>
      api.get<{ data: BatchCharger[]; total: number }>(
        `/v1/certificate-batches/${batchId}/chargers?${query.toString()}`,
      ),
    placeholderData: keepPreviousData,
    refetchInterval: moving ? BATCH_REFRESH_MS : false,
  });

  return (
    <>
      <Card>
        <CardContent className="p-0">
          <ListFilterBar
            className="p-4"
            search={
              <SearchInput
                value={search}
                onDebouncedChange={setSearch}
                resultCount={data?.total ?? null}
                placeholder={t('chargerCertificates.batch.searchChargers')}
                className="w-full"
              />
            }
            searchLabel={t('common.search')}
            filters={
              <FormField
                id="batch-result"
                label={t('chargerCertificates.batch.resultLabel')}
                as="custom"
              >
                <Select
                  aria-label={t('chargerCertificates.batch.resultLabel')}
                  value={result}
                  onChange={(e) => {
                    setResult(e.target.value as BatchResult | '');
                  }}
                >
                  <option value="">{t('chargerCertificates.batch.allResults')}</option>
                  {BATCH_RESULTS.map((value) => (
                    <option key={value} value={value}>
                      {t(`chargerCertificates.batch.result.${value}`)}
                    </option>
                  ))}
                </Select>
              </FormField>
            }
            activeCount={result === '' ? 0 : 1}
            onClearAll={() => {
              setResult('');
            }}
          />
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="name" sort={sort}>
                  {t('chargerCertificates.type.charger')}
                </SortableTableHead>
                <SortableTableHead sortKey="group" sort={sort}>
                  {t('chargerCertificates.batch.group')}
                </SortableTableHead>
                <SortableTableHead sortKey="result" sort={sort}>
                  {t('chargerCertificates.batch.resultLabel')}
                </SortableTableHead>
                <TableHead>{t('chargerCertificates.batch.reason')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={4}>
                  <LoadingState />
                </TableStateRow>
              )}
              {isLoadingError && (
                <TableStateRow colSpan={4}>
                  <ErrorState
                    onRetry={() => {
                      void refetch();
                    }}
                  />
                </TableStateRow>
              )}
              {data?.data.length === 0 && (
                <TableStateRow colSpan={4}>
                  <EmptyState>{t('chargerCertificates.batch.noChargers')}</EmptyState>
                </TableStateRow>
              )}
              {data?.data.map((charger) => (
                <TableRow
                  key={charger.stationId}
                  data-testid={`batch-charger-${charger.stationId}`}
                >
                  <TableCell className="font-medium">
                    <EntityLink
                      to={`/stations/${charger.stationId}?tab=certificates`}
                      className="text-link hover:underline"
                      fallback={charger.name}
                    >
                      {charger.name}
                    </EntityLink>
                  </TableCell>
                  <TableCell>{formatNumberUpTo(charger.group, 0)}</TableCell>
                  <TableCell>
                    <Badge variant={RESULT_BADGE[charger.result]}>
                      {t(`chargerCertificates.batch.result.${charger.result}`)}
                    </Badge>
                  </TableCell>
                  <TableCell className="min-w-64 whitespace-normal text-muted-foreground">
                    {reasonText(charger, kind, t, timezone)}
                    {/* The page of a charger offers its certificate, no root. */}
                    {charger.result === 'failed' && canChange && kind !== 'server_root' && (
                      <EntityLink
                        to={`/stations/${charger.stationId}?tab=certificates`}
                        className="ml-2 whitespace-nowrap text-link hover:underline"
                        fallback={null}
                      >
                        {t('chargerCertificates.batch.tryAgain')}
                      </EntityLink>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Pagination page={page} totalPages={pageCount(data?.total ?? 0)} onPageChange={setPage} />
    </>
  );
}
