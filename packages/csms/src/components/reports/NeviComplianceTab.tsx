// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Textarea } from '@/components/ui/textarea';
import { useState, useMemo } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { maxLengthError, optionalEmailError, wholeNumberError } from '@/lib/field-checks';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useListSort } from '@/hooks/use-list-sort';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api, getApiErrorCode } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { apiFileName, downloadApiFile } from '@/lib/csv-download';
import { dayRangeApiParams } from '@/lib/date-range';
import { getErrorMessage } from '@/lib/error-message';
import { toZonedInput, zonedInputToIso } from '@evtivity/lib/timezone';
import { formatDate, formatDateTime, useUserTimezone } from '@/lib/timezone';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { Button } from '@/components/ui/button';
import { CreateButton } from '@/components/create-button';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { GenerateButton } from '@/components/generate-button';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { DateRangeControl } from '@/components/DateRangeControl';
import { DateTimeRangeControl } from '@/components/ui/date-time-range-control';
import { endNotAfterStart } from '@/lib/date-time-range';
import { Select } from '@/components/ui/select';
import { StationIdCombobox } from '@/components/station-id-combobox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useSavedToast } from '@/components/saved-message';
import { LoadingLogo } from '@/components/loading-logo';
import { ProgressLine } from '@/components/ui/progress-line';
import { EmptyState, ErrorState, TableStateRow } from '@/components/ui/content-state';
import { SectionHeading } from '@/components/ui/section-heading';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { InfoNote } from '@/components/ui/info-note';
import { useCanPickStations } from '@/components/picker-lookups';
import { useHasPermission } from '@/lib/auth';
import { useRoleCeilingAllows } from '@/lib/permission-ceiling';
import { useListPage } from '@/hooks/use-list-page';
import { FIRST_REPORT_YEAR, quarterProblem } from '@/lib/report-quarter';
import { formatMajorAmount } from '@/lib/formatting';
import { useCompanyCurrency } from '@/hooks/use-company-currency';

/**
 * The NEVI station data and excluded downtime writes: `reports:write` within a
 * role ceiling that reaches station writes (the API's `authorizeStationWrite`).
 */
function useCanWriteNevi(): boolean {
  const canWriteReports = useHasPermission('reports:write');
  const ceilingAllows = useRoleCeilingAllows('stations:write');
  return canWriteReports && ceilingAllows;
}

// -- Types --

const DOWNTIME_REASONS = [
  'utility_outage',
  'vandalism',
  'natural_disaster',
  'scheduled_maintenance',
  'vehicle_caused',
] as const;

type DowntimeReason = (typeof DOWNTIME_REASONS)[number];

/** The highest EVSE ID a station can have, as in the EVSE form of the station. */
const EVSE_ID_MAX = 9999;

/** The sort keys of `GET /v1/nevi/excluded-downtime` (`neviDowntimeListSort` in the API). */
const DOWNTIME_SORT_KEYS = ['station', 'evseId', 'reason', 'startedAt', 'endedAt'] as const;

interface NeviReport {
  id: string;
  name: string;
  status: 'pending' | 'generating' | 'completed' | 'failed';
  error?: string;
  format: string;
}

interface NeviStation {
  id: string;
  stationId: string;
}

interface StationData {
  stationId: string;
  stationName: string;
  operatorName: string | null;
  operatorAddress: string | null;
  operatorPhone: string | null;
  operatorEmail: string | null;
  installationCost: string | null;
  gridConnectionCost: string | null;
  maintenanceCostAnnual: string | null;
  maintenanceCostYear: number | null;
  derType: string | null;
  derCapacityKw: number | null;
  derCapacityKwh: number | null;
  programParticipation: string[] | null;
}

interface Downtime {
  id: number;
  stationId: string;
  stationName: string;
  evseId: number;
  reason: DowntimeReason;
  startedAt: string;
  endedAt: string | null;
  notes: string | null;
}

interface DowntimeForm {
  stationId: string;
  evseId: string;
  reason: DowntimeReason;
  startedAt: string;
  endedAt: string;
  notes: string;
}

const EMPTY_DOWNTIME_FORM: DowntimeForm = {
  stationId: '',
  evseId: '',
  reason: 'utility_outage',
  startedAt: '',
  endedAt: '',
  notes: '',
};

// -- Helpers --

