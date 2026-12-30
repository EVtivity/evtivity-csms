// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  SUPPORT_CASE_CATEGORIES,
  SUPPORT_CASE_PRIORITIES,
  SUPPORT_CASE_STATUSES,
} from '@evtivity/lib/support-case-options';
import { operatorTone } from '@evtivity/lib/record-status';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { DRIVER_AI_STATES, SUPPORT_CASE_RESOLUTION_SOURCES } from '@evtivity/lib/driver-ai';
import type { DriverAiState, SupportCaseResolutionSource } from '@evtivity/lib/driver-ai';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { UserCombobox } from '@/components/user-combobox';
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { CreateButton } from '@/components/create-button';
import { ListFilterBar } from '@/components/FilterBar';
import { SearchInput } from '@/components/search-input';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { URL_IDS, useUrlFilters } from '@/hooks/use-url-filters';
import { useUrlSearch } from '@/hooks/use-url-search';
import { useListSort } from '@/hooks/use-list-sort';
import { textsAt } from '@/lib/sort-texts';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { cn } from '@/lib/utils';
import { supportCasePriorityVariant } from '@/lib/status-variants';
import { LoadingLogo } from '@/components/loading-logo';
import { SupportCaseAiBadge } from '@/components/support/SupportCaseAiCard';
import { EmptyState, ErrorState, TableStateRow } from '@/components/ui/content-state';
import { FormField } from '@/components/ui/form-field';
import { useCanReadSource } from '@/navigation/route-access';

interface SupportCase {
  id: string;
  caseNumber: string;
  subject: string;
  status: string;
  category: string;
  priority: string;
  createdByDriver: boolean;
  driverName: string | null;
  assignedToName: string | null;
  assignedTo: string | null;
  driverId: string | null;
  isRead: boolean;
  createdAt: string;
  aiState?: DriverAiState | null;
  resolutionSource?: SupportCaseResolutionSource | null;
}

// ai_assist: cases the driver AI still handles, left out of the default list (E4).
const STATUS_OPTIONS = [...SUPPORT_CASE_STATUSES, 'ai_assist'] as const;

/** The sort keys of `GET /v1/support-cases` (`supportCaseListSort` in the API). */
const SUPPORT_CASE_SORT_KEYS = [
  'caseNumber',
  'subject',
  'driver',
  'category',
  'priority',
  'status',
  'assignedTo',
  'createdAt',
] as const;

const FILTERS = {
  status: STATUS_OPTIONS,
  category: SUPPORT_CASE_CATEGORIES,
  priority: SUPPORT_CASE_PRIORITIES,
  assignedTo: URL_IDS.user,
  aiState: DRIVER_AI_STATES,
  resolutionSource: SUPPORT_CASE_RESOLUTION_SOURCES,
} as const;

