// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useTab } from '@/hooks/use-tab';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { CheckCircle, XCircle, MinusCircle, ChevronDown, ChevronRight } from 'lucide-react';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { LoadingLogo } from '@/components/loading-logo';
import { StatTile } from '@/components/ui/stat-tile';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState } from '@/components/ui/content-state';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  ExpandedTableRow,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ListFilterBar } from '@/components/FilterBar';
import { DetailPage } from '@/components/ui/detail-page';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { api } from '@/lib/api';
import { formatNumber, formatPercentFixed } from '@/lib/formatting';
import { SectionHeading } from '@/components/ui/section-heading';
import { Pagination } from '@/components/ui/pagination';
import { FieldError } from '@/components/ui/field-error';
import { useClientPage } from '@/hooks/use-client-page';

const OCPP_VERSION_LABELS: Record<string, string> = {
  'ocpp1.6': 'OCPP 1.6',
  'ocpp2.0.1': 'OCPP 2.0.1',
  'ocpp2.1': 'OCPP 2.1',
};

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
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

interface StepResult {
  step: number;
  description: string;
  status: 'passed' | 'failed' | 'skipped';
  expected?: string;
  actual?: string;
}

interface TestResult {
  id: number;
  testId: string;
  testName: string;
  module: string;
  ocppVersion: string;
  status: string;
  durationMs: number;
  steps: StepResult[] | null;
  error: string | null;
  notApplicableItem: string | null;
  notApplicableReason: string | null;
}

interface ModuleSummary {
  module: string;
  ocppVersion: string;
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  errors: number;
  notApplicable: number;
}

const LIST_PATH = '/settings?tab=conformance';

/** The label of a test or step status; a status a newer server adds shows as sent. */
function testStatusLabel(status: string, t: TFunction): string {
  return t(`conformance.statuses.${status}`, { defaultValue: status });
}

function testStatusBadge(status: string, t: TFunction): React.JSX.Element {
  const variants: Record<string, 'success' | 'destructive' | 'secondary' | 'warning' | 'info'> = {
    passed: 'success',
    failed: 'destructive',
    skipped: 'secondary',
    error: 'warning',
    notApplicable: 'info',
  };
  return <Badge variant={variants[status] ?? 'secondary'}>{testStatusLabel(status, t)}</Badge>;
}

/** Pass rate over the tests that apply: the PICS excludes notApplicable tests. */
function passRate(passed: number, total: number, notApplicable: number, digits: number): string {
  const applicable = total - notApplicable;
  return applicable > 0 ? formatPercentFixed((passed / applicable) * 100, digits) : '-';
}