/** The quarter before the one a date is in. */
export function lastFullQuarter(now: Date): { quarter: number; year: number } {
  const current = Math.floor(now.getMonth() / 3) + 1;
  return current === 1
    ? { quarter: 4, year: now.getFullYear() - 1 }
    : { quarter: current - 1, year: now.getFullYear() };
}

// -- Sub-components --

function EvChartExportSection(): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();
  // A report is due for the last full quarter.
  const [last] = useState(() => lastFullQuarter(new Date()));
  const [quarter, setQuarter] = useState(String(last.quarter));
  const [year, setYear] = useState(String(last.year));
  const [neviReportId, setNeviReportId] = useState<string | null>(null);

  const { data: stationData } = useQuery({
    queryKey: ['nevi-station-data'],
    queryFn: () =>
      api.get<{ data: StationData[]; outagesRecordedFrom: string | null }>('/v1/nevi/station-data'),
  });

  const generateMutation = useMutation({
    mutationFn: () =>
      api.post<NeviReport>('/v1/reports/generate', {
        name: `NEVI EV-ChART Q${quarter} ${year}`,
        reportType: 'nevi',
        format: 'xlsx',
        filters: { quarter: Number(quarter), year: Number(year) },
      }),
    onSuccess: (report) => {
      setNeviReportId(report.id);
      void queryClient.invalidateQueries({ queryKey: ['audit', 'report_schedule'] });
    },
  });

  const { data: neviReport } = useQuery({
    queryKey: ['report', neviReportId],
    queryFn: () => api.get<NeviReport>(`/v1/reports/${neviReportId ?? ''}`),
    enabled: neviReportId != null,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (status === 'pending' || status === 'generating') return 3000;
      return false;
    },
  });

  const problem = quarterProblem(quarter, year, new Date());

  function handleGenerate(): void {
    setNeviReportId(null);
    if (problem != null) return;
    generateMutation.mutate();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('nevi.generateChart')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Phones: quarter and year side by side, Generate full width below. */}
        <div className="grid grid-cols-2 items-start gap-4 sm:flex sm:flex-wrap">
          <FormField id="nevi-quarter-select" label={t('nevi.quarter')} className="min-w-0">
            <Select
              id="nevi-quarter-select"
              value={quarter}
              onChange={(e) => {
                setQuarter(e.target.value);
              }}
              className="sm:w-28"
            >
              <option value="1">Q1</option>
              <option value="2">Q2</option>
              <option value="3">Q3</option>
              <option value="4">Q4</option>
            </Select>
          </FormField>
          <FormField
            id="nevi-year"
            label={t('nevi.year')}
            className="min-w-0"
            error={
              problem != null
                ? t(problem, { min: FIRST_REPORT_YEAR, max: new Date().getFullYear() })
                : undefined
            }
          >
            <Input
              id="nevi-year"
              type="number"
              inputMode="numeric"
              value={year}
              onChange={(e) => {
                setYear(e.target.value);
              }}
              className="sm:w-28"
            />
          </FormField>
          <GenerateButton
            access="reports:write"
            label={t('nevi.generateChart')}
            pending={generateMutation.isPending}
            onClick={handleGenerate}
            disabled={generateMutation.isPending || problem != null}
            className="col-span-2 w-full sm:mt-8 sm:w-auto"
          />
        </div>

        {stationData?.data.length === 0 && (
          <InfoNote tone="warning">{t('nevi.emptySheets')}</InfoNote>
        )}

        {stationData?.outagesRecordedFrom != null && (
          <InfoNote>
            {t('nevi.outagesKnownFrom', {
              date: formatDate(stationData.outagesRecordedFrom, timezone),
            })}
          </InfoNote>
        )}

        {generateMutation.isError && <SaveError error={generateMutation.error} />}

        {neviReport != null && (
          <div className="pt-2">
            {(neviReport.status === 'pending' || neviReport.status === 'generating') && (
              <ProgressLine>{t('nevi.generating')}</ProgressLine>
            )}
            {neviReport.status === 'completed' && (
              <Button
                variant="outline"
                className="w-full sm:w-auto"
                onClick={() => {
                  downloadApiFile(`/v1/reports/${neviReport.id}/download`, (headers) =>
                    apiFileName(headers, `${neviReport.name}.xlsx`),
                  )
                    .catch((err: unknown) => {
                      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
                    })
                    .finally(() => {
                      void queryClient.invalidateQueries({
                        queryKey: ['audit', 'report_schedule'],
                      });
                    });
                }}
              >
                {t('common.download')}
              </Button>
            )}
            {neviReport.status === 'failed' && (
              <FieldError>{neviReport.error ?? t('errors.unknown')}</FieldError>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function stationDataForm(existing: StationData | undefined) {
  return {
    operatorName: existing?.operatorName ?? '',
    operatorAddress: existing?.operatorAddress ?? '',
    operatorPhone: existing?.operatorPhone ?? '',
    operatorEmail: existing?.operatorEmail ?? '',
    installationCost: existing?.installationCost ?? '',
    gridConnectionCost: existing?.gridConnectionCost ?? '',
    maintenanceCostAnnual: existing?.maintenanceCostAnnual ?? '',
    maintenanceCostYear:
      existing?.maintenanceCostYear != null ? String(existing.maintenanceCostYear) : '',
    derType: existing?.derType ?? '',
    derCapacityKw: existing?.derCapacityKw != null ? String(existing.derCapacityKw) : '',
    derCapacityKwh: existing?.derCapacityKwh != null ? String(existing.derCapacityKwh) : '',
    programParticipation: existing?.programParticipation?.join(', ') ?? '',
  };
}

function stationDataBody(form: ReturnType<typeof stationDataForm>) {
  const num = (value: string): number | null => (value !== '' ? Number(value) : null);
  return {
    operatorName: form.operatorName || null,
    operatorAddress: form.operatorAddress || null,
    operatorPhone: form.operatorPhone || null,
    operatorEmail: form.operatorEmail.trim() || null,
    installationCost: num(form.installationCost),
    gridConnectionCost: num(form.gridConnectionCost),
    maintenanceCostAnnual: num(form.maintenanceCostAnnual),
    maintenanceCostYear: num(form.maintenanceCostYear),
    derType: form.derType || null,
    derCapacityKw: num(form.derCapacityKw),
    derCapacityKwh: num(form.derCapacityKwh),
    programParticipation:
      form.programParticipation.trim() !== ''
        ? form.programParticipation
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : null,
  };
}

function StationDataSection(): React.JSX.Element {
  const { t } = useTranslation();
  const { currency } = useCompanyCurrency();
  const canWriteNevi = useCanWriteNevi();
  const savedToast = useSavedToast();
  const queryClient = useQueryClient();
  const [editStation, setEditStation] = useState<NeviStation | null>(null);
  const {
    page: stationPage,
    setPage: setStationPage,
    pageSize: stationPageSize,
    pageCount: stationPageCount,
  } = useListPage();

  const [hasSubmitted, setHasSubmitted] = useState(false);

  // The stations page on the server at the list page size, so every station is listed.
  const canReadStations = useHasPermission('stations:read');
  const stationsQuery = useQuery({
    queryKey: ['stations', 'nevi-station-data', stationPage, stationPageSize],
    queryFn: () =>
      api.get<{ data: NeviStation[]; total: number }>(
        `/v1/stations?page=${String(stationPage)}&limit=${String(stationPageSize)}`,
      ),
    placeholderData: (previous) => previous,
    enabled: canReadStations,
  });

  const dataQuery = useQuery({
    queryKey: ['nevi-station-data'],
    queryFn: () => api.get<{ data: StationData[] }>('/v1/nevi/station-data'),
  });

  // Both must be there: a row without its data would look like a station without any.
  const queries = canReadStations ? [stationsQuery, dataQuery] : [dataQuery];
  const isError = queries.some((query) => query.isLoadingError);
  const isLoading = !isError && queries.some((query) => query.data == null);
  const stationDataList = dataQuery.data?.data ?? [];
  // Without the station list: the stations that have data, all on one page.
  const stations = canReadStations
    ? (stationsQuery.data?.data ?? [])
    : stationDataList.map((row) => ({ id: row.stationId, stationId: row.stationName }));
  const stationTotal = canReadStations ? (stationsQuery.data?.total ?? 0) : 0;
  const stationDataMap = useMemo(() => {
    const map = new Map<string, StationData>();
    for (const sd of stationDataList) {
      map.set(sd.stationId, sd);
    }
    return map;
  }, [stationDataList]);

  const [form, setForm, , base] = useLoadedValues(
    stationDataForm(editStation == null ? undefined : stationDataMap.get(editStation.id)),
    undefined,
    {
      recordId: editStation?.id ?? 'closed',
    },
  );
  const {
    operatorName,
    operatorAddress,
    operatorPhone,
    operatorEmail,
    installationCost,
    gridConnectionCost,
    maintenanceCostAnnual,
    maintenanceCostYear,
    derType,
    derCapacityKw,
    derCapacityKwh,
    programParticipation,
  } = form;
  const setField = fieldSetter(setForm);
  const setOperatorName = setField('operatorName');
  const setOperatorAddress = setField('operatorAddress');
  const setOperatorPhone = setField('operatorPhone');
  const setOperatorEmail = setField('operatorEmail');
  const setInstallationCost = setField('installationCost');
  const setGridConnectionCost = setField('gridConnectionCost');
  const setMaintenanceCostAnnual = setField('maintenanceCostAnnual');
  const setMaintenanceCostYear = setField('maintenanceCostYear');
  const setDerType = setField('derType');
  const setDerCapacityKw = setField('derCapacityKw');
  const setDerCapacityKwh = setField('derCapacityKwh');
  const setProgramParticipation = setField('programParticipation');

  const saveMutation = useMutation({
    mutationFn: (stationId: string) =>
      api.put(
        `/v1/nevi/station-data/${stationId}`,
        changedFields(stationDataBody(form), stationDataBody(base)),
      ),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['nevi-station-data'] });
      setEditStation(null);
    },
  });

  function openEdit(station: NeviStation): void {
    saveMutation.reset();
    setEditStation(station);
    setHasSubmitted(false);
  }

  // The lengths `PUT /v1/nevi/station-data/:stationId` takes.
  const errors = {
    operatorName: maxLengthError(t, operatorName, 255),
    operatorAddress: maxLengthError(t, operatorAddress, 500),
    operatorPhone: maxLengthError(t, operatorPhone, 50),
    operatorEmail:
      optionalEmailError(t, operatorEmail) ?? maxLengthError(t, operatorEmail.trim(), 255),
    maintenanceCostYear:
      maintenanceCostYear === '' ? undefined : wholeNumberError(t, maintenanceCostYear, 2000, 2100),
    derType: maxLengthError(t, derType, 100),
  };

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (editStation == null || Object.values(errors).some((error) => error != null)) return;
    saveMutation.mutate(editStation.id);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('nevi.stationDataTab')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('nevi.station')}</TableHead>
                <TableHead>{t('nevi.operatorName')}</TableHead>
                <TableHead>{t('nevi.installationCost')}</TableHead>
                <TableHead>{t('nevi.maintenanceCostAnnual')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={5}>
                  <LoadingLogo size="inline" />
                </TableStateRow>
              )}
              {isError && (
                <TableStateRow colSpan={5}>
                  <ErrorState
                    onRetry={() => {
                      for (const query of queries) if (query.isError) void query.refetch();
                    }}
                  />
                </TableStateRow>
              )}
              {!isLoading && !isError && stations.length === 0 && (
                <TableStateRow colSpan={5}>
                  <EmptyState>{t('nevi.noStationData')}</EmptyState>
                </TableStateRow>
              )}
              {(isLoading || isError ? [] : stations).map((station) => {
                const sd = stationDataMap.get(station.id);
                return (
                  <TableRow key={station.id}>
                    <TableCell>{station.stationId}</TableCell>
                    <TableCell>{sd?.operatorName ?? '-'}</TableCell>
                    <TableCell>
                      {formatMajorAmount(sd?.installationCost ?? null, currency ?? null)}
                    </TableCell>
                    <TableCell>
                      {formatMajorAmount(sd?.maintenanceCostAnnual ?? null, currency ?? null)}
                    </TableCell>
                    <TableCell>
                      {canWriteNevi && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            openEdit(station);
                          }}
                        >
                          {t('nevi.editStationData')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>

        {stationPageCount(stationTotal) > 1 && (
          <Pagination
            page={stationPage}
            totalPages={stationPageCount(stationTotal)}
            onPageChange={setStationPage}
          />
        )}

        <Dialog
          open={editStation != null}
          onOpenChange={(open) => {
            if (!open) setEditStation(null);
          }}
        >
          <DialogContent className="max-w-[95vw] md:max-w-lg max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>
                {t('nevi.editStationData')} - {editStation?.stationId}
              </DialogTitle>
            </DialogHeader>
            <form onSubmit={handleSave} noValidate className="space-y-6">
              <div className="space-y-3">
                <SectionHeading title={t('nevi.operatorName')} />
                <div className="grid gap-3 sm:grid-cols-2 items-start">
                  <FormField
                    id="nevi-operator-name"
                    label={t('nevi.operatorName')}
                    error={hasSubmitted && errors.operatorName}
                    compact
                  >
                    <Input
                      id="nevi-operator-name"
                      value={operatorName}
                      onChange={(e) => {
                        setOperatorName(e.target.value);
                      }}
                    />
                  </FormField>
                  <FormField
                    id="nevi-operator-address"
                    label={t('nevi.operatorAddress')}
                    error={hasSubmitted && errors.operatorAddress}
                    compact
                  >
                    <Input
                      id="nevi-operator-address"
                      value={operatorAddress}
                      onChange={(e) => {
                        setOperatorAddress(e.target.value);
                      }}
                    />
                  </FormField>
                  <FormField
                    id="nevi-operator-phone"
                    label={t('nevi.operatorPhone')}
                    error={hasSubmitted && errors.operatorPhone}
                    compact
                  >
                    <Input
                      id="nevi-operator-phone"
                      value={operatorPhone}
                      onChange={(e) => {
                        setOperatorPhone(e.target.value);
                      }}
                    />
                  </FormField>
                  <FormField
                    id="nevi-operator-email"
                    label={t('nevi.operatorEmail')}
                    error={hasSubmitted && errors.operatorEmail}
                    compact
                  >
                    <Input
                      id="nevi-operator-email"
                      type="email"
                      value={operatorEmail}
                      onChange={(e) => {
                        setOperatorEmail(e.target.value);
                      }}
                    />
                  </FormField>
                </div>
              </div>

              <div className="space-y-3">
                <SectionHeading title={t('nevi.installationCost')} />
                <div className="grid gap-3 sm:grid-cols-2 items-start">
                  <FormField id="nevi-installation-cost" label={t('nevi.installationCost')} compact>
                    <DecimalInput
                      id="nevi-installation-cost"
                      decimalScale={2}
                      value={installationCost}
                      onChange={setInstallationCost}
                    />
                  </FormField>
                  <FormField
                    id="nevi-grid-connection-cost"
                    label={t('nevi.gridConnectionCost')}
                    compact
                  >
                    <DecimalInput
                      id="nevi-grid-connection-cost"
                      decimalScale={2}
                      value={gridConnectionCost}
                      onChange={setGridConnectionCost}
                    />
                  </FormField>
                  <FormField
                    id="nevi-maintenance-cost-annual"
                    label={t('nevi.maintenanceCostAnnual')}
                    compact
                  >
                    <DecimalInput
                      id="nevi-maintenance-cost-annual"
                      decimalScale={2}
                      value={maintenanceCostAnnual}
                      onChange={setMaintenanceCostAnnual}
                    />
                  </FormField>
                  <FormField
                    id="nevi-maintenance-cost-year"
                    label={t('nevi.maintenanceCostYear')}
                    error={hasSubmitted && errors.maintenanceCostYear}
                    compact
                  >
                    <Input
                      id="nevi-maintenance-cost-year"
                      type="number"
                      value={maintenanceCostYear}
                      onChange={(e) => {
                        setMaintenanceCostYear(e.target.value);
                      }}
                    />
                  </FormField>
                </div>
              </div>

              <div className="space-y-3">
                <SectionHeading title={t('nevi.derType')} />
                <div className="grid gap-3 sm:grid-cols-3 items-start">
                  <FormField
                    id="nevi-der-type"
                    label={t('nevi.derType')}
                    error={hasSubmitted && errors.derType}
                    compact
                  >
                    <Input
                      id="nevi-der-type"
                      value={derType}
                      onChange={(e) => {
                        setDerType(e.target.value);
                      }}
                    />
                  </FormField>
                  <FormField id="nevi-der-capacity-kw" label={t('nevi.derCapacityKw')} compact>
                    <DecimalInput
                      id="nevi-der-capacity-kw"
                      value={derCapacityKw}
                      onChange={setDerCapacityKw}
                    />
                  </FormField>
                  <FormField id="nevi-der-capacity-kwh" label={t('nevi.derCapacityKwh')} compact>
                    <DecimalInput
                      id="nevi-der-capacity-kwh"
                      value={derCapacityKwh}
                      onChange={setDerCapacityKwh}
                    />
                  </FormField>
                </div>
              </div>

              <div className="space-y-3">
                <SectionHeading title={t('nevi.programParticipation')} />
                <FormField
                  id="nevi-program-participation"
                  label={t('nevi.programParticipation')}
                  compact
                >
                  <Input
                    id="nevi-program-participation"
                    value={programParticipation}
                    onChange={(e) => {
                      setProgramParticipation(e.target.value);
                    }}
                    placeholder="Program A, Program B"
                  />
                </FormField>
              </div>

              {saveMutation.isError && <SaveError error={saveMutation.error} />}

              <DialogFooter>
                <CancelButton
                  onClick={() => {
                    setEditStation(null);
                  }}
                />
                <SaveButton access={canWriteNevi} isPending={saveMutation.isPending} />
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}

function downtimeForm(record: Downtime, timezone: string): DowntimeForm {
  return {
    stationId: record.stationId,
    evseId: String(record.evseId),
    reason: record.reason,
    startedAt: toZonedInput(record.startedAt, timezone),
    endedAt: toZonedInput(record.endedAt, timezone),
    notes: record.notes ?? '',
  };
}

function ExcludedDowntimeSection(): React.JSX.Element {
  const { t } = useTranslation();
  const canPickStations = useCanPickStations();
  const canWriteNevi = useCanWriteNevi();
  const savedToast = useSavedToast();
  const timezone = useUserTimezone();
  const queryClient = useQueryClient();

  const [stationFilter, setStationFilter] = useState('');
  const [fromFilter, setFromFilter] = useState('');
  const [toFilter, setToFilter] = useState('');

  const [dialogOpen, setDialogOpen] = useState(false);
  const [edited, setEdited] = useState<Downtime | null>(null);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const extraParams: Record<string, string> = {};
  if (stationFilter) extraParams['stationId'] = stationFilter;
  Object.assign(extraParams, dayRangeApiParams(fromFilter, toFilter, timezone));
  const downtimeSort = useListSort(DOWNTIME_SORT_KEYS, {
    reason: Object.fromEntries(
      DOWNTIME_REASONS.map((reason) => [reason, t(`nevi.reasons.${reason}`, reason)]),
    ),
  });
  Object.assign(extraParams, downtimeSort.params);

  const {
    data: downtimeRecords,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
  } = usePaginatedQuery<Downtime>('excluded-downtime', '/v1/nevi/excluded-downtime', extraParams);

  // The record as the list holds it now, else as it was opened.
  const live =
    edited == null ? null : ((downtimeRecords ?? []).find((r) => r.id === edited.id) ?? edited);
  const [form, setForm, , base] = useLoadedValues<DowntimeForm>(
    live == null ? EMPTY_DOWNTIME_FORM : downtimeForm(live, timezone),
    undefined,
    { recordId: dialogOpen ? String(edited?.id ?? 'new') : 'closed' },
  );

  const createMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post('/v1/nevi/excluded-downtime', body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['excluded-downtime'] });
      setDialogOpen(false);
    },
  });

  const updateMutation = useMutation({
    mutationFn: (data: { id: number; body: Record<string, unknown> }) =>
      api.patch(`/v1/nevi/excluded-downtime/${String(data.id)}`, data.body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['excluded-downtime'] });
      setDialogOpen(false);
      setEdited(null);
    },
  });

  const deleteMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (id: number) => api.delete(`/v1/nevi/excluded-downtime/${String(id)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['excluded-downtime'] });
    },
  });

  function openCreate(): void {
    setEdited(null);
    setHasSubmitted(false);
    createMutation.reset();
    updateMutation.reset();
    setDialogOpen(true);
  }

  function openEdit(record: Downtime): void {
    setEdited(record);
    setHasSubmitted(false);
    createMutation.reset();
    updateMutation.reset();
    setDialogOpen(true);
  }

  function getDowntimeValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (form.stationId === '') {
      errors.stationId = t('validation.selectRequired');
    }
    const evseId = wholeNumberError(t, form.evseId, 1, EVSE_ID_MAX);
    if (evseId != null) errors.evseId = evseId;
    // The length `POST /v1/nevi/excluded-downtime` takes.
    const notes = maxLengthError(t, form.notes, 1000);
    if (notes != null) errors.notes = notes;
    if (form.startedAt.trim() === '') {
      errors.startedAt = t('validation.required');
    }
    if (endNotAfterStart(form.startedAt, form.endedAt, timezone)) {
      errors.endedAt = t('validation.endAfterStart');
    }
    return errors;
  }

  const downtimeErrors = getDowntimeValidationErrors();

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(downtimeErrors).length > 0) return;
    const toBody = (values: DowntimeForm) => ({
      stationId: values.stationId,
      evseId: Number(values.evseId),
      reason: values.reason,
      startedAt: zonedInputToIso(values.startedAt, timezone, live?.startedAt),
      endedAt:
        values.endedAt !== '' ? zonedInputToIso(values.endedAt, timezone, live?.endedAt) : null,
      notes: values.notes || null,
    });
    if (edited != null) {
      updateMutation.mutate({ id: edited.id, body: changedFields(toBody(form), toBody(base)) });
    } else {
      createMutation.mutate(toBody(form));
    }
  }

  const activeMutation = edited != null ? updateMutation : createMutation;

  // Only the server knows the EVSEs of the station: its answer stands at the field.
  const unknownEvse =
    activeMutation.isError && getApiErrorCode(activeMutation.error) === 'EVSE_NOT_FOUND'
      ? getErrorMessage(activeMutation.error, t)
      : undefined;

  function updateForm(field: keyof DowntimeForm, value: string): void {
    if (activeMutation.isError) activeMutation.reset();
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  return (
    <Card>
      <CardHeader
        variant="actions"
        title={t('nevi.excludedDowntime')}
        actions={
          canPickStations && canWriteNevi ? (
            <CreateButton
              access={canWriteNevi}
              label={t('nevi.createDowntime')}
              onClick={openCreate}
            />
          ) : undefined
        }
      />
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-4">
          {canPickStations && (
            <FormField id="nevi-station-filter" label={t('nevi.station')} compact>
              <StationIdCombobox
                id="nevi-station-filter"
                value={stationFilter}
                placeholder={t('common.all')}
                onChange={(id) => {
                  setStationFilter(id);
                  setPage(1);
                }}
              />
            </FormField>
          )}
          <DateRangeControl
            layout="fields"
            filter
            id="nevi-downtime-filter"
            labels={{ from: t('nevi.startedAt'), to: t('nevi.endedAt') }}
            from={fromFilter}
            to={toFilter}
            inputClassName="w-40"
            onFromChange={(value) => {
              setFromFilter(value);
              setPage(1);
            }}
            onToChange={(value) => {
              setToFilter(value);
              setPage(1);
            }}
          />
        </div>

        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="station" sort={downtimeSort}>
                  {t('nevi.station')}
                </SortableTableHead>
                <SortableTableHead sortKey="evseId" sort={downtimeSort}>
                  {t('nevi.evseId')}
                </SortableTableHead>
                <SortableTableHead sortKey="reason" sort={downtimeSort}>
                  {t('nevi.reason')}
                </SortableTableHead>
                <SortableTableHead sortKey="startedAt" sort={downtimeSort}>
                  {t('nevi.startedAt')}
                </SortableTableHead>
                <SortableTableHead sortKey="endedAt" sort={downtimeSort}>
                  {t('nevi.endedAt')}
                </SortableTableHead>
                <TableHead>{t('nevi.notes')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={7}>
                  <LoadingLogo size="inline" />
                </TableStateRow>
              )}
              {downtimeRecords?.map((record) => (
                <TableRow key={record.id}>
                  <TableCell>{record.stationName}</TableCell>
                  <TableCell>{record.evseId}</TableCell>
                  <TableCell>{t(`nevi.reasons.${record.reason}`, record.reason)}</TableCell>
                  <TableCell>{formatDateTime(record.startedAt, timezone)}</TableCell>
                  <TableCell>
                    {record.endedAt != null ? formatDateTime(record.endedAt, timezone) : '-'}
                  </TableCell>
                  <TableCell className="max-w-[200px] truncate">{record.notes ?? '-'}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
                      <EditButton
                        access={canWriteNevi}
                        label={t('nevi.editDowntime')}
                        onClick={() => {
                          openEdit(record);
                        }}
                      />
                      <RemoveButton
                        access={canWriteNevi}
                        label={t('nevi.deleteDowntime')}
                        onClick={() => {
                          setDeleteId(record.id);
                        }}
                      />
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {isError && (
                <TableStateRow colSpan={7}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              )}
              {downtimeRecords?.length === 0 && (
                <TableStateRow colSpan={7}>
                  <EmptyState>{t('nevi.noDowntime')}</EmptyState>
                </TableStateRow>
              )}
            </TableBody>
          </Table>
        </div>

        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />

        <Dialog
          open={dialogOpen}
          onOpenChange={(open) => {
            if (!open) {
              setDialogOpen(false);
              setEdited(null);
              setHasSubmitted(false);
            }
          }}
        >
          <DialogContent className="max-w-[95vw] md:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                {edited != null ? t('nevi.editDowntime') : t('nevi.addDowntime')}
              </DialogTitle>
            </DialogHeader>
            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              <FormField
                id="nevi-downtime-station"
                label={t('nevi.station')}
                error={hasSubmitted && downtimeErrors.stationId}
                compact
              >
                <StationIdCombobox
                  id="nevi-downtime-station"
                  value={form.stationId}
                  placeholder={t('common.select')}
                  invalid={hasSubmitted && downtimeErrors.stationId != null}
                  onChange={(id) => {
                    updateForm('stationId', id);
                  }}
                />
              </FormField>
              <FormField
                id="nevi-downtime-evse-id"
                label={t('nevi.evseId')}
                error={hasSubmitted && (downtimeErrors.evseId ?? unknownEvse)}
                compact
              >
                <Input
                  id="nevi-downtime-evse-id"
                  type="number"
                  value={form.evseId}
                  onChange={(e) => {
                    updateForm('evseId', e.target.value);
                  }}
                />
              </FormField>
              <FormField id="nevi-downtime-reason" label={t('nevi.reason')} compact>
                <Select
                  id="nevi-downtime-reason"
                  value={form.reason}
                  onChange={(e) => {
                    updateForm('reason', e.target.value);
                  }}
                >
                  {DOWNTIME_REASONS.map((reason) => (
                    <option key={reason} value={reason}>
                      {t(`nevi.reasons.${reason}`, reason)}
                    </option>
                  ))}
                </Select>
              </FormField>
              <DateTimeRangeControl
                id="nevi-downtime"
                layout="fields"
                from={form.startedAt}
                to={form.endedAt}
                onFromChange={(value) => {
                  updateForm('startedAt', value);
                }}
                onToChange={(value) => {
                  updateForm('endedAt', value);
                }}
                labels={{ from: t('nevi.startedAt'), to: t('nevi.endedAt') }}
                errors={{
                  from: hasSubmitted ? downtimeErrors.startedAt : undefined,
                }}
              />
              <FormField
                id="nevi-notes"
                label={t('nevi.notes')}
                error={hasSubmitted && downtimeErrors.notes}
                compact
              >
                <Textarea
                  id="nevi-notes"
                  value={form.notes}
                  onChange={(e) => {
                    updateForm('notes', e.target.value);
                  }}
                />
              </FormField>

              {activeMutation.isError && unknownEvse == null && (
                <SaveError error={activeMutation.error} />
              )}

              <DialogFooter>
                <CancelButton
                  onClick={() => {
                    setDialogOpen(false);
                    setEdited(null);
                  }}
                />
                <SaveButton access={canWriteNevi} isPending={activeMutation.isPending} />
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        <ConfirmDialog
          open={deleteId != null}
          onOpenChange={(open) => {
            if (!open) setDeleteId(null);
          }}
          title={t('nevi.deleteDowntime')}
          description={t('nevi.confirmDeleteDowntime')}
          confirmLabel={t('common.delete')}
          confirmIcon={<Trash2 className="h-4 w-4" />}
          onConfirm={() => {
            if (deleteId != null) {
              deleteMutation.mutate(deleteId);
            }
          }}
        />
      </CardContent>
    </Card>
  );
}

// -- Main Component --

export function NeviComplianceTab(): React.JSX.Element {
  const { t } = useTranslation();
  const [neviSubTab, setNeviSubTab] = useState('ev-chart');

  return (
    <Tabs value={neviSubTab} onValueChange={setNeviSubTab}>
      <TabsList>
        <TabsTrigger value="ev-chart">{t('nevi.exportTab')}</TabsTrigger>
        <TabsTrigger value="station-data">{t('nevi.stationDataTab')}</TabsTrigger>
        <TabsTrigger value="downtime">{t('nevi.downtimeTab')}</TabsTrigger>
      </TabsList>

      <TabsContent value="ev-chart">
        <EvChartExportSection />
      </TabsContent>
      <TabsContent value="station-data">
        <StationDataSection />
      </TabsContent>
      <TabsContent value="downtime">
        <ExcludedDowntimeSection />
      </TabsContent>
    </Tabs>
  );
}
