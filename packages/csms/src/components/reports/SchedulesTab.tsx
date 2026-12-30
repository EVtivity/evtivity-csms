// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isEmailAddress } from '@evtivity/lib/email-address';
import { SCHEDULE_DAY_OF_MONTH_MAX, type ReportPeriod } from '@evtivity/lib/report-period';
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Pagination } from '@/components/ui/pagination';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { wholeNumberError } from '@/lib/field-checks';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { Button } from '@/components/ui/button';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { DateRangeControl } from '@/components/DateRangeControl';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { LoadingLogo } from '@/components/loading-logo';
import { reportTypeFilters, reportTypeFormats, useReportTypes } from '@/hooks/use-report-types';
import {
  DASHBOARD_REPORT_FILTERS,
  FinanceReportFilters,
  readFinanceFilterValues,
  reportFiltersFor,
} from '@/components/reports/FinanceReportFilters';
import {
  STATION_FILTER_KEYS,
  StationReportFilters,
  readStationFilterValues,
} from '@/components/reports/StationReportFilters';
import { ReportPeriodField } from '@/components/reports/ReportPeriodField';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { ErrorState, EmptyState } from '@/components/ui/content-state';
import { SaveError } from '@/components/ui/field-error';
import { useFormErrors } from '@/hooks/use-form-errors';
import { FormField } from '@/components/ui/form-field';
import { useHasPermission } from '@/lib/auth';
import { useClientPage } from '@/hooks/use-client-page';

interface Schedule {
  id: number;
  name: string;
  reportType: string;
  format: string;
  frequency: string;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  recipientEmails: string[];
  filters: Record<string, string> | null;
  /** Also when the viewer may not read which driver, and `filters` leaves it out. */
  filteredByDriver?: boolean;
  reportPeriod: ReportPeriod;
  isEnabled: boolean;
  lastRunAt?: string | null;
  nextRunAt?: string | null;
  createdAt: string;
}

const FREQUENCIES = ['daily', 'weekly', 'monthly'] as const;

/** The period a new schedule covers: the last whole day, week or month before each run. */
function periodOfFrequency(frequency: string): ReportPeriod {
  if (frequency === 'weekly') return 'previousWeek';
  return frequency === 'monthly' ? 'previousMonth' : 'previousDay';
}

const DAY_KEYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

const emailList = (typed: string): string[] =>
  typed
    .split(',')
    .map((email) => email.trim())
    .filter((email) => email !== '');

function scheduleForm(schedule: Schedule | null) {
  return {
    name: schedule?.name ?? '',
    reportType: schedule?.reportType ?? '',
    format: schedule?.format ?? '',
    frequency: schedule?.frequency ?? FREQUENCIES[0],
    dayOfWeek: schedule?.dayOfWeek ?? 0,
    dayOfMonth: String(schedule?.dayOfMonth ?? 1),
    recipientEmails: (schedule?.recipientEmails ?? []).join(', '),
    dateFrom: schedule?.filters?.['dateFrom'] ?? '',
    dateTo: schedule?.filters?.['dateTo'] ?? '',
    reportPeriod: schedule?.reportPeriod ?? periodOfFrequency(FREQUENCIES[0]),
    financeFilters: readFinanceFilterValues(schedule?.filters ?? null),
    stationFilters: readStationFilterValues(schedule?.filters ?? null),
  };
}

