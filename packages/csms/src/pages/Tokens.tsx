// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef } from 'react';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { useToast } from '@/components/ui/toast';
import { csvTableProblem, readCsvTable } from '@/lib/csv-parse';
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
import { ColumnVisibilityToggle } from '@/components/ColumnVisibilityToggle';
import { ListFilterBar } from '@/components/FilterBar';
import { useColumnVisibility } from '@/hooks/use-column-visibility';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useUrlFilters } from '@/hooks/use-url-filters';
import { useUrlSearch } from '@/hooks/use-url-search';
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
  isActive?: boolean;
  expiresAt?: string;
  label?: string;
}

const FILTER_KEYS = ['tokenType', 'status'] as const;

export function Tokens(): React.JSX.Element {
  const { toast } = useToast();
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const urlFilters = useUrlFilters(FILTER_KEYS);
  // The page needs tokens:read; import and new cards need tokens:write, as their routes.
  const canWrite = useHasPermission('tokens:write');
  const listSort = useListSort(TOKEN_SORT_KEYS);

  const { data: filterOptions } = useQuery({
    queryKey: ['tokens-filter-options'],
    queryFn: () => api.get<{ tokenTypes: string[] }>('/v1/tokens/filter-options'),
  });

  const listSearch = useUrlSearch();
  const {
    total: listTotal,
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
      api.post<{ imported: number; errors: string[] }>('/v1/tokens/import', { rows }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tokens'] });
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

  function handleImportFile(e: React.ChangeEvent<HTMLInputElement>): void {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const table = readCsvTable(event.target?.result as string);
      const problem = csvTableProblem(table);
      if (problem != null) {
        toast({ title: t(problem, { filename: file.name }), variant: 'destructive' });
        return;
      }

      // The export columns: idToken, tokenType, driverEmail, isActive, expiresAt,
      // label. A file without the label column still imports.
      const rows = table.cells.map((parts) => {
        const row: TokenImportRow = {
          idToken: parts[0] ?? '',
          tokenType: parts[1] ?? '',
          isActive: parts[3]?.trim().toLowerCase() !== 'false',
        };
        if (parts[2]) {
          row.driverEmail = parts[2];
        }
        if (parts[4]) {
          row.expiresAt = parts[4];
        }
        if (parts[5]) {
          row.label = parts[5];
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

      {importMutation.isError && <SaveError error={importMutation.error} />}

      {importMutation.isSuccess && (
        <div className="rounded-md border p-3 text-sm">
          <p>{t('tokens.imported', { count: importMutation.data.imported })}</p>
          {importMutation.data.errors.length > 0 && (
            <details className="mt-2">
              <summary className="cursor-pointer text-destructive">
                {t('tokens.importErrors')} ({importMutation.data.errors.length})
              </summary>
              <ul className="mt-1 list-disc pl-4 text-destructive">
                {importMutation.data.errors.map((err, i) => (
                  <li key={i}>{err}</li>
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
            resultCount={listTotal}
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
                gridClassName="md:grid-cols-3"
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
