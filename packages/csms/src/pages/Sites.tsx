// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useRef } from 'react';
import { ListPageHeader } from '@/components/ui/list-page-header';
import {
  isSiteImportNumber,
  SITE_IMPORT_COLUMNS,
  type SiteImportColumn,
  type SiteImportProblem,
} from '@evtivity/lib/site-import';
import { readCsvTable } from '@evtivity/lib/csv-parse';
import { csvTableProblem } from '@/lib/csv-table-problem';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { CsvImportDialog, CsvImportResultCard } from '@/components/csv-import-dialog';
import { Card, CardContent } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { CreateButton } from '@/components/create-button';
import { TemplateButton } from '@/components/template-button';
import { ImportButton } from '@/components/import-button';
import { ExportButton } from '@/components/export-button';
import { SearchInput } from '@/components/search-input';
import { ListFilterBar } from '@/components/FilterBar';
import { FormField } from '@/components/ui/form-field';
import { Pagination } from '@/components/ui/pagination';
import { SITES_FILTER_OPTIONS_KEY, SITES_LIST_KEY } from '@/lib/list-query-keys';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { URL_YES_NO, useUrlFilters } from '@/hooks/use-url-filters';
import { useUrlSearch } from '@/hooks/use-url-search';
import { useListSort } from '@/hooks/use-list-sort';
import { booleanTexts } from '@/lib/sort-texts';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { isAnswerLost } from '@/lib/answer-lost';
import { api } from '@/lib/api';
import { downloadApiFile } from '@/lib/csv-download';
import { getErrorMessage } from '@/lib/error-message';
import { useToast } from '@/components/ui/toast';
import { formatDate, useUserTimezone } from '@/lib/timezone';
import { formatNumber } from '@/lib/formatting';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';

interface Site {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  stationCount: number;
  loadManagementEnabled: boolean;
  underMaintenance: boolean;
  aiInsightsSuppressed?: boolean;
  maxPowerKw: number | null;
  totalDrawKw: string;
  createdAt: string;
}

interface ImportResult {
  sitesCreated: number;
  sitesUpdated: number;
  stationsCreated: number;
  stationsUpdated: number;
  evsesCreated: number;
  evsesUpdated: number;
  connectorsCreated: number;
  connectorsUpdated: number;
  problems: SiteImportProblem[];
}

/** The sort keys of `GET /v1/sites` (`siteListSort` in the API, `lib/sorts/site-list-sort.ts`). */
const SITE_SORT_KEYS = ['name', 'location', 'stationCount', 'loadManagement', 'createdAt'] as const;

const FILTERS = {
  location: 'any',
  loadManagement: URL_YES_NO,
  aiInsights: ['in_scope', 'suppressed'],
} as const;

