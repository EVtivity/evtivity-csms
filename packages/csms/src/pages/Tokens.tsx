// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef } from 'react';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { useToast } from '@/components/ui/toast';
import { matchCsvColumns } from '@/lib/csv-columns';
import { readCsvTable } from '@evtivity/lib/csv-parse';
import { csvTableProblem } from '@/lib/csv-table-problem';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { FormField } from '@/components/ui/form-field';
import { Pagination } from '@/components/ui/pagination';
import { Button } from '@/components/ui/button';
import { ClipboardList } from 'lucide-react';
import { CreateButton } from '@/components/create-button';
import { ImportButton } from '@/components/import-button';
import { ExportButton } from '@/components/export-button';
import { SearchInput } from '@/components/search-input';
import { TokensTable, TOKENS_COLUMNS, TOKEN_SORT_KEYS, type Token } from '@/components/TokensTable';
import { useListSort } from '@/hooks/use-list-sort';
import { activeTexts } from '@/lib/sort-texts';
import { ColumnVisibilityToggle } from '@/components/ColumnVisibilityToggle';
import { ListFilterBar } from '@/components/FilterBar';
import { useColumnVisibility } from '@/hooks/use-column-visibility';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useUrlFilters } from '@/hooks/use-url-filters';
import { useUrlSearch } from '@/hooks/use-url-search';
import { importErrorMessage, isAnswerLost } from '@/lib/answer-lost';
import { api } from '@/lib/api';
import { downloadApiFile } from '@/lib/csv-download';
import { getErrorMessage } from '@/lib/error-message';
import { useHasPermission } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';
import { SaveError } from '@/components/ui/field-error';

interface TokenImportRow {
  idToken: string;
  tokenType: string;
  driverEmail?: string;
  isActive?: string;
  expiresAt?: string;
  label?: string;
}

/** The columns the import reads, by name, as the export writes them. */
const REQUIRED_COLUMNS = ['idToken', 'tokenType'] as const;
const OPTIONAL_COLUMNS = ['driverEmail', 'isActive', 'expiresAt', 'label'] as const;
const IMPORT_COLUMNS = [...REQUIRED_COLUMNS, ...OPTIONAL_COLUMNS];
type ImportColumn = (typeof IMPORT_COLUMNS)[number];

const COLUMN_PROBLEM_TEXTS = {
  missing: 'tokens.importNoColumn',
  unknown: 'tokens.importUnknownColumn',
  twice: 'tokens.importColumnTwice',
} as const;

interface TokenImportResult {
  imported: number;
  /** The refused rows in English, shown for a code this page does not know. */
  errors: string[];
  /** The same rows; `details` holds the values the text of the code names. */
  rowErrors: { row: number; code: string; details: Record<string, string | number> | null }[];
}

const FILTERS = { tokenType: 'any', status: ['active', 'inactive'] } as const;

