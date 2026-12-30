// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PlainName } from '@/components/ui/plain-name';
import { authorizeReasonName } from '@/lib/plain-names';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EntityLink } from '@/components/entity-link';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { SearchInput } from '@/components/search-input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useUrlSearch } from '@/hooks/use-url-search';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort } from '@/hooks/use-list-sort';
import { textsAt } from '@/lib/sort-texts';
import { sessionLabel } from '@/lib/session-label';
import { useUserTimezone, formatDateTime } from '@/lib/timezone';
import { useCanExplain } from '@/components/ai/ExplainButton';
import { AuthorizeInsightCell } from '@/components/ai/insights/AuthorizeInsightCell';
import { useAuthorizationInsights } from '@/components/ai/insights/insight-api';
import { formatVehicleId } from '@evtivity/lib/vehicle-id';
import { FormField } from '@/components/ui/form-field';
import { AUTHORIZE_ATTEMPTS_KEY } from '@/lib/list-query-keys';

interface AuthorizeAttempt {
  id: number;
  stationOcppId: string | null;
  stationDbId: string | null;
  idToken: string;
  tokenType: string | null;
  matchedTokenId: string | null;
  matchedTokenValue?: string | null;
  matchedDriverId: string | null;
  sessionId: string | null;
  sessionStartedAt?: string | null;
  outcome: string;
  ocppVersion: string | null;
  reason: string | null;
  vehicleIdValue?: string | null;
  vehicleIdType?: string | null;
  createdAt: string;
}

const OUTCOMES = [
  '',
  'accepted',
  'invalid',
  'blocked',
  'expired',
  'no_credit',
  'concurrent_tx',
  'not_at_this_location',
  'not_at_this_time',
  'unknown',
  'db_error',
] as const;

function outcomeVariant(outcome: string): 'success' | 'destructive' | 'warning' | 'secondary' {
  switch (outcome) {
    case 'accepted':
      return 'success';
    case 'invalid':
    case 'blocked':
    case 'expired':
    case 'no_credit':
    case 'not_at_this_location':
    case 'not_at_this_time':
      return 'destructive';
    case 'db_error':
      return 'warning';
    default:
      return 'secondary';
  }
}

/** The sort keys of `GET /v1/authorize-attempts` (`authorizeAttemptListSort` in the API). */
export const AUTHORIZE_ATTEMPT_SORT_KEYS = [
  'createdAt',
  'station',
  'idToken',
  'tokenType',
  'vehicleIdValue',
  'outcome',
  'reason',
] as const;

export interface AuthorizeLogViewProps {
  fixedFilters?: { matchedTokenId?: string; matchedDriverId?: string; stationId?: string };
  hideIdTokenFilter?: boolean;
  hideStationColumn?: boolean;
  hideMatchedTokenColumn?: boolean;
  hideSessionColumn?: boolean;
  /** Title of the filter card: the tab label on a detail page tab. */
  title?: string;
}

