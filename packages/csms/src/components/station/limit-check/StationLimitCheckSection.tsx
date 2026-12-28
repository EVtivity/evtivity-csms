// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Info } from 'lucide-react';
import { passedMethod, shapeOutcome, shapeStepIds } from '@evtivity/lib/charging-limit-check';
import type { LoadLimitMethod } from '@evtivity/load-rules/load-allocation';
import { Button } from '@/components/ui/button';
import { api, getApiErrorCode } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime } from '@/lib/timezone';
import { useToast } from '@/components/ui/toast';
import { TabPanel } from '@/components/ui/tab-panel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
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
import { StartButton } from '@/components/start-button';
import { CancelButton } from '@/components/cancel-button';
import { StationLimitCheckStep, shapeLabel } from './StationLimitCheckStep';
import { limitMethodLabel } from '@/components/load-management/limit-method-label';
import { LimitCheckSwitchOver } from './LimitCheckSwitchOver';
import {
  LIMIT_CHECK_ANCHOR,
  isStepState,
  type LimitCheckView,
  type LimitMethodStatusView,
} from './limit-check-types';
import { ProgressLine } from '@/components/ui/progress-line';
import { useListPage } from '@/hooks/use-list-page';

interface Props {
  stationId: string;
  isOnline: boolean;
  ocppProtocol?: string | null;
  /** The station is balanced per EVSE, so the whole-station method adds a TxProfile per EVSE. */
  perEvse?: boolean;
  /** The station takes EVSE Default Limits only (`evseDefaultsOnly`): no Use of the Whole-Station Limit. */
  defaultsOnly?: boolean;
  timezone: string;
}

/** One method tab: the tab key, the method it selects, and the shape it tests. */
const METHOD_TABS = [
  { key: 'station', method: 'station_max', shape: 'station_limit' },
  { key: 'l1', method: 'evse_defaults_l1', shape: 'connector_default_l1' },
  { key: 'l0', method: 'evse_defaults_l0', shape: 'connector_default_l0' },
] as const;

const GENERAL_STEP_IDS = ['settings', 'profiles'] as const;

/** Method results the General tab lists: every finished state but passed, which has its own card. */
const GENERAL_RESULT_STATES: readonly string[] = ['failed', 'conflict', 'warning', 'skipped'];

/** The state badge of a method tab label: solid fills only, readable on the active trigger. */
const TAB_STATE_BADGE_VARIANT: Record<
  string,
  'success' | 'destructive' | 'warning' | 'info' | 'secondary'
> = {
  passed: 'success',
  failed: 'destructive',
  conflict: 'destructive',
  warning: 'warning',
  running: 'info',
  skipped: 'secondary',
  pending: 'secondary',
  notRun: 'secondary',
};

