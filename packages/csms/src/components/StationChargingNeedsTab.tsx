// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Tooltip } from '@/components/ui/tooltip';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Pagination } from '@/components/ui/pagination';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { booleanTexts, textsAt } from '@/lib/sort-texts';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { stationErrorText } from '@/lib/station-error-text';
import { useCanSendOcppCommand } from '@/lib/ocpp-command-access';
import { getErrorMessage } from '@/lib/error-message';
import { formatEnergy, formatNumberUpTo } from '@/lib/formatting';
import { formatDateTime } from '@/lib/timezone';
import { OCPP21_ONLY_MONITOR_TYPES } from '@evtivity/lib/ocpp-version';
import { Ocpp201Option } from '@/components/ocpp201-option';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { FormField } from '@/components/ui/form-field';
import { useListPage } from '@/hooks/use-list-page';

interface SchedulePeriod {
  startPeriod: number;
  limit: number;
}

interface ChargingSchedule {
  chargingRateUnit?: string;
  chargingSchedulePeriod?: SchedulePeriod[];
}

export interface EvChargingNeedsRow {
  id: number;
  evseId: number;
  chargingNeeds: Record<string, unknown>;
  departureTime: string | null;
  requestedEnergyTransfer: string | null;
  controlMode: string | null;
  csmsChargingProfile: {
    payload?: { chargingProfile?: { chargingSchedule?: ChargingSchedule[] } };
    renegotiations?: number;
  } | null;
  updatedAt: string;
}

interface EvChargingScheduleRow {
  id: number;
  evseId: number;
  timeBase: string | null;
  chargingSchedule: ChargingSchedule;
  withinLimits: boolean | null;
  createdAt: string;
}

interface MonitoringRule {
  id: number;
  monitoringId: number | null;
  component: string;
  variable: string;
  type: string;
  value: string;
  severity: number;
  status: string;
  errorInfo: string | null;
  createdAt: string;
}

const MONITOR_TYPES = [
  'UpperThreshold',
  'LowerThreshold',
  'Delta',
  'Periodic',
  'PeriodicClockAligned',
  'TargetDelta',
  'TargetDeltaRelative',
] as const;

const POSITIVE_VALUE_TYPES: ReadonlySet<string> = new Set([
  'Delta',
  'Periodic',
  'PeriodicClockAligned',
]);

const RULE_STATUS_VARIANTS: Record<string, 'default' | 'outline' | 'destructive' | 'secondary'> = {
  pending: 'outline',
  active: 'default',
  error: 'destructive',
  cleared: 'secondary',
};

const RULE_STATUS_LABELS = {
  pending: 'stationChargingNeeds.status.pending',
  active: 'stationChargingNeeds.status.active',
  error: 'stationChargingNeeds.status.error',
  cleared: 'stationChargingNeeds.status.cleared',
} as const;

function ruleStatusLabel(
  status: string,
): (typeof RULE_STATUS_LABELS)[keyof typeof RULE_STATUS_LABELS] {
  return status in RULE_STATUS_LABELS
    ? RULE_STATUS_LABELS[status as keyof typeof RULE_STATUS_LABELS]
    : RULE_STATUS_LABELS.pending;
}

/** The energy the EV asks for (Wh): ISO 15118-2 AC or DC energyAmount, or the -20 target. */
export function requestedEnergyWh(needs: Record<string, unknown>): number | null {
  for (const [key, field] of [
    ['acChargingParameters', 'energyAmount'],
    ['dcChargingParameters', 'energyAmount'],
    ['v2xChargingParameters', 'evTargetEnergyRequest'],
  ] as const) {
    const params = needs[key] as Record<string, unknown> | undefined;
    const value = params?.[field];
    if (typeof value === 'number' && value > 0) return value;
  }
  return null;
}

/** A schedule limit with its unit: W shown as kW, A as A. */
export function formatLimit(limit: number, unit: string | undefined): string {
  return unit === 'A'
    ? `${formatNumberUpTo(limit, 1)} A`
    : `${formatNumberUpTo(limit / 1000, 2)} kW`;
}