export function ConformanceDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const { runId } = useParams<{ runId: string }>();
  const [activeTab, setActiveTab] = useTab('modules');
  const [moduleFilter, setModuleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [expandedTests, setExpandedTests] = useState<Set<number>>(new Set());

  const [isPolling, setIsPolling] = useState(true);

  const {
    data: detail,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['octt-runs', runId, moduleFilter, statusFilter],
    queryFn: () => {
      let url = `/v1/octt/runs/${runId ?? ''}`;
      const params = new URLSearchParams();
      if (moduleFilter !== 'all') params.set('module', moduleFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (params.toString() !== '') url += `?${params.toString()}`;
      return api.get<{ run: OcttRun; results: TestResult[] }>(url);
    },
    // Nothing loaded: the page shows the error and waits for Retry.
    refetchInterval: (query) => (isPolling && query.state.data != null ? 3000 : false),
  });
  // A new module or status filter starts at page 1.
  const {
    pageItems: resultsOnPage,
    page,
    totalPages: resultTotalPages,
    setPage,
  } = useClientPage(detail?.results ?? [], `${moduleFilter}|${statusFilter}`);

  const isRunInProgress = detail?.run.status === 'running' || detail?.run.status === 'pending';
  useEffect(() => {
    if (!isRunInProgress && isPolling && detail != null) setIsPolling(false);
  }, [isRunInProgress, isPolling, detail]);

  const {
    data: moduleSummary,
    isLoading: moduleSummaryLoading,
    isLoadingError: moduleSummaryError,
    refetch: refetchModuleSummary,
  } = useQuery({
    queryKey: ['octt-runs', runId, 'summary'],
    queryFn: () => api.get<ModuleSummary[]>(`/v1/octt/runs/${runId ?? ''}/summary`),
    refetchInterval: isPolling ? 3000 : false,
  });

  const moduleVersions = [...new Set((moduleSummary ?? []).map((m) => m.ocppVersion))].sort();

  const toggleExpand = (id: number): void => {
    setExpandedTests((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (isLoading) {
    return <LoadingLogo />;
  }

  const run = detail?.run;
  if (run == null) {
    return (
      <DetailLoadError
        backTo={LIST_PATH}
        title={t('conformance.title')}
        error={error}
        onRetry={refetch}
      />
    );
  }

  const rate = passRate(run.passed, run.totalTests, run.notApplicable, 1);
  // Every module of the run: the results hold only those of the chosen filters.
  const modules = [
    ...new Set((moduleSummary ?? detail?.results ?? []).map((entry) => entry.module)),
  ].sort();

  return (
    <DetailPage
      backTo={LIST_PATH}
      title={
        <>
          {t('conformance.runDetail')} #{run.id}
        </>
      }
      nav={<EntityNavButtons resource="octt/runs" basePath="/conformance" currentId={runId} />}
    >
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-4">
        <StatTile label={t('conformance.total')} value={run.totalTests} />
        <StatTile label={t('conformance.passed')} value={run.passed} tone="success" />
        <StatTile label={t('conformance.failed')} value={run.failed} tone="destructive" />
        <StatTile label={t('conformance.skipped')} value={run.skipped} />
        <StatTile label={t('conformance.errors')} value={run.errors} tone="warning" />
        <StatTile label={t('conformance.notApplicable')} value={run.notApplicable} tone="muted" />
        <StatTile label={t('conformance.passRate')} value={rate} />
        <StatTile
          label={t('conformance.duration')}
          value={run.durationMs != null ? `${formatNumber(run.durationMs / 1000, 1)}s` : '-'}
        />
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="modules">{t('conformance.moduleBreakdown')}</TabsTrigger>
          <TabsTrigger value="results">{t('conformance.testResults')}</TabsTrigger>
        </TabsList>

        <TabsContent value="modules">
          <TabPanel
            title={t('conformance.moduleBreakdown')}
            bodyClassName="space-y-6"
            isLoading={moduleSummaryLoading}
            isError={moduleSummaryError}
            onRetry={() => {
              void refetchModuleSummary();
            }}
            isEmpty={moduleSummary == null || moduleSummary.length === 0}
            emptyMessage={t('conformance.noModuleData')}
          >
            {moduleVersions.map((version) => {
              const versionModules = (moduleSummary ?? []).filter((m) => m.ocppVersion === version);
              return (
                <div key={version}>
                  <SectionHeading
                    className="text-muted-foreground mb-2"
                    title={OCPP_VERSION_LABELS[version] ?? version}
                  />
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('conformance.module')}</TableHead>
                        <TableHead className="text-right">{t('conformance.total')}</TableHead>
                        <TableHead className="text-right">{t('conformance.passed')}</TableHead>
                        <TableHead className="text-right">{t('conformance.failed')}</TableHead>
                        <TableHead className="text-right">
                          {t('conformance.notApplicable')}
                        </TableHead>
                        <TableHead className="text-right">{t('conformance.passRate')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {versionModules.map((m) => (
                        <TableRow key={`${version}-${m.module}`}>
                          <TableCell className="font-medium">{m.module}</TableCell>
                          <TableCell className="text-right">{m.total}</TableCell>
                          <TableCell className="text-right text-success">{m.passed}</TableCell>
                          <TableCell className="text-right text-destructive">{m.failed}</TableCell>
                          <TableCell className="text-right text-muted-foreground">
                            {m.notApplicable}
                          </TableCell>
                          <TableCell className="text-right">
                            {passRate(m.passed, m.total, m.notApplicable, 0)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              );
            })}
          </TabPanel>
        </TabsContent>

        <TabsContent value="results">
          <TabPanel
            title={t('conformance.testResults')}
            filterBar={
              <ListFilterBar
                layout="inline"
                filters={
                  <>
                    <Select
                      aria-label={t('common.filterByModule')}
                      className="w-[180px]"
                      value={moduleFilter}
                      onChange={(e) => {
                        setModuleFilter(e.target.value);
                      }}
                    >
                      <option value="all">{t('conformance.allModules')}</option>
                      {modules.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </Select>
                    <Select
                      aria-label={t('common.filterByStatus')}
                      className="w-[140px]"
                      value={statusFilter}
                      onChange={(e) => {
                        setStatusFilter(e.target.value);
                      }}
                    >
                      <option value="all">{t('conformance.allStatuses')}</option>
                      <option value="passed">{t('conformance.passed')}</option>
                      <option value="failed">{t('conformance.failed')}</option>
                      <option value="skipped">{t('conformance.skipped')}</option>
                      <option value="error">{t('conformance.errors')}</option>
                      <option value="notApplicable">{t('conformance.notApplicable')}</option>
                    </Select>
                  </>
                }
                activeCount={
                  [
                    moduleFilter !== 'all' ? moduleFilter : '',
                    statusFilter !== 'all' ? statusFilter : '',
                  ].filter(Boolean).length
                }
              />
            }
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8" />
                  <TableHead>{t('conformance.testId')}</TableHead>
                  <TableHead>{t('conformance.version')}</TableHead>
                  <TableHead>{t('conformance.testName')}</TableHead>
                  <TableHead>{t('conformance.module')}</TableHead>
                  <TableHead>{t('conformance.status')}</TableHead>
                  <TableHead className="text-right">{t('conformance.duration')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {resultsOnPage.map((result) => (
                  <ResultRow
                    key={result.id}
                    result={result}
                    expanded={expandedTests.has(result.id)}
                    onToggle={() => {
                      toggleExpand(result.id);
                    }}
                    t={t}
                  />
                ))}
              </TableBody>
            </Table>
            {(detail?.results.length ?? 0) === 0 && (
              <EmptyState>{t('common.noResults')}</EmptyState>
            )}
            <Pagination page={page} totalPages={resultTotalPages} onPageChange={setPage} />
          </TabPanel>
        </TabsContent>
      </Tabs>
    </DetailPage>
  );
}

function ResultRow({
  result,
  expanded,
  onToggle,
  t,
}: {
  result: {
    id: number;
    testId: string;
    testName: string;
    module: string;
    ocppVersion: string;
    status: string;
    durationMs: number;
    steps:
      | { step: number; description: string; status: string; expected?: string; actual?: string }[]
      | null;
    error: string | null;
    notApplicableItem: string | null;
    notApplicableReason: string | null;
  };
  expanded: boolean;
  onToggle: () => void;
  t: TFunction;
}): React.JSX.Element {
  return (
    <>
      <TableRow
        className="cursor-pointer hover:bg-muted/50"
        data-testid={`conformance-result-row-${result.testId}`}
        onClick={onToggle}
      >
        <TableCell data-testid="row-click-target">
          {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </TableCell>
        <TableCell>{result.testId}</TableCell>
        <TableCell>{OCPP_VERSION_LABELS[result.ocppVersion] ?? result.ocppVersion}</TableCell>
        <TableCell>{result.testName}</TableCell>
        <TableCell>{result.module}</TableCell>
        <TableCell>{testStatusBadge(result.status, t)}</TableCell>
        <TableCell className="text-right text-xs text-muted-foreground">
          {result.durationMs}ms
        </TableCell>
      </TableRow>
      {expanded && (
        <ExpandedTableRow colSpan={6}>
          {result.error != null && <FieldError className="mb-2">{result.error}</FieldError>}
          {result.status === 'notApplicable' ? (
            <div className="space-y-1 text-sm" data-testid="conformance-not-applicable-reason">
              {result.notApplicableItem != null && (
                <p className="text-muted-foreground">
                  {t('conformance.picsItem')}: {result.notApplicableItem}
                </p>
              )}
              <p>{result.notApplicableReason ?? t('conformance.notApplicable')}</p>
            </div>
          ) : result.steps != null && result.steps.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-12">#</TableHead>
                  <TableHead>{t('conformance.stepDescription')}</TableHead>
                  <TableHead>{t('conformance.expected')}</TableHead>
                  <TableHead>{t('conformance.actual')}</TableHead>
                  <TableHead>{t('conformance.status')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.steps.map((step) => (
                  <TableRow key={step.step}>
                    <TableCell>{step.step}</TableCell>
                    <TableCell>{step.description}</TableCell>
                    <TableCell className="text-xs">{step.expected ?? '-'}</TableCell>
                    <TableCell className="text-xs">{step.actual ?? '-'}</TableCell>
                    <TableCell>
                      {step.status === 'passed' ? (
                        <CheckCircle
                          className="h-4 w-4 text-success"
                          role="img"
                          aria-label={testStatusLabel(step.status, t)}
                        />
                      ) : step.status === 'skipped' ? (
                        <MinusCircle
                          className="h-4 w-4 text-muted-foreground"
                          role="img"
                          aria-label={testStatusLabel(step.status, t)}
                        />
                      ) : (
                        <XCircle
                          className="h-4 w-4 text-destructive"
                          role="img"
                          aria-label={testStatusLabel(step.status, t)}
                        />
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <EmptyState>{t('conformance.noSteps')}</EmptyState>
          )}
        </ExpandedTableRow>
      )}
    </>
  );
}