export function SchedulesTab(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();
  const canWriteReports = useHasPermission('reports:write');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<Schedule | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);

  // Form state
  const [form, setForm, , base] = useLoadedValues(scheduleForm(editingSchedule), undefined, {
    recordId: dialogOpen ? String(editingSchedule?.id ?? 'new') : 'closed',
  });
  const {
    name,
    reportType,
    format,
    frequency,
    dayOfWeek,
    dayOfMonth,
    recipientEmails,
    dateFrom,
    dateTo,
    reportPeriod,
    financeFilters,
    stationFilters,
  } = form;
  const setField = fieldSetter(setForm);
  const setName = setField('name');
  const setReportType = setField('reportType');
  const setFormat = setField('format');
  const setFrequency = setField('frequency');
  const setDayOfWeek = setField('dayOfWeek');
  const setDayOfMonth = setField('dayOfMonth');
  const setRecipientEmails = setField('recipientEmails');
  const setDateFrom = setField('dateFrom');
  const setDateTo = setField('dateTo');
  const setReportPeriod = setField('reportPeriod');
  const setFinanceFilters = setField('financeFilters');
  const setStationFilters = setField('stationFilters');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const {
    all: reportTypes,
    schedulable: offered,
    isError: reportTypesError,
    refetch: refetchReportTypes,
  } = useReportTypes();
  // A new schedule starts on the first schedulable type and its first format.
  const selectedType = reportType !== '' ? reportType : (offered[0]?.type ?? '');
  const formats = reportTypeFormats(reportTypes, selectedType);
  // Unlike GenerateTab, fall back to the stored format, so saving an edited schedule
  // keeps its format while the types are not loaded.
  const selectedFormat = formats.includes(format) ? format : (formats[0] ?? format);
  const typeFilters = reportTypeFilters(reportTypes, selectedType);

  const {
    data: schedulesResponse,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['report-schedules'],
    queryFn: () => api.get<{ data: Schedule[] }>('/v1/report-schedules'),
  });

  const schedules = schedulesResponse?.data;
  const {
    pageItems: schedulesOnPage,
    page: schedulePage,
    totalPages: scheduleTotalPages,
    setPage: setSchedulePage,
  } = useClientPage(schedules ?? []);

  const createMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post('/v1/report-schedules', body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['report-schedules'] });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'report_schedule'] });
      closeDialog();
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, body }: { id: number; body: Record<string, unknown> }) =>
      api.patch(`/v1/report-schedules/${String(id)}`, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['report-schedules'] });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'report_schedule'] });
      closeDialog();
    },
  });

  const deleteMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (id: number) => api.delete(`/v1/report-schedules/${String(id)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['report-schedules'] });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'report_schedule'] });
    },
  });

  const toggleMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: ({ id, isEnabled }: { id: number; isEnabled: boolean }) =>
      api.patch(`/v1/report-schedules/${String(id)}`, { isEnabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['report-schedules'] });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'report_schedule'] });
    },
  });

  const { toast } = useToast();
  const [runningId, setRunningId] = useState<number | null>(null);

  const runNowMutation = useMutation({
    mutationFn: async (id: number) => {
      // Hold the spinner for at least 1s so the click registers visually,
      // even when the API responds in <100ms.
      const [response] = await Promise.all([
        api.post<{ id: string; status: string; emailed?: boolean; notEmailed?: string | null }>(
          `/v1/report-schedules/${String(id)}/run-now`,
          {},
        ),
        new Promise<void>((resolve) => setTimeout(resolve, 1000)),
      ]);
      return response;
    },
    onMutate: (id) => {
      setRunningId(id);
    },
    onSuccess: ({ emailed, notEmailed }) => {
      void queryClient.invalidateQueries({ queryKey: ['reports'] });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'report_schedule'] });
      const reason =
        notEmailed == null || notEmailed === 'no_recipients'
          ? t('reports.notEmailed.noRecipients')
          : notEmailed === 'no_mail_server'
            ? t('reports.notEmailed.noMailServer')
            : /^(no_creator|creator_missing|creator_inactive)$/.test(notEmailed)
              ? t('reports.notEmailed.creatorGone')
              : t('reports.notEmailed.creatorRights');
      toast({
        title: t('reports.runNowQueued'),
        description: emailed === true ? t('reports.runNowEmailed') : reason,
        variant: emailed === true || notEmailed === 'no_recipients' ? 'success' : 'warning',
      });
    },
    onError: (err: unknown) => {
      toast({
        title: t('reports.runNowFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
    onSettled: () => {
      setRunningId(null);
    },
  });

  function resetForm(): void {
    setHasSubmitted(false);
    createMutation.reset();
    updateMutation.reset();
  }

  function closeDialog(): void {
    setDialogOpen(false);
    setEditingSchedule(null);
    resetForm();
  }

  function openCreate(): void {
    resetForm();
    setEditingSchedule(null);
    setDialogOpen(true);
  }

  function openEdit(schedule: Schedule): void {
    setEditingSchedule(schedule);
    setDialogOpen(true);
  }

  const recipients = emailList(recipientEmails);

  function getScheduleValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (name.trim() === '') {
      errors.name = t('validation.required');
    }
    const wrong = recipients.find((email) => !isEmailAddress(email));
    if (recipients.length === 0) {
      errors.recipientEmails = t('validation.required');
    } else if (wrong != null) {
      errors.recipientEmails = `${t('validation.email')}: ${wrong}`;
    }
    if (reportPeriod === 'custom' && dateFrom !== '' && dateTo !== '' && dateFrom > dateTo) {
      errors.dateRange = t('reports.dateRangeReversed');
    }
    // An older schedule can hold 29 to 31: it keeps its day until someone picks another one.
    const dayKept =
      editingSchedule?.frequency === 'monthly' && dayOfMonth === String(editingSchedule.dayOfMonth);
    const dayError =
      frequency === 'monthly' && !dayKept
        ? wholeNumberError(t, dayOfMonth, 1, SCHEDULE_DAY_OF_MONTH_MAX)
        : undefined;
    if (dayError != null) errors.dayOfMonth = dayError;
    return errors;
  }

  const scheduleErrors = getScheduleValidationErrors();

  function scheduleBody(values: typeof form) {
    const type = values.reportType !== '' ? values.reportType : (offered[0]?.type ?? '');
    const typeFormats = reportTypeFormats(reportTypes, type);
    // An edit keeps the schedule's filters the form does not show; only Custom sends dates.
    const shown: readonly string[] = ['dateFrom', 'dateTo', ...STATION_FILTER_KEYS];
    const kept: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(editingSchedule?.filters ?? {}).filter(([key]) => !shown.includes(key)),
      ),
      ...values.stationFilters,
    };
    if (values.reportPeriod === 'custom') {
      if (values.dateFrom) kept['dateFrom'] = values.dateFrom;
      if (values.dateTo) kept['dateTo'] = values.dateTo;
    }
    return {
      name: values.name,
      reportType: type,
      // The stored format stays while the types are not loaded.
      format: typeFormats.includes(values.format)
        ? values.format
        : (typeFormats[0] ?? values.format),
      frequency: values.frequency,
      // Only the filters the selected type takes are sent; while the types are not loaded
      // the stored filters stay as they are.
      filters:
        reportTypes.length === 0
          ? kept
          : reportFiltersFor(
              kept,
              reportTypeFilters(reportTypes, type),
              values.financeFilters,
              DASHBOARD_REPORT_FILTERS,
            ),
      reportPeriod: values.reportPeriod,
      recipientEmails: emailList(values.recipientEmails),
      ...(values.frequency === 'weekly' ? { dayOfWeek: values.dayOfWeek } : {}),
      ...(values.frequency === 'monthly' ? { dayOfMonth: Number(values.dayOfMonth) } : {}),
    };
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(scheduleErrors).length > 0 || selectedType === '') return;
    if (editingSchedule != null) {
      const edited = changedFields(scheduleBody(form), scheduleBody(base));
      updateMutation.mutate({
        id: editingSchedule.id,
        // The filters belong to the report type, so a new type sends them too.
        body: {
          ...edited,
          ...(edited.reportType != null ? { filters: scheduleBody(form).filters } : {}),
        },
      });
    } else {
      createMutation.mutate(scheduleBody(form));
    }
  }

  // The viewer may not read which driver, so the form has no field for it.
  const hiddenDriver =
    editingSchedule?.filteredByDriver === true && editingSchedule.filters?.['driverId'] == null;
  const isPending = createMutation.isPending || updateMutation.isPending;
  const { errors, saveError } = useFormErrors(
    editingSchedule != null ? updateMutation : createMutation,
    scheduleErrors,
    { ...form, filters: [dateFrom, dateTo, stationFilters, financeFilters] },
  );

  return (
    <Card>
      <CardContent className="pt-6 space-y-4">
        {canWriteReports && (
          <div className="flex justify-end">
            <CreateButton
              access="reports:write"
              label={t('reports.createSchedule')}
              onClick={openCreate}
            />
          </div>
        )}

        {isLoading && <LoadingLogo size="inline" />}

        {isError && (
          <ErrorState
            onRetry={() => {
              void refetch();
            }}
          />
        )}

        {schedules != null && schedules.length === 0 && (
          <EmptyState>{t('reports.noSchedules')}</EmptyState>
        )}

        <div className="space-y-4">
          {schedulesOnPage.map((schedule) => (
            <Card key={schedule.id}>
              <CardHeader>
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 md:gap-4">
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-lg">{schedule.name}</CardTitle>
                    <Badge variant={schedule.isEnabled ? 'default' : 'secondary'}>
                      {schedule.isEnabled ? t('reports.enabled') : t('reports.disabled')}
                    </Badge>
                  </div>
                  {canWriteReports && (
                    <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={toggleMutation.isPending}
                        onClick={() => {
                          toggleMutation.mutate({
                            id: schedule.id,
                            isEnabled: !schedule.isEnabled,
                          });
                        }}
                      >
                        {schedule.isEnabled ? t('reports.disable') : t('reports.enable')}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          runNowMutation.mutate(schedule.id);
                        }}
                        disabled={runningId === schedule.id}
                        className="relative min-w-24"
                      >
                        <ButtonPendingLabel pending={runningId === schedule.id}>
                          {t('reports.runNow')}
                        </ButtonPendingLabel>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          openEdit(schedule);
                        }}
                      >
                        {t('reports.editSchedule')}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setDeleteId(schedule.id);
                        }}
                      >
                        {t('reports.deleteSchedule')}
                      </Button>
                    </div>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
                  <div>
                    <span className="text-muted-foreground">{t('reports.reportType')}</span>
                    <p>{t(`reports.types.${schedule.reportType}`, schedule.reportType)}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('reports.format')}</span>
                    <p className="uppercase">{schedule.format}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('reports.frequency')}</span>
                    <p>{t(`reports.frequencies.${schedule.frequency}`, schedule.frequency)}</p>
                    {schedule.frequency === 'weekly' && schedule.dayOfWeek != null && (
                      <p>{t(`reports.days.${DAY_KEYS[schedule.dayOfWeek] ?? 'sunday'}`)}</p>
                    )}
                    {schedule.frequency === 'monthly' && schedule.dayOfMonth != null && (
                      <p>{t('reports.onDayOfMonth', { day: schedule.dayOfMonth })}</p>
                    )}
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('reports.reportPeriod')}</span>
                    <p>{t(`reports.periods.${schedule.reportPeriod}`)}</p>
                    {schedule.filteredByDriver === true && <p>{t('reports.filteredByDriver')}</p>}
                  </div>
                  <div className="min-w-0 wrap-anywhere">
                    <span className="text-muted-foreground">{t('reports.recipientEmails')}</span>
                    <p>{schedule.recipientEmails.join(', ')}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('reports.nextRun')}</span>
                    <p>
                      {schedule.isEnabled && schedule.nextRunAt != null
                        ? formatDateTime(schedule.nextRunAt, timezone)
                        : t('reports.noNextRun')}
                    </p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('reports.lastRun')}</span>
                    <p>
                      {schedule.lastRunAt != null
                        ? formatDateTime(schedule.lastRunAt, timezone)
                        : t('reports.neverRun')}
                    </p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t('reports.created')}</span>
                    <p>{formatDateTime(schedule.createdAt, timezone)}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        {scheduleTotalPages > 1 && (
          <Pagination
            page={schedulePage}
            totalPages={scheduleTotalPages}
            onPageChange={setSchedulePage}
          />
        )}

        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogContent className="max-w-[95vw] md:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                {editingSchedule != null ? t('reports.editSchedule') : t('reports.createSchedule')}
              </DialogTitle>
            </DialogHeader>
            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              <FormField
                id="schedule-name"
                label={t('reports.name')}
                error={hasSubmitted && errors.name}
              >
                <Input
                  id="schedule-name"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                  }}
                />
              </FormField>

              {reportTypesError ? (
                <ErrorState onRetry={refetchReportTypes} />
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 items-start">
                  <FormField id="schedule-type" label={t('reports.reportType')}>
                    <Select
                      id="schedule-type"
                      value={selectedType}
                      onChange={(e) => {
                        setReportType(e.target.value);
                      }}
                    >
                      {offered.map(({ type }) => (
                        <option key={type} value={type}>
                          {t(`reports.types.${type}`, type)}
                        </option>
                      ))}
                    </Select>
                  </FormField>

                  <FormField id="schedule-format" label={t('reports.format')}>
                    <Select
                      id="schedule-format"
                      value={selectedFormat}
                      onChange={(e) => {
                        setFormat(e.target.value);
                      }}
                    >
                      {formats.map((f) => (
                        <option key={f} value={f}>
                          {t(`reports.formats.${f}`, f)}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2 items-start">
                <FormField id="schedule-frequency" label={t('reports.frequency')}>
                  <Select
                    id="schedule-frequency"
                    value={frequency}
                    onChange={(e) => {
                      // A period the user did not pick follows the frequency.
                      if (
                        editingSchedule == null &&
                        reportPeriod === periodOfFrequency(frequency)
                      ) {
                        setReportPeriod(periodOfFrequency(e.target.value));
                      }
                      setFrequency(e.target.value);
                    }}
                  >
                    {FREQUENCIES.map((f) => (
                      <option key={f} value={f}>
                        {t(`reports.frequencies.${f}`, f)}
                      </option>
                    ))}
                  </Select>
                </FormField>

                {frequency === 'weekly' && (
                  <FormField id="schedule-dow" label={t('reports.dayOfWeek')}>
                    <Select
                      id="schedule-dow"
                      value={dayOfWeek}
                      onChange={(e) => {
                        setDayOfWeek(Number(e.target.value));
                      }}
                    >
                      {DAY_KEYS.map((day, i) => (
                        <option key={day} value={i}>
                          {t(`reports.days.${day}`, day)}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                )}

                {frequency === 'monthly' && (
                  <FormField
                    id="schedule-dom"
                    label={t('reports.dayOfMonth')}
                    error={hasSubmitted && errors.dayOfMonth}
                  >
                    <Input
                      id="schedule-dom"
                      type="number"
                      min={1}
                      max={SCHEDULE_DAY_OF_MONTH_MAX}
                      value={dayOfMonth}
                      onChange={(e) => {
                        setDayOfMonth(e.target.value);
                      }}
                    />
                  </FormField>
                )}
              </div>

              <FinanceReportFilters
                idPrefix="schedule"
                typeFilters={typeFilters}
                values={financeFilters}
                onChange={setFinanceFilters}
              />

              <StationReportFilters
                idPrefix="schedule"
                typeFilters={
                  hiddenDriver ? typeFilters.filter((key) => key !== 'driverId') : typeFilters
                }
                values={stationFilters}
                onChange={setStationFilters}
              />
              {hiddenDriver && (
                <p className="text-sm text-muted-foreground">{t('reports.filteredByDriverHint')}</p>
              )}

              <ReportPeriodField
                id="schedule-period"
                value={reportPeriod}
                onChange={setReportPeriod}
              />

              {reportPeriod === 'custom' && (
                <FormField
                  id="field-reports-date-range"
                  label={t('reports.dateRange')}
                  as="group"
                  error={hasSubmitted && errors.dateRange}
                >
                  <DateRangeControl
                    fullWidth
                    from={dateFrom}
                    to={dateTo}
                    onFromChange={setDateFrom}
                    onToChange={setDateTo}
                  />
                </FormField>
              )}
              {reportPeriod === 'custom' && (
                <p className="text-sm text-muted-foreground">{t('reports.fixedDatesNote')}</p>
              )}

              <FormField
                id="schedule-emails"
                label={t('reports.recipientEmails')}
                error={hasSubmitted && errors.recipientEmails}
              >
                <Input
                  id="schedule-emails"
                  value={recipientEmails}
                  onChange={(e) => {
                    setRecipientEmails(e.target.value);
                  }}
                  placeholder="user@example.com, admin@example.com"
                />
              </FormField>

              {saveError != null && <SaveError error={saveError} />}

              <DialogFooter>
                <CancelButton onClick={closeDialog} />
                {editingSchedule != null ? (
                  <SaveButton access="reports:write" isPending={isPending} />
                ) : (
                  <CreateButton
                    access="reports:write"
                    label={t('common.create')}
                    type="submit"
                    disabled={isPending || selectedType === ''}
                  />
                )}
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        <ConfirmDialog
          open={deleteId != null}
          onOpenChange={(open) => {
            if (!open) setDeleteId(null);
          }}
          title={t('reports.deleteSchedule')}
          description={t('reports.confirmDeleteSchedule')}
          confirmLabel={t('common.delete')}
          confirmIcon={<Trash2 className="h-4 w-4" />}
          onConfirm={() => {
            if (deleteId != null) {
              deleteMutation.mutate(deleteId);
              setDeleteId(null);
            }
          }}
        />
      </CardContent>
    </Card>
  );
}
