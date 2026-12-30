// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Calendar } from 'lucide-react';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { CreateButton } from '@/components/create-button';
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
import { ErrorState, LoadingState, EmptyState } from '@/components/ui/content-state';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useUrlSearch } from '@/hooks/use-url-search';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import type { PricingGroup } from '@/lib/types';

export function Pricing(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useUserTimezone();
  // Pricing writes are company-wide: the API answers 404 to a site-restricted user.
  const canWrite = useHasCompanyWidePermission('pricing:write');

  // The server pages and searches the groups (name or description).
  const listSearch = useUrlSearch();
  const {
    resultCount,
    data: filtered,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
    isLoading,
    isError,
    refetch,
  } = usePaginatedQuery<PricingGroup>('pricing-groups', '/v1/pricing-groups', undefined, {
    search: listSearch,
  });

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('pricing.title')}
        subtitle={t('pricing.subtitle')}
        actions={
          <>
            <Button
              variant="outline"
              onClick={() => {
                void navigate('/pricing/holidays');
              }}
            >
              <Calendar className="h-4 w-4" />
              {t('pricing.manageHolidays')}
            </Button>
            {canWrite && (
              <CreateButton
                access="pricing:write"
                label={t('pricing.createPricingGroup')}
                onClick={() => {
                  void navigate('/pricing/new');
                }}
              />
            )}
          </>
        }
      />

      <Card>
        <CardContent className="p-4">
          <SearchInput
            value={search}
            onDebouncedChange={setSearch}
            resultCount={resultCount}
            placeholder={t('common.search')}
            className="w-full sm:max-w-half-vw"
          />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="overflow-x-auto p-4">
          {isLoading && <LoadingState />}

          {isError && <ErrorState onRetry={refetch} />}

          {filtered != null && filtered.length === 0 && (
            <EmptyState>{t('pricing.noGroupsFound')}</EmptyState>
          )}

          {filtered != null && filtered.length > 0 && (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('pricing.groupName')}</TableHead>
                    <TableHead>{t('common.description')}</TableHead>
                    <TableHead>{t('common.default')}</TableHead>
                    <TableHead>{t('common.created')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((group) => (
                    <TableRow
                      key={group.id}
                      data-testid={`pricing-group-row-${group.id}`}
                      className="cursor-pointer"
                      onClick={() => {
                        void navigate(`/pricing/${group.id}`);
                      }}
                    >
                      <TableCell className="font-medium text-link" data-testid="row-click-target">
                        <span className="block max-w-xs truncate" title={group.name}>
                          {group.name}
                        </span>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        <span
                          className="block max-w-md truncate"
                          title={group.description ?? undefined}
                        >
                          {group.description ?? '-'}
                        </span>
                      </TableCell>
                      <TableCell>
                        {group.isDefault && <Badge variant="default">{t('common.default')}</Badge>}
                      </TableCell>
                      <TableCell>{formatDateTime(group.createdAt, timezone)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