export function StationLimitCheckSection({
  stationId,
  isOnline,
  ocppProtocol,
  perEvse = false,
  defaultsOnly = false,
  timezone,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canRun = useHasPermission('loadManagement:write');
  const [tab, setTab] = useState('general');
  const [useMethod, setUseMethod] = useState<LoadLimitMethod | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { page, setPage, pageSize, pageCount } = useListPage();
  // The check that waits for the answer to "Send Without a Full Profile Check?".
  const [uncheckedId, setUncheckedId] = useState<string | null>(null);
  const base = `/v1/stations/${stationId}/limit-checks`;
  useEffect(() => {
    if (window.location.hash === `#${LIMIT_CHECK_ANCHOR}`) {
      document.getElementById(LIMIT_CHECK_ANCHOR)?.scrollIntoView();
    }
  }, []);
  const keyPrefix = ['stations', stationId, 'limit-checks'] as const;

  const status = useQuery({
    queryKey: [...keyPrefix, 'status'],
    queryFn: () => api.get<LimitMethodStatusView>(`${base}/status`),
    refetchInterval: (q) => (q.state.data?.runningCheckId != null ? 2000 : false),
  });
  const history = useQuery({
    queryKey: [...keyPrefix, 'list', page, pageSize],
    queryFn: () =>
      api.get<{ data: LimitCheckView[]; total: number }>(
        `${base}?page=${String(page)}&limit=${String(pageSize)}`,
      ),
  });
  const shownId = selectedId ?? status.data?.runningCheckId ?? history.data?.data[0]?.id ?? null;
  const check = useQuery({
    queryKey: [...keyPrefix, 'run', shownId],
    queryFn: () => api.get<LimitCheckView>(`${base}/${String(shownId)}`),
    enabled: shownId != null,
    refetchInterval: (q) =>
      q.state.data?.status === 'running' ||
      (q.state.data?.switchOver?.managed === true && !q.state.data.switchOver.done)
        ? 2000
        : false,
  });

  const refreshAll = (): void => {
    void queryClient.invalidateQueries({ queryKey: [...keyPrefix] });
  };
  // The status says that a check ended, whichever run is on screen: the list reads its result.
  const runningId = status.data?.runningCheckId ?? null;
  const lastRunningId = useRef(runningId);
  useEffect(() => {
    if (lastRunningId.current != null && runningId == null) {
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'limit-checks'] });
    }
    lastRunningId.current = runningId;
  }, [runningId, queryClient, stationId]);
  const onError = (err: unknown): void => {
    toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    // The write can have gone through although its reply was lost: show what is stored.
    refreshAll();
  };

  // A reply is what the run is now: it shows at once, without waiting for the next read.
  const showRun = (check: LimitCheckView): void => {
    queryClient.setQueryData<LimitCheckView>([...keyPrefix, 'run', check.id], (shown) => ({
      ...shown,
      ...check,
    }));
    refreshAll();
  };

  const send = useMutation({
    mutationFn: ({ id, unchecked }: { id: string; unchecked: boolean }) =>
      api.post<LimitCheckView>(`${base}/${id}/run`, { confirmUnchecked: unchecked }),
    onSuccess: showRun,
    onError: (err, vars) => {
      if (getApiErrorCode(err) === 'LIMIT_CHECK_CONFIRMATION_REQUIRED' && !vars.unchecked) {
        setUncheckedId(vars.id);
        return;
      }
      onError(err);
    },
  });
  const start = useMutation({
    mutationFn: () => api.post<LimitCheckView>(base, {}),
    onSuccess: (created) => {
      setSelectedId(created.id);
      showRun(created);
      send.mutate({ id: created.id, unchecked: false });
    },
    onError,
  });
  const cancel = useMutation({
    mutationFn: (id: string) => api.post<LimitCheckView>(`${base}/${id}/cancel`, {}),
    onSuccess: showRun,
    onError,
  });
  const siteId = status.data?.loadManagement.siteId ?? null;
  const setMethod = useMutation({
    mutationFn: (method: LoadLimitMethod) =>
      api.patch(`/v1/sites/${String(siteId)}/stations/${stationId}/load-limit-method`, { method }),
    onSuccess: () => {
      setUseMethod(null);
      // The switch-over shows on the newest run, on General.
      setSelectedId(null);
      setPage(1);
      setTab('general');
      toast({ title: t('limitCheck.applied'), variant: 'success' });
      refreshAll();
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId] });
    },
    onError,
  });

  const run = check.data;
  // The one state of the check, from the first click to its end: the start button, the
  // progress line, the cancel button and the method buttons all follow it.
  const phase =
    cancel.isPending || run?.cancelRequested === true
      ? 'cancelling'
      : start.isPending || send.isPending
        ? 'starting'
        : runningId != null || run?.status === 'running'
          ? 'running'
          : 'idle';
  const sendSteps = run?.steps.filter((s) => s.id !== 'follows_change') ?? [];
  const protocol = ocppProtocol ?? run?.ocppProtocol ?? null;
  const ocpp16 = protocol === 'ocpp1.6';
  const passed = passedMethod(run?.result);
  const currentMethod: LoadLimitMethod = status.data?.method ?? 'station_max';
  const methodLabel = (method: LoadLimitMethod): string =>
    limitMethodLabel(t, method, { ocpp16, perEvse });
  // A past run is named by itself: the station can speak another OCPP version or be
  // balanced another way since.
  const pastLabel = (row: LimitCheckView, method: LoadLimitMethod | null): string =>
    method != null
      ? limitMethodLabel(t, method, {
          ocpp16: row.ocppProtocol === 'ocpp1.6',
          perEvse: false,
        })
      : t('common.na');
  const totalPages = pageCount(history.data?.total ?? 0);
  const methodStates = METHOD_TABS.map((m) => {
    const outcome = run == null ? null : shapeOutcome(run.steps, m.shape);
    const state = outcome != null && isStepState(outcome.state) ? outcome.state : null;
    return { ...m, outcome, state };
  });

  return (
    <div id={LIMIT_CHECK_ANCHOR} className="space-y-6">
      <Tabs value={tab} onValueChange={setTab} data-testid="limit-check-tabs">
        <TabsList>
          <TabsTrigger value="general" data-testid="limit-check-tab-general">
            {t('limitCheck.tabs.general')}
          </TabsTrigger>
          {methodStates.map((m) => (
            <TabsTrigger key={m.key} value={m.key} data-testid={`limit-check-tab-${m.key}`}>
              <span className="inline-flex items-center gap-1.5">
                {methodLabel(m.method)}
                <Badge
                  variant={TAB_STATE_BADGE_VARIANT[m.state ?? 'notRun'] ?? 'secondary'}
                  data-testid={`limit-check-state-${m.key}`}
                >
                  {m.state != null
                    ? t(`limitCheck.states.${m.state}` as const)
                    : t('limitCheck.notRun')}
                </Badge>
              </span>
            </TabsTrigger>
          ))}
          <TabsTrigger value="history" data-testid="limit-check-tab-history">
            {t('limitCheck.history')}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="general">
          <TabPanel
            description={t('limitCheck.description')}
            isLoading={status.isLoading}
            isError={status.isLoadingError}
            onRetry={() => void status.refetch()}
            actions={
              canRun && (phase === 'idle' || phase === 'starting') ? (
                <StartButton
                  access="loadManagement:write"
                  label={t('limitCheck.start')}
                  onClick={() => {
                    start.mutate();
                  }}
                  disabled={!isOnline || phase !== 'idle'}
                />
              ) : undefined
            }
          >
            <div className="space-y-4">
              {phase === 'starting' && (
                <ProgressLine testId="limit-check-starting">
                  {t('limitCheck.starting')}
                </ProgressLine>
              )}
              <Alert variant="info" className="items-start">
                <Info className="mt-0.5 h-4 w-4" aria-hidden="true" />
                <AlertDescription>
                  {t('limitCheck.notice')}
                  {protocol === 'ocpp1.6' && <> {t('limitCheck.notice16')}</>}
                </AlertDescription>
              </Alert>
              {status.data != null && status.data.pendingClears > 0 && (
                <Badge variant="warning">
                  {t('limitCheck.pendingClears', { count: status.data.pendingClears })}
                </Badge>
              )}
              {!isOnline && canRun && phase === 'idle' && (
                <p className="text-sm text-muted-foreground">{t('limitCheck.offline')}</p>
              )}
            </div>
          </TabPanel>

          {run != null && (
            <TabPanel
              title={t('limitCheck.runTitle', { time: formatDateTime(run.startedAt, timezone) })}
              description={
                phase === 'cancelling' ? (
                  <ProgressLine as="inline" testId="limit-check-cancelling">
                    {t('limitCheck.cancelling')}
                  </ProgressLine>
                ) : undefined
              }
              actions={
                run.status === 'running' && canRun ? (
                  <CancelButton
                    label={t('limitCheck.cancel')}
                    disabled={phase === 'cancelling'}
                    onClick={() => {
                      cancel.mutate(run.id);
                    }}
                  />
                ) : undefined
              }
            >
              <div className="min-w-0 space-y-4 wrap-anywhere" data-testid="limit-check-run">
                {run.status === 'incomplete' && (
                  <Alert variant="destructive">
                    <AlertCircle className="h-4 w-4" aria-hidden="true" />
                    <AlertDescription>
                      {t(`limitCheck.incomplete.${run.incompleteReason ?? 'unknown'}` as const)}
                    </AlertDescription>
                  </Alert>
                )}
                <ol className="min-w-0 space-y-2">
                  {sendSteps
                    .filter((s) => (GENERAL_STEP_IDS as readonly string[]).includes(s.id))
                    .map((step) => (
                      <StationLimitCheckStep
                        key={step.id}
                        step={step}
                        summaryOnly
                        ocpp16={ocpp16}
                      />
                    ))}
                  {methodStates
                    .filter((m) => m.state != null && GENERAL_RESULT_STATES.includes(m.state))
                    .map((m) => {
                      const step = run.steps.find((s) => s.id === shapeStepIds(m.shape).shape);
                      return step != null && m.outcome != null ? (
                        <StationLimitCheckStep
                          key={step.id}
                          step={{ ...step, ...m.outcome }}
                          summaryOnly
                          ocpp16={ocpp16}
                        />
                      ) : null;
                    })}
                </ol>
                {run.status === 'completed' && (
                  <div data-testid="limit-check-results">
                    {passed == null ? (
                      <Alert variant="destructive">
                        <AlertCircle className="h-4 w-4" aria-hidden="true" />
                        <AlertDescription>{t('limitCheck.noShapePassed')}</AlertDescription>
                      </Alert>
                    ) : (
                      <div
                        className="flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between"
                        data-testid="limit-check-result"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />
                          <span className="min-w-0 font-medium wrap-anywhere">
                            {run.result?.shape != null
                              ? shapeLabel(t, run.result.shape, ocpp16)
                              : methodLabel(passed)}
                          </span>
                          <Badge variant="success">{t('limitCheck.states.passed')}</Badge>
                          {run.result?.pauseAccepted != null && (
                            <span className="text-sm text-muted-foreground">
                              {run.result.pauseAccepted
                                ? t('limitCheck.pauseYes')
                                : t('limitCheck.pauseNo')}
                            </span>
                          )}
                          {currentMethod !== passed && (
                            <span className="text-sm text-muted-foreground">
                              {t('limitCheck.currentMethodNote', {
                                method: methodLabel(currentMethod),
                              })}
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {run.switchOver != null && <LimitCheckSwitchOver switchOver={run.switchOver} />}
              </div>
            </TabPanel>
          )}
        </TabsContent>

        <TabsContent value="history">
          <TabPanel
            title={t('limitCheck.history')}
            body="flush"
            isLoading={history.isLoading}
            isError={history.isLoadingError}
            onRetry={() => void history.refetch()}
            isEmpty={(history.data?.total ?? 0) === 0}
            emptyMessage={t('limitCheck.noHistory')}
          >
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('limitCheck.columns.started')}</TableHead>
                    <TableHead>{t('limitCheck.columns.status')}</TableHead>
                    <TableHead>{t('limitCheck.columns.passed')}</TableHead>
                    <TableHead>{t('limitCheck.columns.applied')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {history.data?.data.map((row) => (
                    <TableRow
                      key={row.id}
                      className="cursor-pointer"
                      data-testid={`limit-check-row-${row.id}`}
                      aria-selected={row.id === shownId}
                      data-state={row.id === shownId ? 'selected' : undefined}
                      onClick={() => {
                        setSelectedId(row.id);
                      }}
                    >
                      <TableCell data-testid="row-click-target">
                        {formatDateTime(row.startedAt, timezone)}
                      </TableCell>
                      <TableCell>{t(`limitCheck.runStatuses.${row.status}` as const)}</TableCell>
                      <TableCell>{pastLabel(row, passedMethod(row.result))}</TableCell>
                      <TableCell>
                        {row.appliedMethod != null && row.appliedAt != null
                          ? t('limitCheck.appliedAt', {
                              method: pastLabel(row, row.appliedMethod),
                              time: formatDateTime(row.appliedAt, timezone),
                            })
                          : t('common.na')}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="p-4">
              <Pagination
                page={page}
                totalPages={totalPages}
                onPageChange={(next) => {
                  // The check on screen stays, also the newest one nobody picked.
                  setSelectedId(shownId);
                  setPage(next);
                }}
              />
            </div>
          </TabPanel>
        </TabsContent>

        {methodStates.map((m) => {
          const tabSteps =
            run?.steps.filter((s) => s.id.startsWith(`${m.shape}_`) || s.id === m.shape) ?? [];
          // The writer refuses this method on this station.
          const refused = defaultsOnly && m.method === 'station_max';
          return (
            <TabsContent key={m.key} value={m.key}>
              <TabPanel
                title={methodLabel(m.method)}
                description={t(`limitCheck.tabs.${m.key}Desc` as const)}
                actions={
                  canRun && siteId != null && !(refused && currentMethod !== m.method) ? (
                    currentMethod === m.method ? (
                      <Badge variant="secondary" data-testid={`limit-check-current-${m.key}`}>
                        {t('limitCheck.currentMethodBadge')}
                      </Badge>
                    ) : (
                      <Button
                        variant="outline"
                        disabled={phase !== 'idle'}
                        onClick={() => {
                          setUseMethod(m.method);
                        }}
                        data-testid={`limit-check-use-${m.key}`}
                      >
                        {t('limitCheck.use', { method: methodLabel(m.method) })}
                      </Button>
                    )
                  ) : undefined
                }
              >
                <div className="space-y-4">
                  {refused && (
                    <p className="text-sm text-muted-foreground">
                      {t('errors.LOAD_LIMIT_METHOD_NEEDS_STATION_MODE')}
                    </p>
                  )}
                  {run == null ? (
                    <p className="text-sm text-muted-foreground">{t('limitCheck.tabNoRun')}</p>
                  ) : (
                    <ol className="min-w-0 space-y-2">
                      {tabSteps.map((step) => (
                        <StationLimitCheckStep
                          key={step.id}
                          step={step}
                          shapeState={m.state}
                          ocpp16={ocpp16}
                        />
                      ))}
                    </ol>
                  )}
                </div>
              </TabPanel>
            </TabsContent>
          );
        })}
      </Tabs>

      <ConfirmDialog
        open={uncheckedId != null}
        onOpenChange={(open) => {
          if (open || uncheckedId == null) return;
          // Without the answer the check would only wait: it ends with the question.
          setUncheckedId(null);
          cancel.mutate(uncheckedId);
        }}
        title={t('limitCheck.confirmUncheckedTitle')}
        description={t('limitCheck.confirmUncheckedDescription')}
        confirmLabel={t('limitCheck.send')}
        variant="default"
        onConfirm={() => {
          if (uncheckedId != null) send.mutate({ id: uncheckedId, unchecked: true });
          setUncheckedId(null);
          return false;
        }}
      />
      <ConfirmDialog
        open={useMethod != null}
        onOpenChange={(open) => {
          if (!open) setUseMethod(null);
        }}
        title={
          useMethod != null ? t('limitCheck.applyTitle', { method: methodLabel(useMethod) }) : ''
        }
        description={t('limitCheck.applyDescription')}
        confirmLabel={
          useMethod != null ? t('limitCheck.use', { method: methodLabel(useMethod) }) : ''
        }
        variant="default"
        isPending={setMethod.isPending}
        onConfirm={() => {
          if (useMethod != null) setMethod.mutate(useMethod);
          return false;
        }}
      />
    </div>
  );
}