function firstLimit(schedule: ChargingSchedule | undefined): string | null {
  const period = schedule?.chargingSchedulePeriod?.[0];
  return period != null ? formatLimit(period.limit, schedule?.chargingRateUnit) : null;
}

interface StationChargingNeedsTabProps {
  stationId: string;
  isOnline: boolean;
  timezone: string;
  ocppProtocol?: string | null;
}

/** The sort keys of `GET /v1/stations/:id/ev-charging-schedules` (`evChargingScheduleListSort in the API`). */
export const EV_CHARGING_SCHEDULE_SORT_KEYS = [
  'evseId',
  'timeBase',
  'withinLimits',
  'receivedAt',
] as const;
export type EvChargingScheduleSortKey = (typeof EV_CHARGING_SCHEDULE_SORT_KEYS)[number];

/** The sort keys of `GET /v1/stations/:id/monitoring-rules` (`monitoringRuleListSort in the API`). */
export const MONITORING_RULE_SORT_KEYS = [
  'component',
  'variable',
  'type',
  'value',
  'severity',
  'monitoringId',
  'status',
  'createdAt',
] as const;
export type MonitoringRuleSortKey = (typeof MONITORING_RULE_SORT_KEYS)[number];

export function StationChargingNeedsTab({
  stationId,
  isOnline,
  timezone,
  ocppProtocol = null,
}: StationChargingNeedsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const is201 = ocppProtocol === 'ocpp2.0.1';
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // Monitors are station configuration: stations:write and
  // settings.stationConfig:write.
  const canWrite = useCanSendOcppCommand()('SetVariableMonitoring');
  const {
    page: schedulePage,
    setPage: setSchedulePage,
    pageSize: limit,
    pageCount,
  } = useListPage();
  const { page: rulePage, setPage: setRulePage, pageCount: rulePageCount } = useListPage();
  const [createOpen, setCreateOpen] = useState(false);
  const [clearTarget, setClearTarget] = useState<MonitoringRule | null>(null);
  const [component, setComponent] = useState('');
  const [variable, setVariable] = useState('');
  const [type, setType] = useState<string>('UpperThreshold');
  const [value, setValue] = useState('');
  const [severity, setSeverity] = useState('0');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // The two tables share the URL sort; their keys differ, so a sort applies to one table.
  const schedulesListSort = useListSort(EV_CHARGING_SCHEDULE_SORT_KEYS, {
    withinLimits: booleanTexts(
      t('stationChargingNeeds.withinLimits'),
      t('stationChargingNeeds.exceedsLimits'),
    ),
  });
  // A new sort starts again at page 1.
  const schedulesSort: ListSort<EvChargingScheduleSortKey> = {
    ...schedulesListSort,
    toggle: (key) => {
      setSchedulePage(1);
      schedulesListSort.toggle(key);
    },
  };
  const schedulesSortQuery = new URLSearchParams(schedulesListSort.params).toString();
  const rulesListSort = useListSort(MONITORING_RULE_SORT_KEYS, {
    type: null,
    severity: null,
    status: textsAt(t, 'stationChargingNeeds.status'),
  });
  // A new sort starts again at page 1.
  const rulesSort: ListSort<MonitoringRuleSortKey> = {
    ...rulesListSort,
    toggle: (key) => {
      setRulePage(1);
      rulesListSort.toggle(key);
    },
  };
  const rulesSortQuery = new URLSearchParams(rulesListSort.params).toString();

  const needsQuery = useQuery({
    queryKey: ['stations', stationId, 'ev-charging-needs'],
    queryFn: () => api.get<EvChargingNeedsRow[]>(`/v1/stations/${stationId}/ev-charging-needs`),
  });

  const schedulesQuery = useQuery({
    queryKey: [
      'stations',
      stationId,
      'ev-charging-schedules',
      schedulePage,
      limit,
      schedulesListSort.params,
    ],
    queryFn: () =>
      api.get<{ data: EvChargingScheduleRow[]; total: number }>(
        `/v1/stations/${stationId}/ev-charging-schedules?page=${String(schedulePage)}&limit=${String(limit)}${schedulesSortQuery === '' ? '' : `&${schedulesSortQuery}`}`,
      ),
  });

  const rulesQuery = useQuery({
    queryKey: ['stations', stationId, 'monitoring-rules', rulePage, limit, rulesListSort.params],
    queryFn: () =>
      api.get<{ data: MonitoringRule[]; total: number }>(
        `/v1/stations/${stationId}/monitoring-rules?page=${String(rulePage)}&limit=${String(limit)}${rulesSortQuery === '' ? '' : `&${rulesSortQuery}`}`,
      ),
  });

  const needs = needsQuery.data;
  const schedules = schedulesQuery.data;
  const rules = rulesQuery.data;

  const createMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.post<MonitoringRule>(`/v1/stations/${stationId}/monitoring-rules`, body),
    onSuccess: () => {
      setCreateOpen(false);
    },
    onError: (err: unknown) => {
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
    // A refused monitor is stored as error too: refresh either way.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'monitoring-rules'] });
    },
  });

  const clearMutation = useMutation({
    mutationFn: (ruleId: number) =>
      api.delete(`/v1/stations/${stationId}/monitoring-rules/${String(ruleId)}`),
    // Also after a refusal: another person may have cleared the monitor meanwhile.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'monitoring-rules'] });
    },
    onError: (err: unknown) => {
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (component.trim() === '') errors.component = t('validation.required');
    if (variable.trim() === '') errors.variable = t('validation.required');
    const numeric = Number(value);
    if (value.trim() === '' || !Number.isFinite(numeric)) {
      errors.value = t('validation.required');
    } else if (POSITIVE_VALUE_TYPES.has(type) && numeric <= 0) {
      errors.value = t('stationChargingNeeds.valueMustBePositive');
    }
    return errors;
  }
  const errors = getValidationErrors();

  function handleCreate(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    createMutation.mutate({
      component: component.trim(),
      variable: variable.trim(),
      type,
      value: Number(value),
      severity: Number(severity),
    });
  }

  const needsRows = needs ?? [];
  const scheduleRows = schedules?.data ?? [];
  const ruleRows = rules?.data ?? [];

  return (
    <>
      <TabPanel
        title={t('stations.chargingNeedsTab')}
        isLoading={needsQuery.isLoading}
        isError={needsQuery.isLoadingError}
        onRetry={() => {
          void needsQuery.refetch();
        }}
        isEmpty={needsRows.length === 0}
        emptyMessage={t('stationChargingNeeds.noNeeds')}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('stationChargingNeeds.evse')}</TableHead>
              <TableHead>{t('stationChargingNeeds.energyTransfer')}</TableHead>
              <TableHead>{t('stationChargingNeeds.controlMode')}</TableHead>
              <TableHead>{t('stationChargingNeeds.requestedEnergy')}</TableHead>
              <TableHead>{t('stationChargingNeeds.departureTime')}</TableHead>
              <TableHead>{t('stationChargingNeeds.csmsLimit')}</TableHead>
              <TableHead>{t('stationChargingNeeds.updated')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {needsRows.map((row) => {
              const energy = requestedEnergyWh(row.chargingNeeds);
              const csmsLimit = firstLimit(
                row.csmsChargingProfile?.payload?.chargingProfile?.chargingSchedule?.[0],
              );
              return (
                <TableRow key={row.id}>
                  <TableCell>{String(row.evseId)}</TableCell>
                  <TableCell>{row.requestedEnergyTransfer ?? '-'}</TableCell>
                  <TableCell>{row.controlMode ?? '-'}</TableCell>
                  <TableCell>{energy != null ? formatEnergy(energy) : '-'}</TableCell>
                  <TableCell>
                    {row.departureTime != null ? formatDateTime(row.departureTime, timezone) : '-'}
                  </TableCell>
                  <TableCell>{csmsLimit ?? t('stationChargingNeeds.noProfileSent')}</TableCell>
                  <TableCell>{formatDateTime(row.updatedAt, timezone)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TabPanel>

      <TabPanel
        title={t('stationChargingNeeds.schedulesTitle')}
        isLoading={schedulesQuery.isLoading}
        isError={schedulesQuery.isLoadingError}
        onRetry={() => {
          void schedulesQuery.refetch();
        }}
        isEmpty={scheduleRows.length === 0}
        emptyMessage={t('stationChargingNeeds.noSchedules')}
      >
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="evseId" sort={schedulesSort}>
                  {t('stationChargingNeeds.evse')}
                </SortableTableHead>
                <SortableTableHead sortKey="timeBase" sort={schedulesSort}>
                  {t('stationChargingNeeds.timeBase')}
                </SortableTableHead>
                <TableHead>{t('stationChargingNeeds.firstLimit')}</TableHead>
                <TableHead>{t('stationChargingNeeds.periods')}</TableHead>
                <SortableTableHead sortKey="withinLimits" sort={schedulesSort}>
                  {t('stationChargingNeeds.check')}
                </SortableTableHead>
                <SortableTableHead sortKey="receivedAt" sort={schedulesSort}>
                  {t('stationChargingNeeds.received')}
                </SortableTableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {scheduleRows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>{String(row.evseId)}</TableCell>
                  <TableCell>
                    {row.timeBase != null ? formatDateTime(row.timeBase, timezone) : '-'}
                  </TableCell>
                  <TableCell>{firstLimit(row.chargingSchedule) ?? '-'}</TableCell>
                  <TableCell>
                    {String(row.chargingSchedule.chargingSchedulePeriod?.length ?? 0)}
                  </TableCell>
                  <TableCell>
                    {row.withinLimits == null ? (
                      <Badge variant="outline">{t('stationChargingNeeds.notChecked')}</Badge>
                    ) : row.withinLimits ? (
                      <Badge variant="default">{t('stationChargingNeeds.withinLimits')}</Badge>
                    ) : (
                      <Badge variant="destructive">{t('stationChargingNeeds.exceedsLimits')}</Badge>
                    )}
                  </TableCell>
                  <TableCell>{formatDateTime(row.createdAt, timezone)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="mt-4">
            <Pagination
              page={schedulePage}
              totalPages={pageCount(schedules?.total ?? 0)}
              onPageChange={setSchedulePage}
            />
          </div>
        </>
      </TabPanel>

      <TabPanel
        title={t('stationChargingNeeds.monitorsTitle')}
        isLoading={rulesQuery.isLoading}
        isError={rulesQuery.isLoadingError}
        onRetry={() => {
          void rulesQuery.refetch();
        }}
        isEmpty={ruleRows.length === 0}
        emptyMessage={t('stationChargingNeeds.noMonitors')}
        actions={
          canWrite ? (
            <DisabledWithReason
              reason={t('stationChargingNeeds.stationOffline')}
              active={!isOnline}
            >
              <CreateButton
                access={canWrite}
                label={t('stationChargingNeeds.addMonitor')}
                disabled={!isOnline}
                onClick={() => {
                  // A new monitor starts empty, also after a cancelled one.
                  setHasSubmitted(false);
                  setComponent('');
                  setVariable('');
                  setType('UpperThreshold');
                  setValue('');
                  setSeverity('0');
                  setCreateOpen(true);
                }}
              />
            </DisabledWithReason>
          ) : undefined
        }
      >
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="component" sort={rulesSort}>
                  {t('stationChargingNeeds.component')}
                </SortableTableHead>
                <SortableTableHead sortKey="variable" sort={rulesSort}>
                  {t('stationChargingNeeds.variable')}
                </SortableTableHead>
                <SortableTableHead sortKey="type" sort={rulesSort}>
                  {t('stationChargingNeeds.monitorType')}
                </SortableTableHead>
                <SortableTableHead sortKey="value" sort={rulesSort}>
                  {t('stationChargingNeeds.value')}
                </SortableTableHead>
                <SortableTableHead sortKey="severity" sort={rulesSort}>
                  {t('stationChargingNeeds.severity')}
                </SortableTableHead>
                <SortableTableHead sortKey="monitoringId" sort={rulesSort}>
                  {t('stationChargingNeeds.monitorId')}
                </SortableTableHead>
                <SortableTableHead sortKey="status" sort={rulesSort}>
                  {t('common.status')}
                </SortableTableHead>
                <SortableTableHead sortKey="createdAt" sort={rulesSort}>
                  {t('common.created')}
                </SortableTableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {ruleRows.map((rule) => (
                <TableRow key={rule.id}>
                  <TableCell>{rule.component}</TableCell>
                  <TableCell>{rule.variable}</TableCell>
                  <TableCell>{rule.type}</TableCell>
                  <TableCell>{rule.value}</TableCell>
                  <TableCell>{String(rule.severity)}</TableCell>
                  <TableCell>
                    {rule.monitoringId != null ? String(rule.monitoringId) : '-'}
                  </TableCell>
                  <TableCell>
                    {rule.errorInfo != null ? (
                      <Tooltip content={stationErrorText(t, rule.errorInfo)}>
                        <Badge variant={RULE_STATUS_VARIANTS[rule.status] ?? 'outline'}>
                          {t(ruleStatusLabel(rule.status))}
                        </Badge>
                      </Tooltip>
                    ) : (
                      <Badge variant={RULE_STATUS_VARIANTS[rule.status] ?? 'outline'}>
                        {t(ruleStatusLabel(rule.status))}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>{formatDateTime(rule.createdAt, timezone)}</TableCell>
                  <TableCell>
                    {canWrite && rule.status !== 'cleared' && (
                      <RemoveIconButton
                        access={canWrite}
                        title={t('stationChargingNeeds.clearMonitor')}
                        subject={`${rule.component} ${rule.variable}, ${rule.type} ${rule.value}`}
                        disabled={clearMutation.isPending}
                        onClick={() => {
                          setClearTarget(rule);
                        }}
                      />
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="mt-4">
            <Pagination
              page={rulePage}
              totalPages={rulePageCount(rules?.total ?? 0)}
              onPageChange={setRulePage}
            />
          </div>
        </>
      </TabPanel>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('stationChargingNeeds.addMonitor')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreate} noValidate className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="monitor-component"
                label={t('stationChargingNeeds.component')}
                error={hasSubmitted && errors.component}
              >
                <Input
                  id="monitor-component"
                  value={component}
                  maxLength={50}
                  placeholder="EVSE"
                  onChange={(e) => {
                    setComponent(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="monitor-variable"
                label={t('stationChargingNeeds.variable')}
                error={hasSubmitted && errors.variable}
              >
                <Input
                  id="monitor-variable"
                  value={variable}
                  maxLength={50}
                  placeholder="Power"
                  onChange={(e) => {
                    setVariable(e.target.value);
                  }}
                />
              </FormField>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
              <FormField id="monitor-type" label={t('stationChargingNeeds.monitorType')}>
                <Select
                  id="monitor-type"
                  value={type}
                  onChange={(e) => {
                    setType(e.target.value);
                  }}
                >
                  {MONITOR_TYPES.map((m) => (
                    <Ocpp201Option
                      key={m}
                      value={m}
                      unavailable={is201 && OCPP21_ONLY_MONITOR_TYPES.includes(m)}
                    />
                  ))}
                </Select>
              </FormField>
              <FormField
                id="monitor-value"
                label={t('stationChargingNeeds.value')}
                error={hasSubmitted && errors.value}
              >
                <Input
                  id="monitor-value"
                  type="number"
                  value={value}
                  onChange={(e) => {
                    setValue(e.target.value);
                  }}
                />
              </FormField>
              <FormField id="monitor-severity" label={t('stationChargingNeeds.severity')}>
                <Select
                  id="monitor-severity"
                  value={severity}
                  onChange={(e) => {
                    setSeverity(e.target.value);
                  }}
                >
                  {Array.from({ length: 10 }, (_, i) => (
                    <option key={i} value={String(i)}>
                      {String(i)}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>
            <DialogFooter>
              <CancelButton
                onClick={() => {
                  setCreateOpen(false);
                }}
              />
              <CreateButton
                access={canWrite}
                type="submit"
                disabled={createMutation.isPending}
                label={t('common.create')}
                pending={createMutation.isPending}
              />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={clearTarget != null}
        onOpenChange={(open) => {
          if (!open) setClearTarget(null);
        }}
        title={t('stationChargingNeeds.clearMonitor')}
        description={t('stationChargingNeeds.confirmClearMonitor')}
        confirmLabel={t('stationChargingNeeds.clearMonitor')}
        onConfirm={() => {
          if (clearTarget != null) clearMutation.mutate(clearTarget.id);
        }}
      />
    </>
  );
}