export function Sites(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const hasAllSiteAccess = useHasAllSiteAccess();
  const canWrite = useHasPermission('sites:write');
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [importRows, setImportRows] = useState<Record<string, unknown>[]>([]);
  const [importFilename, setImportFilename] = useState('');
  const [updateExisting, setUpdateExisting] = useState(false);
  const urlFilters = useUrlFilters(FILTERS);

  const { data: filterOptions } = useQuery({
    queryKey: SITES_FILTER_OPTIONS_KEY,
    queryFn: () =>
      api.get<{ locations: { city: string; state: string }[] }>('/v1/sites/filter-options'),
  });

  const [locationCity, locationState] = urlFilters.values.location
    ? urlFilters.values.location.split('|')
    : ['', ''];
  const listSort = useListSort(SITE_SORT_KEYS, {
    loadManagement: booleanTexts(t('common.yes'), t('common.no')),
  });

  const listSearch = useUrlSearch();
  const {
    resultCount,
    data: sites,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<Site>(
    SITES_LIST_KEY,
    '/v1/sites',
    {
      city: locationCity ?? '',
      state: locationState ?? '',
      loadManagement: urlFilters.values.loadManagement,
      aiInsights: urlFilters.values.aiInsights,
      ...listSort.params,
    },
    { search: listSearch },
  );

  const importMutation = useMutation({
    mutationFn: (data: { rows: Record<string, unknown>[]; updateExisting: boolean }) =>
      api.post<ImportResult>('/v1/sites/import', data),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sites'] });
      setImportDialogOpen(false);
    },
    onError: (error) => {
      // The rows may be stored: the list shows them.
      if (isAnswerLost(error)) void queryClient.invalidateQueries({ queryKey: ['sites'] });
    },
  });

  function downloadCsv(path: string, filename: string): void {
    downloadApiFile(path, filename).catch((err: unknown) => {
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    });
  }

  function handleExport(): void {
    // The export applies the same filters as the list on screen.
    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (locationCity) params.set('city', locationCity);
    if (locationState) params.set('state', locationState);
    if (urlFilters.values.loadManagement)
      params.set('loadManagement', urlFilters.values.loadManagement);
    if (urlFilters.values.aiInsights) params.set('aiInsights', urlFilters.values.aiInsights);
    const query = params.toString();
    downloadCsv(`/v1/sites/export${query ? `?${query}` : ''}`, 'sites.csv');
  }

  function handleDownloadTemplate(): void {
    downloadCsv('/v1/sites/export/template', 'sites-template.csv');
  }

  function handleImportFile(e: React.ChangeEvent<HTMLInputElement>): void {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const table = readCsvTable(event.target?.result as string, isSiteImportNumber);
      const problem = csvTableProblem(table, 'siteName');
      if (problem != null) {
        toast({
          title: t(problem, {
            filename: file.name,
            column: 'siteName',
            row: table.joinedRow,
            ...(problem === 'sites.importUnclearNumber' && table.unclearNumbers[0]),
          }),
          variant: 'destructive',
        });
        return;
      }
      // The API checks every cell and names a wrong one with its row.
      const names = Object.keys(SITE_IMPORT_COLUMNS) as SiteImportColumn[];
      const rows = table.rows.map((row) =>
        Object.fromEntries(names.map((name) => [name, row[name] || undefined])),
      );

      setImportRows(rows);
      setImportFilename(file.name);
      setUpdateExisting(false);
      importMutation.reset();
      setImportDialogOpen(true);
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function handleImportConfirm(): void {
    importMutation.mutate({ rows: importRows, updateExisting });
  }

  function formatLocation(site: Site): string {
    const parts: string[] = [];
    if (site.city != null) parts.push(site.city);
    if (site.state != null) parts.push(site.state);
    if (site.country != null) parts.push(site.country);
    return parts.length > 0 ? parts.join(', ') : '-';
  }

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('sites.title')}
        subtitle={t('sites.subtitle')}
        actions={
          <>
            {canWrite && (
              <TemplateButton
                label={t('sites.downloadTemplate')}
                onClick={handleDownloadTemplate}
              />
            )}
            {canWrite && (
              <ImportButton
                access="sites:write"
                label={t('sites.importCsv')}
                pending={importMutation.isPending}
                onClick={() => {
                  fileInputRef.current?.click();
                }}
                disabled={importMutation.isPending}
              />
            )}
            <ExportButton label={t('sites.exportCsv')} onClick={handleExport} />
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv"
              className="hidden"
              onChange={handleImportFile}
            />
            {hasAllSiteAccess && canWrite && (
              <CreateButton
                access="sites:write"
                label={t('sites.addSite')}
                onClick={() => {
                  void navigate('/sites/new');
                }}
              />
            )}
          </>
        }
      />

      {importMutation.isSuccess && (
        <CsvImportResultCard
          lines={[
            ...(importMutation.data.sitesCreated > 0
              ? [t('sites.sitesCreated', { count: importMutation.data.sitesCreated })]
              : []),
            ...(importMutation.data.sitesUpdated > 0
              ? [t('sites.sitesUpdated', { count: importMutation.data.sitesUpdated })]
              : []),
            ...(importMutation.data.stationsCreated > 0
              ? [t('sites.stationsCreated', { count: importMutation.data.stationsCreated })]
              : []),
            ...(importMutation.data.stationsUpdated > 0
              ? [t('sites.stationsUpdated', { count: importMutation.data.stationsUpdated })]
              : []),
            ...(importMutation.data.evsesCreated > 0
              ? [t('sites.evsesCreated', { count: importMutation.data.evsesCreated })]
              : []),
            ...(importMutation.data.evsesUpdated > 0
              ? [t('sites.evsesUpdated', { count: importMutation.data.evsesUpdated })]
              : []),
            ...(importMutation.data.connectorsCreated > 0
              ? [t('sites.connectorsCreated', { count: importMutation.data.connectorsCreated })]
              : []),
            ...(importMutation.data.connectorsUpdated > 0
              ? [t('sites.connectorsUpdated', { count: importMutation.data.connectorsUpdated })]
              : []),
          ]}
          errors={importMutation.data.problems.map((problem) => {
            const text = t(`sites.importProblems.${problem.reason}`, { ...problem });
            return problem.row == null
              ? text
              : t('sites.importRow', { row: problem.row, problem: text });
          })}
        />
      )}

      {(() => {
        const searchInput = (
          <SearchInput
            value={search}
            onDebouncedChange={setSearch}
            resultCount={resultCount}
            placeholder={t('sites.searchPlaceholder')}
            className="w-full"
          />
        );
        const filters = (
          <>
            <FormField id="field-sites-location" label={t('sites.location')} as="custom">
              <Select
                aria-label={t('sites.location')}
                value={urlFilters.values.location}
                onChange={(e) => {
                  urlFilters.set({ location: e.target.value });
                  setPage(1);
                }}
              >
                <option value="">{t('sites.allLocations')}</option>
                {filterOptions?.locations.map((loc) => (
                  <option key={`${loc.city}|${loc.state}`} value={`${loc.city}|${loc.state}`}>
                    {loc.city}, {loc.state}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField
              id="field-sites-load-management-filter"
              label={t('sites.loadManagementFilter')}
              as="custom"
            >
              <Select
                aria-label={t('sites.loadManagementFilter')}
                value={urlFilters.values.loadManagement}
                onChange={(e) => {
                  urlFilters.set({ loadManagement: e.target.value });
                  setPage(1);
                }}
              >
                <option value="">{t('sites.allLoadMgmt')}</option>
                <option value="true">{t('common.yes')}</option>
                <option value="false">{t('common.no')}</option>
              </Select>
            </FormField>
            <FormField
              id="field-sites-ai-insights-label"
              label={t('sites.aiInsights.label')}
              as="custom"
            >
              <Select
                aria-label={t('sites.aiInsights.label')}
                value={urlFilters.values.aiInsights}
                onChange={(e) => {
                  urlFilters.set({ aiInsights: e.target.value });
                  setPage(1);
                }}
              >
                <option value="">{t('sites.aiInsights.allScopes')}</option>
                <option value="in_scope">{t('sites.aiInsights.inScope')}</option>
                <option value="suppressed">{t('sites.aiInsights.suppressed')}</option>
              </Select>
            </FormField>
          </>
        );
        const activeFilterCount =
          (urlFilters.values.location !== '' ? 1 : 0) +
          (urlFilters.values.loadManagement !== '' ? 1 : 0) +
          (urlFilters.values.aiInsights !== '' ? 1 : 0);
        return (
          <Card>
            <CardContent className="p-4">
              <ListFilterBar
                search={searchInput}
                searchLabel={t('sites.search')}
                filters={filters}
                activeCount={activeFilterCount}
                onClearAll={() => {
                  urlFilters.clear();
                  setPage(1);
                }}
              />
            </CardContent>
          </Card>
        );
      })()}

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="name" sort={listSort}>
                  {t('sites.siteName')}
                </SortableTableHead>
                <SortableTableHead sortKey="location" sort={listSort}>
                  {t('sites.location')}
                </SortableTableHead>
                <SortableTableHead sortKey="stationCount" sort={listSort}>
                  {t('nav.stations')}
                </SortableTableHead>
                <TableHead>{t('sites.powerDraw')}</TableHead>
                <SortableTableHead sortKey="loadManagement" sort={listSort}>
                  {t('sites.loadManagement')}
                </SortableTableHead>
                <SortableTableHead sortKey="createdAt" sort={listSort}>
                  {t('common.created')}
                </SortableTableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={6}>
                  <LoadingState />
                </TableStateRow>
              )}
              {isError && (
                <TableStateRow colSpan={6}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              )}
              {sites?.map((site) => (
                <TableRow
                  key={site.id}
                  data-testid={`site-row-${site.id}`}
                  className="cursor-pointer"
                  onClick={() => {
                    void navigate(`/sites/${site.id}`);
                  }}
                >
                  <TableCell className="font-medium text-link" data-testid="row-click-target">
                    <span className="inline-flex items-center gap-2">
                      <span className="max-w-xs truncate" title={site.name}>
                        {site.name}
                      </span>
                      {site.underMaintenance && (
                        <Badge variant="warning">{t('sites.underMaintenanceBadge')}</Badge>
                      )}
                      {site.aiInsightsSuppressed === true && (
                        <Badge variant="secondary" data-testid="site-ai-suppressed-badge">
                          {t('sites.aiInsights.listBadge')}
                        </Badge>
                      )}
                    </span>
                  </TableCell>
                  <TableCell>{formatLocation(site)}</TableCell>
                  <TableCell>{site.stationCount}</TableCell>
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="font-medium">
                        {formatNumber(Number(site.totalDrawKw), 1)} kW
                      </span>
                      {site.maxPowerKw != null && site.maxPowerKw > 0 && (
                        <span className="text-muted-foreground">
                          / {formatNumber(site.maxPowerKw, 1)} kW
                        </span>
                      )}
                    </span>
                  </TableCell>
                  <TableCell>
                    <Badge variant={site.loadManagementEnabled ? 'default' : 'outline'}>
                      {site.loadManagementEnabled ? t('common.yes') : t('common.no')}
                    </Badge>
                  </TableCell>
                  <TableCell>{formatDate(site.createdAt, timezone)}</TableCell>
                </TableRow>
              ))}
              {sites?.length === 0 && (
                <TableStateRow colSpan={6}>
                  <EmptyState>{t('sites.noSitesFound')}</EmptyState>
                </TableStateRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />

      <CsvImportDialog
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
        title={t('sites.importConfirmTitle')}
        rowCount={importRows.length}
        filename={importFilename}
        updateExisting={updateExisting}
        onUpdateExistingChange={setUpdateExisting}
        isPending={importMutation.isPending}
        error={importMutation.isError ? importMutation.error : null}
        onConfirm={handleImportConfirm}
      />
    </div>
  );
}
