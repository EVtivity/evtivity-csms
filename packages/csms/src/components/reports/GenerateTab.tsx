// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { SiteCombobox } from '@/components/site-combobox';
import { StationIdCombobox } from '@/components/station-id-combobox';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { GenerateButton } from '@/components/generate-button';
import { Input } from '@/components/ui/input';
import { DateRangeControl } from '@/components/DateRangeControl';
import { ReportPeriodField } from '@/components/reports/ReportPeriodField';
import type { ReportPeriod } from '@evtivity/lib/report-period';
import { Select } from '@/components/ui/select';
import { reportTypeFilters, reportTypeFormats, useReportTypes } from '@/hooks/use-report-types';
import {
  DASHBOARD_REPORT_FILTERS,
  FinanceReportFilters,
  reportFiltersFor,
  type FinanceFilterValues,
} from '@/components/reports/FinanceReportFilters';
import { ErrorState } from '@/components/ui/content-state';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useCanPickSites, useCanPickStations } from '@/components/picker-lookups';

export function GenerateTab({ onGenerated }: { onGenerated: () => void }): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [reportType, setReportType] = useState('');
  const [format, setFormat] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [reportPeriod, setReportPeriod] = useState<ReportPeriod>('custom');
  const [siteId, setSiteId] = useState('');
  const [stationId, setStationId] = useState('');
  const [financeFilters, setFinanceFilters] = useState<FinanceFilterValues>({});
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const { offered, isError: reportTypesError, refetch: refetchReportTypes } = useReportTypes();
  // Until the operator picks one, the first offered type and its first format are selected.
  const selectedType = reportType !== '' ? reportType : (offered[0]?.type ?? '');
  const formats = reportTypeFormats(offered, selectedType);
  const selectedFormat = formats.includes(format) ? format : (formats[0] ?? '');
  const typeFilters = reportTypeFilters(offered, selectedType);
  const canPickSites = useCanPickSites();
  const canPickStations = useCanPickStations();
  const takesSite = typeFilters.includes('siteId');
  const takesStation = typeFilters.includes('stationId');

  const generateMutation = useMutation({
    mutationFn: (body: {
      name: string;
      reportType: string;
      format: string;
      filters: Record<string, string>;
      reportPeriod: ReportPeriod;
    }) => api.post<{ id: string; status: string }>('/v1/reports/generate', body),
    onSuccess: () => {
      setName('');
      setDateFrom('');
      setDateTo('');
      setSiteId('');
      setStationId('');
      setFinanceFilters({});
      setHasSubmitted(false);
      // A generated report is listed in the page's History (report_schedule audit).
      void queryClient.invalidateQueries({ queryKey: ['audit', 'report_schedule'] });
      onGenerated();
    },
  });

  function getGenerateValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (name.trim() === '') {
      errors.name = t('validation.required');
    }
    return errors;
  }

  const generateErrors = getGenerateValidationErrors();

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(generateErrors).length > 0 || selectedType === '') return;
    const base: Record<string, string> = {};
    if (reportPeriod === 'custom') {
      if (dateFrom) base['dateFrom'] = dateFrom;
      if (dateTo) base['dateTo'] = dateTo;
    }
    if (siteId) base['siteId'] = siteId;
    if (stationId) base['stationId'] = stationId;
    // Only the filters the selected type takes are sent.
    const filters = reportFiltersFor(base, typeFilters, financeFilters, DASHBOARD_REPORT_FILTERS);
    generateMutation.mutate({
      name,
      reportType: selectedType,
      format: selectedFormat,
      filters,
      reportPeriod,
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('reports.generate')}</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} noValidate className="space-y-4 max-w-2xl">
          <FormField
            id="report-name"
            label={t('reports.name')}
            error={hasSubmitted && generateErrors.name}
          >
            <Input
              id="report-name"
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
              <FormField id="report-type" label={t('reports.reportType')}>
                <Select
                  id="report-type"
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

              <FormField id="report-format" label={t('reports.format')}>
                <Select
                  id="report-format"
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

          <ReportPeriodField id="generate-period" value={reportPeriod} onChange={setReportPeriod} />

          {reportPeriod === 'custom' && (
            <FormField id="field-reports-date-range" label={t('reports.dateRange')} as="group">
              <DateRangeControl
                fullWidth
                linked={false}
                from={dateFrom}
                to={dateTo}
                onFromChange={setDateFrom}
                onToChange={setDateTo}
              />
            </FormField>
          )}

          <FinanceReportFilters
            idPrefix="generate"
            typeFilters={typeFilters}
            values={financeFilters}
            onChange={setFinanceFilters}
          />

          {selectedType === 'invoicePdfs' && (
            <p className="text-xs text-muted-foreground">
              {t('reports.finance.invoicePdfsHelper')}
            </p>
          )}

          {(takesSite || takesStation) && (canPickSites || canPickStations) && (
            <div className="grid gap-4 sm:grid-cols-2 items-start">
              {canPickSites && (
                <FormField id="report-site" label={t('reports.site')}>
                  <SiteCombobox
                    id="report-site"
                    value={siteId}
                    placeholder={t('common.all')}
                    onChange={(id) => {
                      setSiteId(id);
                      setStationId('');
                    }}
                  />
                </FormField>
              )}

              {canPickStations && (
                <FormField id="report-station" label={t('reports.station')}>
                  <StationIdCombobox
                    id="report-station"
                    value={stationId}
                    siteId={siteId}
                    placeholder={t('common.all')}
                    onChange={(id) => {
                      setStationId(id);
                    }}
                  />
                </FormField>
              )}
            </div>
          )}

          {generateMutation.isError && <SaveError error={generateMutation.error} />}

          <GenerateButton
            access="reports:write"
            type="submit"
            label={t('reports.generate')}
            pending={generateMutation.isPending}
            disabled={generateMutation.isPending || selectedType === ''}
          />
        </form>
      </CardContent>
    </Card>
  );
}