export function Tokens(): React.JSX.Element {
  const { toast } = useToast();
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const urlFilters = useUrlFilters(FILTERS);
  // The page needs tokens:read; import and new cards need tokens:write, as their routes.
  const canWrite = useHasPermission('tokens:write');
  const listSort = useListSort(TOKEN_SORT_KEYS, { ...activeTexts(t), tokenType: null });

  const { data: filterOptions } = useQuery({
    queryKey: ['tokens-filter-options'],
    queryFn: () => api.get<{ tokenTypes: string[] }>('/v1/tokens/filter-options'),
  });

  const listSearch = useUrlSearch();
  const {
    resultCount,
    data: tokens,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<Token>(
    'tokens',
    '/v1/tokens',
    {
      tokenType: urlFilters.values.tokenType,
      status: urlFilters.values.status,
      ...listSort.params,
    },
    { search: listSearch },
  );

  const { visibility, setVisibility } = useColumnVisibility('tokens', TOKENS_COLUMNS);

  const importMutation = useMutation({
    mutationFn: (rows: TokenImportRow[]) =>
      api.post<TokenImportResult>('/v1/tokens/import', { rows }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tokens'] });
    },
    onError: (error) => {
      // The rows may be stored: the list shows them.
      if (isAnswerLost(error)) void queryClient.invalidateQueries({ queryKey: ['tokens'] });
    },
  });

  function handleExport(): void {
    // The export holds what the list shows: the same search and filters.
    const query = new URLSearchParams();
    if (search) query.set('search', search);
    if (urlFilters.values.tokenType) query.set('tokenType', urlFilters.values.tokenType);
    if (urlFilters.values.status) query.set('status', urlFilters.values.status);
    const queryString = query.toString();
    const params = queryString !== '' ? `?${queryString}` : '';
    downloadApiFile(`/v1/tokens/export${params}`, 'tokens.csv').catch((err: unknown) => {
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    });
  }

  function importRowText(
    { row, code, details }: TokenImportResult['rowErrors'][number],
    english: string,
  ): string {
    const reason: string = t(`tokens.importRowErrors.${code}` as never, {
      ...details,
      defaultValue: '',
    });
    return reason === '' ? english : t('tokens.importRowError', { row, reason });
  }

  function refuseFile(title: string): void {
    toast({ title, variant: 'destructive' });
  }

  function handleImportFile(e: React.ChangeEvent<HTMLInputElement>): void {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const table = readCsvTable(event.target?.result as string);
      const { places, problem } = matchCsvColumns(table, IMPORT_COLUMNS, REQUIRED_COLUMNS);
      const missing = REQUIRED_COLUMNS.find(
        (column) => !table.columns.some((name) => name.toLowerCase() === column.toLowerCase()),
      );
      const tableProblem = csvTableProblem(table, missing);
      if (tableProblem != null && tableProblem !== 'sites.importNoColumn') {
        refuseFile(t(tableProblem, { filename: file.name, row: table.joinedRow }));
        return;
      }
      if (problem != null) {
        refuseFile(
          t(COLUMN_PROBLEM_TEXTS[problem.kind], { filename: file.name, column: problem.column }),
        );
        return;
      }

      // The importer checks each value and names the row of a wrong one.
      const rows = table.cells.map((cells) => {
        const value = (column: ImportColumn): string => cells[places.get(column) ?? -1] ?? '';
        const row: TokenImportRow = { idToken: value('idToken'), tokenType: value('tokenType') };
        for (const column of OPTIONAL_COLUMNS) {
          if (value(column) !== '') row[column] = value(column);
        }
        return row;
      });

      importMutation.mutate(rows);
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('tokens.title')}
        subtitle={t('tokens.subtitle')}
        actions={
          <>
            <Button
              variant="outline"
              onClick={() => {
                void navigate('/tokens/authorize-log');
              }}
            >
              <ClipboardList className="h-4 w-4 mr-2" />
              {t('tokens.authorizeLog')}
            </Button>
            {canWrite && (
              <ImportButton
                access="tokens:write"
                label={t('tokens.importCsv')}
                pending={importMutation.isPending}
                onClick={() => {
                  fileInputRef.current?.click();
                }}
                disabled={importMutation.isPending}
              />
            )}
            <ExportButton label={t('tokens.exportCsv')} onClick={handleExport} />
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv"
              className="hidden"
              onChange={handleImportFile}
            />
            {canWrite && (
              <CreateButton
                access="tokens:write"
                label={t('tokens.addToken')}
                onClick={() => {
                  void navigate('/tokens/new');
                }}
              />
            )}
          </>
        }
      />

      {importMutation.isError && (
        <SaveError>{importErrorMessage(importMutation.error, t)}</SaveError>
      )}

      {importMutation.isSuccess && (
        <div className="rounded-md border p-3 text-sm">
          <p>{t('tokens.imported', { count: importMutation.data.imported })}</p>
          {importMutation.data.rowErrors.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer text-destructive">
                {t('tokens.importErrors')} ({importMutation.data.rowErrors.length})
              </summary>
              <ul className="mt-1 list-disc pl-4 text-destructive">
                {importMutation.data.rowErrors.map((refusal, i) => (
                  <li key={i}>{importRowText(refusal, importMutation.data.errors[i] ?? '')}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {(() => {
        const searchInput = (
          <SearchInput
            value={search}
            onDebouncedChange={setSearch}
            resultCount={resultCount}
            placeholder={t('tokens.searchPlaceholder')}
            className="w-full"
          />
        );
        const filters = (
          <>
            <FormField id="field-tokens-type" label={t('tokens.type')} as="custom">
              <Select
                aria-label={t('tokens.type')}
                value={urlFilters.values.tokenType}
                onChange={(e) => {
                  urlFilters.set({ tokenType: e.target.value });
                }}
              >
                <option value="">{t('tokens.allTypes')}</option>
                {filterOptions?.tokenTypes.map((type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField id="field-common-status" label={t('common.status')} as="custom">
              <Select
                aria-label={t('common.status')}
                value={urlFilters.values.status}
                onChange={(e) => {
                  urlFilters.set({ status: e.target.value });
                }}
              >
                <option value="">{t('tokens.allStatuses')}</option>
                <option value="active">{t('common.active')}</option>
                <option value="inactive">{t('common.inactive')}</option>
              </Select>
            </FormField>
          </>
        );
        const activeFilterCount =
          (urlFilters.values.tokenType !== '' ? 1 : 0) + (urlFilters.values.status !== '' ? 1 : 0);
        const columnsToggle = (
          <ColumnVisibilityToggle
            tableKey="tokens"
            columns={TOKENS_COLUMNS}
            visibility={visibility}
            onChange={setVisibility}
          />
        );
        return (
          <Card>
            <CardContent className="p-4">
              <ListFilterBar
                search={searchInput}
                searchLabel={t('tokens.search')}
                filters={filters}
                activeCount={activeFilterCount}
                onClearAll={() => {
                  urlFilters.clear();
                }}
                columns={columnsToggle}
              />
            </CardContent>
          </Card>
        );
      })()}

      <Card>
        <CardContent className="p-0">
          <TokensTable
            tokens={tokens}
            page={page}
            totalPages={totalPages}
            onPageChange={setPage}
            timezone={timezone}
            isLoading={isLoading}
            isError={isError}
            onRetry={refetch}
            visibility={visibility}
            sort={listSort}
          />
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