export function SupportCases(): React.JSX.Element {
  const { t } = useTranslation();
  const canReadUsers = useCanReadSource('/users');
  const timezone = useUserTimezone();
  const navigate = useNavigate();
  const urlFilters = useUrlFilters(FILTERS);

  const listSort = useListSort(SUPPORT_CASE_SORT_KEYS, {
    category: textsAt(t, 'supportCases.categories'),
    priority: null,
    status: textsAt(t, 'supportCases.statuses'),
  });
  const listSearch = useUrlSearch();
  const {
    resultCount,
    data: cases,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<SupportCase>(
    'support-cases',
    '/v1/support-cases',
    {
      ...listSort.params,
      status: urlFilters.values.status,
      category: urlFilters.values.category,
      priority: urlFilters.values.priority,
      assignedTo: urlFilters.values.assignedTo,
      aiState: urlFilters.values.aiState,
      resolutionSource: urlFilters.values.resolutionSource,
    },
    { search: listSearch },
  );

  const activeFilterCount = [
    urlFilters.values.status,
    urlFilters.values.category,
    urlFilters.values.priority,
    urlFilters.values.assignedTo,
    urlFilters.values.aiState,
    urlFilters.values.resolutionSource,
  ].filter(Boolean).length;

  function clearFilters(): void {
    urlFilters.clear();
    setPage(1);
  }

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('supportCases.title')}
        subtitle={t('supportCases.subtitle')}
        actions={
          <CreateButton
            access="support:write"
            label={t('supportCases.createCase')}
            onClick={() => {
              void navigate('/support-cases/new');
            }}
          />
        }
      />

      <Card>
        <CardContent className="p-4">
          <ListFilterBar
            search={
              <SearchInput
                value={search}
                onDebouncedChange={setSearch}
                resultCount={resultCount}
                placeholder={t('supportCases.searchPlaceholder')}
                className="max-w-none"
              />
            }
            searchLabel={t('supportCases.search')}
            filters={
              <>
                <FormField id="cases-status" label={t('common.status')}>
                  <Select
                    id="cases-status"
                    value={urlFilters.values.status}
                    onChange={(e) => {
                      urlFilters.set({ status: e.target.value });
                      setPage(1);
                    }}
                  >
                    <option value="">{t('supportCases.allStatuses')}</option>
                    {STATUS_OPTIONS.map((s) => (
                      <option key={s} value={s}>
                        {t(`supportCases.statuses.${s}`)}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField id="cases-category" label={t('supportCases.category')}>
                  <Select
                    id="cases-category"
                    value={urlFilters.values.category}
                    onChange={(e) => {
                      urlFilters.set({ category: e.target.value });
                      setPage(1);
                    }}
                  >
                    <option value="">{t('supportCases.allCategories')}</option>
                    {SUPPORT_CASE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {t(`supportCases.categories.${c}`)}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField id="cases-priority" label={t('supportCases.priority')}>
                  <Select
                    id="cases-priority"
                    value={urlFilters.values.priority}
                    onChange={(e) => {
                      urlFilters.set({ priority: e.target.value });
                      setPage(1);
                    }}
                  >
                    <option value="">{t('supportCases.allPriorities')}</option>
                    {SUPPORT_CASE_PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {t(`supportCases.priorities.${p}`)}
                      </option>
                    ))}
                  </Select>
                </FormField>
                {canReadUsers && (
                  <FormField id="cases-assignee" label={t('supportCases.assignedTo')}>
                    <UserCombobox
                      id="cases-assignee"
                      value={urlFilters.values.assignedTo}
                      placeholder={t('supportCases.allAssignedTo')}
                      onChange={(id) => {
                        urlFilters.set({ assignedTo: id });
                        setPage(1);
                      }}
                    />
                  </FormField>
                )}
                <FormField id="cases-ai-state" label={t('supportCases.ai.filterAiState')}>
                  <Select
                    id="cases-ai-state"
                    value={urlFilters.values.aiState}
                    onChange={(e) => {
                      urlFilters.set({ aiState: e.target.value });
                      setPage(1);
                    }}
                  >
                    <option value="">{t('supportCases.ai.allAiStates')}</option>
                    {DRIVER_AI_STATES.map((s) => (
                      <option key={s} value={s}>
                        {t(`supportCases.ai.state.${s}`)}
                      </option>
                    ))}
                  </Select>
                </FormField>
                <FormField id="cases-resolved-by" label={t('supportCases.ai.filterResolvedBy')}>
                  <Select
                    id="cases-resolved-by"
                    value={urlFilters.values.resolutionSource}
                    onChange={(e) => {
                      urlFilters.set({ resolutionSource: e.target.value });
                      setPage(1);
                    }}
                  >
                    <option value="">{t('supportCases.ai.allResolvedBy')}</option>
                    {SUPPORT_CASE_RESOLUTION_SOURCES.map((s) => (
                      <option key={s} value={s}>
                        {t(`supportCases.ai.resolutionSource.${s}`)}
                      </option>
                    ))}
                  </Select>
                </FormField>
              </>
            }
            activeCount={activeFilterCount}
            onClearAll={clearFilters}
          />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="caseNumber" sort={listSort}>
                  {t('supportCases.caseNumber')}
                </SortableTableHead>
                <SortableTableHead sortKey="subject" sort={listSort}>
                  {t('supportCases.subject')}
                </SortableTableHead>
                <SortableTableHead sortKey="driver" sort={listSort}>
                  {t('supportCases.driver')}
                </SortableTableHead>
                <SortableTableHead sortKey="category" sort={listSort}>
                  {t('supportCases.category')}
                </SortableTableHead>
                <SortableTableHead sortKey="priority" sort={listSort}>
                  {t('supportCases.priority')}
                </SortableTableHead>
                <SortableTableHead sortKey="status" sort={listSort}>
                  {t('common.status')}
                </SortableTableHead>
                <SortableTableHead sortKey="assignedTo" sort={listSort}>
                  {t('supportCases.assignedTo')}
                </SortableTableHead>
                <SortableTableHead sortKey="createdAt" sort={listSort}>
                  {t('common.created')}
                </SortableTableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={8}>
                  <LoadingLogo size="inline" />
                </TableStateRow>
              )}
              {isError && (
                <TableStateRow colSpan={8}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              )}
              {cases?.map((c) => (
                <TableRow
                  key={c.id}
                  data-testid={`case-row-${c.id}`}
                  className={cn(
                    'cursor-pointer',
                    !c.isRead && 'font-semibold bg-primary/5 border-l-2 border-l-primary',
                  )}
                  onClick={() => {
                    void navigate(`/support-cases/${c.id}`);
                  }}
                >
                  <TableCell
                    className="font-medium text-link whitespace-nowrap"
                    data-testid="row-click-target"
                  >
                    {c.caseNumber}
                  </TableCell>
                  <TableCell className="max-w-[200px] truncate">{c.subject}</TableCell>
                  <TableCell>
                    {c.driverName ?? <span className="text-muted-foreground">-</span>}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">
                      {t(`supportCases.categories.${c.category}`, c.category)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant={supportCasePriorityVariant(c.priority)}>
                      {t(`supportCases.priorities.${c.priority}`, c.priority)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge variant={operatorTone('supportCase', c.status)}>
                        {t(`supportCases.statuses.${c.status}`, c.status)}
                      </Badge>
                      <SupportCaseAiBadge
                        aiState={c.aiState ?? null}
                        resolutionSource={c.resolutionSource ?? null}
                      />
                    </div>
                  </TableCell>
                  <TableCell>
                    {c.assignedToName ?? <span className="text-muted-foreground">-</span>}
                  </TableCell>
                  <TableCell>{formatDateTime(c.createdAt, timezone)}</TableCell>
                </TableRow>
              ))}
              {cases?.length === 0 && (
                <TableStateRow colSpan={8}>
                  <EmptyState>
                    {search !== '' ? t('common.noResults') : t('supportCases.noCases')}
                  </EmptyState>
                </TableStateRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
