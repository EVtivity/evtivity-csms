// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { ButtonSpinner } from '@/components/ui/button-spinner';
import { Pagination } from '@/components/ui/pagination';
import { ErrorState, LoadingState } from '@/components/ui/content-state';
import { SearchInput } from '@/components/search-input';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import type { PricingGroup } from '@/lib/types';

export interface PricingGroupPickListProps {
  /** The group assigned now: shown highlighted with a Current badge and not selectable. */
  currentGroupId: string | null | undefined;
  /** The group being assigned, which shows a spinner. */
  pendingGroupId: string | null;
  isPending: boolean;
  emptyLabel: string;
  onSelect: (group: PricingGroup) => void;
}

/**
 * The pricing groups on the Assign Pricing Group pages (station, site, driver,
 * fleet), searched and paged on the server.
 */
export function PricingGroupPickList({
  currentGroupId,
  pendingGroupId,
  isPending,
  emptyLabel,
  onSelect,
}: PricingGroupPickListProps): React.JSX.Element {
  const { t } = useTranslation();
  const {
    data: groups,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
    isLoading,
    isError,
    refetch,
  } = usePaginatedQuery<PricingGroup>('pricing-groups', '/v1/pricing-groups');

  const currentReason = t('pricing.currentGroupNotSelectable');

  return (
    <div className="space-y-4">
      <SearchInput
        value={search}
        onDebouncedChange={setSearch}
        placeholder={t('common.search')}
        className="w-full"
      />
      {isLoading ? (
        <LoadingState />
      ) : isError ? (
        <ErrorState onRetry={refetch} />
      ) : groups == null || groups.length === 0 ? (
        <p className="px-3 py-2 text-sm text-muted-foreground">{emptyLabel}</p>
      ) : (
        <div className="space-y-1">
          {groups.map((group) => {
            const isCurrent = currentGroupId != null && group.id === currentGroupId;
            return (
              <button
                key={group.id}
                type="button"
                data-testid={`pricing-group-option-${group.id}`}
                className={cn(
                  'flex w-full items-center gap-2 rounded-sm px-3 py-2 text-left text-sm transition-colors',
                  isCurrent
                    ? 'cursor-not-allowed bg-accent text-accent-foreground'
                    : 'hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50',
                )}
                onClick={() => {
                  if (!isCurrent) onSelect(group);
                }}
                disabled={isCurrent || isPending}
                aria-disabled={isCurrent || isPending}
                aria-current={isCurrent ? 'true' : undefined}
                title={isCurrent ? currentReason : undefined}
              >
                {pendingGroupId === group.id && isPending && <ButtonSpinner />}
                <span className="font-medium">{group.name}</span>
                {group.description != null && (
                  <span className="text-muted-foreground">{group.description}</span>
                )}
                {isCurrent && (
                  <Badge variant="default" className="ml-auto shrink-0">
                    {t('pricing.currentGroup')}
                  </Badge>
                )}
              </button>
            );
          })}
        </div>
      )}
      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