export function AuthorizeLogView({
  fixedFilters,
  hideIdTokenFilter,
  hideStationColumn,
  hideMatchedTokenColumn,
  hideSessionColumn,
  title,
}: AuthorizeLogViewProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const [outcome, setOutcome] = useState('');
  // The RFID card search lives in the URL like every list search.
  const idTokenSearch = useUrlSearch();
  const listSort = useListSort(AUTHORIZE_ATTEMPT_SORT_KEYS, {
    tokenType: null,
    outcome: textsAt(t, 'tokens.outcomes'),
    reason: textsAt(t, 'tokens.reasons'),
  });

  const filters: Record<string, string> = { outcome, ...listSort.params };
  if (!hideIdTokenFilter) filters['idToken'] = idTokenSearch.value;
  if (fixedFilters?.matchedTokenId != null) {
    filters['matchedTokenId'] = fixedFilters.matchedTokenId;
  }
  if (fixedFilters?.matchedDriverId != null) {
    filters['matchedDriverId'] = fixedFilters.matchedDriverId;
  }
  if (fixedFilters?.stationId != null) filters['stationId'] = fixedFilters.stationId;

  const { data, resultCount, isLoading, isError, refetch, page, totalPages, setPage } =
    usePaginatedQuery<AuthorizeAttempt>(AUTHORIZE_ATTEMPTS_KEY, '/v1/authorize-attempts', filters);

  // Refused attempts get an insight icon or an Explain icon (AI roadmap v0.1.44).
  const canExplain = useCanExplain();
  const refusedIds = (data ?? []).filter((r) => r.outcome !== 'accepted').map((r) => r.id);
  const insightsByAttempt = useAuthorizationInsights(refusedIds);
  const showAiColumn = canExplain || insightsByAttempt.size > 0;

  // Columns: timestamp, idToken, type, vehicle id, outcome, reason (always 6) + station + matchedToken + session + AI (conditional).
  const visibleColumns =
    6 +
    (hideStationColumn ? 0 : 1) +
    (hideMatchedTokenColumn ? 0 : 1) +
    (hideSessionColumn ? 0 : 1) +
    (showAiColumn ? 1 : 0);

  return (
    <div className="space-y-6">
      <TabPanel
        {...(title != null ? { title } : {})}
        bodyClassName={hideIdTokenFilter ? undefined : 'grid grid-cols-1 gap-4 md:grid-cols-2'}
      >
        {!hideIdTokenFilter && (
          <FormField id="authorize-log-token" label={t('tokens.idToken')} as="custom">
            <SearchInput
              id="authorize-log-token"
              value={idTokenSearch.value}
              onDebouncedChange={idTokenSearch.set}
              resultCount={resultCount}
              placeholder={t('tokens.filterIdToken')}
              className="max-w-none"
            />
          </FormField>
        )}
        <FormField id="authorize-log-outcome" label={t('tokens.outcome')}>
          <Select
            id="authorize-log-outcome"
            value={outcome}
            onChange={(e) => {
              setOutcome(e.target.value);
            }}
          >
            {OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {o === '' ? t('tokens.filterOutcome') : t(`tokens.outcomes.${o}`)}
              </option>
            ))}
          </Select>
        </FormField>
      </TabPanel>

      <TabPanel body="flush">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="createdAt" sort={listSort}>
                  {t('common.timestamp')}
                </SortableTableHead>
                {!hideStationColumn && (
                  <SortableTableHead sortKey="station" sort={listSort}>
                    {t('tokens.stationColumn')}
                  </SortableTableHead>
                )}
                <SortableTableHead sortKey="idToken" sort={listSort}>
                  {t('tokens.idToken')}
                </SortableTableHead>
                <SortableTableHead sortKey="tokenType" sort={listSort}>
                  {t('tokens.type')}
                </SortableTableHead>
                <SortableTableHead sortKey="vehicleIdValue" sort={listSort}>
                  {t('vehicles.vehicleIdColumn')}
                </SortableTableHead>
                <SortableTableHead sortKey="outcome" sort={listSort}>
                  {t('tokens.outcome')}
                </SortableTableHead>
                <SortableTableHead sortKey="reason" sort={listSort}>
                  {t('tokens.reason')}
                </SortableTableHead>
                {!hideMatchedTokenColumn && <TableHead>{t('tokens.matchedToken')}</TableHead>}
                {!hideSessionColumn && <TableHead>{t('tokens.sessionColumn')}</TableHead>}
                {showAiColumn && (
                  <TableHead className="w-10">
                    <span className="sr-only">{t('aiInsights.title')}</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableStateRow colSpan={visibleColumns}>
                  <LoadingState />
                </TableStateRow>
              ) : isError ? (
                <TableStateRow colSpan={visibleColumns}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              ) : data == null || data.length === 0 ? (
                <TableStateRow colSpan={visibleColumns}>
                  <EmptyState>{t('common.noResults')}</EmptyState>
                </TableStateRow>
              ) : (
                data.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="text-xs whitespace-nowrap">
                      {formatDateTime(row.createdAt, timezone)}
                    </TableCell>
                    {!hideStationColumn && (
                      <TableCell>
                        {row.stationDbId != null ? (
                          <EntityLink
                            to={`/stations/${row.stationDbId}`}
                            className="text-link hover:underline"
                          >
                            {row.stationOcppId ?? t('common.unnamedStation')}
                          </EntityLink>
                        ) : (
                          (row.stationOcppId ?? '-')
                        )}
                      </TableCell>
                    )}
                    <TableCell>{row.idToken}</TableCell>
                    <TableCell>{row.tokenType ?? '-'}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {row.vehicleIdValue != null ? (
                        <span>
                          <span className="font-mono">{formatVehicleId(row.vehicleIdValue)}</span>
                          {row.vehicleIdType != null && (
                            <span className="ml-1 text-xs text-muted-foreground">
                              (
                              {t(`vehicles.idTypes.${row.vehicleIdType}`, {
                                defaultValue: row.vehicleIdType,
                              })}
                              )
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">-</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={outcomeVariant(row.outcome)}>
                        {t(`tokens.outcomes.${row.outcome}`, { defaultValue: row.outcome })}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {row.reason != null ? (
                        <PlainName name={authorizeReasonName(t, row.reason)} code={row.reason} />
                      ) : (
                        '-'
                      )}
                    </TableCell>
                    {!hideMatchedTokenColumn && (
                      <TableCell>
                        {row.matchedTokenId != null ? (
                          <EntityLink
                            to={`/tokens/${row.matchedTokenId}`}
                            className="text-link hover:underline"
                          >
                            {row.matchedTokenValue ?? row.idToken}
                          </EntityLink>
                        ) : (
                          '-'
                        )}
                      </TableCell>
                    )}
                    {!hideSessionColumn && (
                      <TableCell>
                        {row.sessionId != null ? (
                          <EntityLink
                            to={`/sessions/${row.sessionId}`}
                            className="text-link hover:underline"
                          >
                            {sessionLabel(
                              t,
                              { stationOcppId: row.stationOcppId, startedAt: row.sessionStartedAt },
                              timezone,
                            )}
                          </EntityLink>
                        ) : (
                          '-'
                        )}
                      </TableCell>
                    )}
                    {showAiColumn && (
                      <TableCell className="w-10 p-1">
                        {row.outcome !== 'accepted' && (
                          <AuthorizeInsightCell
                            attemptId={row.id}
                            stationOcppId={row.stationOcppId}
                            insight={insightsByAttempt.get(row.id)}
                          />
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </TabPanel>

      {totalPages > 1 && <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />}
    </div>
  );
}
