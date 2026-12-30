// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { stateText } from '@/lib/state-text';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { SearchInput } from '@/components/search-input';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { CreateButton } from '@/components/create-button';
import { PushButton } from '@/components/push-button';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Pagination } from '@/components/ui/pagination';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { stateTexts } from '@/lib/sort-texts';
import { CancelButton } from '@/components/cancel-button';
import { getErrorMessage } from '@/lib/error-message';
import { api } from '@/lib/api';
import { useToast } from '@/components/ui/toast';
import { formatDateTime } from '@/lib/timezone';
import { Checkbox } from '@/components/ui/checkbox';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { Label } from '@/components/ui/label';
import { useListPage } from '@/hooks/use-list-page';

interface LocalAuthEntry {
  id: number;
  stationId: string;
  driverTokenId: string | null;
  idToken: string;
  tokenType: string;
  authStatus: string;
  addedAt: string;
  pushedAt: string | null;
  createdAt: string;
  updatedAt: string;
  driverName: string | null;
}

interface VersionInfo {
  localVersion: number;
  lastSyncAt: string | null;
  lastModifiedAt: string | null;
  entries: LocalAuthEntry[];
  total: number;
}

interface AvailableToken {
  id: string;
  idToken: string;
  tokenType: string;
  driverName: string | null;
}

interface StationLocalAuthListProps {
  stationId: string;
  isOnline: boolean;
  timezone: string;
}

/** The sort keys of `GET /v1/stations/:stationId/local-auth-list` (`localAuthEntryListSort in the API`). */
export const LOCAL_AUTH_ENTRY_SORT_KEYS = [
  'idToken',
  'tokenType',
  'driver',
  'authStatus',
  'addedAt',
] as const;
export type LocalAuthEntrySortKey = (typeof LOCAL_AUTH_ENTRY_SORT_KEYS)[number];

export function StationLocalAuthList({
  stationId,
  isOnline,
  timezone,
}: StationLocalAuthListProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const [addOpen, setAddOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<LocalAuthEntry | null>(null);
  const [pushConfirmOpen, setPushConfirmOpen] = useState(false);
  const [tokenSearch, setTokenSearch] = useState('');
  const [selectedTokenIds, setSelectedTokenIds] = useState<Set<string>>(new Set());

  const entriesListSort = useListSort(LOCAL_AUTH_ENTRY_SORT_KEYS, {
    tokenType: null,
    authStatus: stateTexts(t, ['Accepted', 'Blocked', 'Expired']),
  });
  // A new sort starts again at page 1.
  const entriesSort: ListSort<LocalAuthEntrySortKey> = {
    ...entriesListSort,
    toggle: (key) => {
      setPage(1);
      entriesListSort.toggle(key);
    },
  };
  const entriesSortQuery = new URLSearchParams(entriesListSort.params).toString();

  const {
    data: listData,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['local-auth-list', stationId, page, limit, entriesListSort.params],
    queryFn: () =>
      api.get<VersionInfo>(
        `/v1/stations/${stationId}/local-auth-list?page=${String(page)}&limit=${String(limit)}${entriesSortQuery === '' ? '' : `&${entriesSortQuery}`}`,
      ),
  });

  const entries = listData?.entries ?? [];
  const totalPages = pageCount(listData?.total ?? 0);
  const localVersion = listData?.localVersion ?? 0;
  const lastSyncAt = listData?.lastSyncAt ?? null;
  const lastModifiedAt = listData?.lastModifiedAt ?? null;
  const hasUnpushedChanges =
    lastModifiedAt != null &&
    (lastSyncAt == null || new Date(lastModifiedAt) > new Date(lastSyncAt));

  const { data: availableTokensData } = useQuery({
    queryKey: ['local-auth-available-tokens', stationId, tokenSearch],
    queryFn: () =>
      api.get<{ data: AvailableToken[]; total: number }>(
        `/v1/stations/${stationId}/local-auth-list/available-tokens${tokenSearch !== '' ? `?search=${encodeURIComponent(tokenSearch)}` : ''}`,
      ),
    enabled: addOpen,
  });

  const availableTokens = availableTokensData?.data ?? [];
  const availableTotal = availableTokensData?.total ?? 0;

  const pushMutation = useMutation({
    mutationFn: () =>
      api.post<{ status: string; entriesCount: number; version: number }>(
        `/v1/stations/${stationId}/local-auth-list/push`,
        {},
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['local-auth-list', stationId] });
      setPushConfirmOpen(false);
      toast({ title: t('stations.syncSuccess'), variant: 'success' });
    },
    onError: (err: unknown) => {
      setPushConfirmOpen(false);
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
  });

  const addMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (tokenIds: string[]) =>
      api.post<{ status: string; count: number }>(`/v1/stations/${stationId}/local-auth-list/add`, {
        tokenIds,
      }),
    onSuccess: ({ count }, tokenIds) => {
      if (count < tokenIds.length) {
        toast({
          title: t('stations.tokensNotAdded', {
            skipped: tokenIds.length - count,
            total: tokenIds.length,
          }),
          variant: 'warning',
        });
      }
      setAddOpen(false);
      setSelectedTokenIds(new Set());
      setTokenSearch('');
    },
    // Also after a refusal: the tokens or the list have changed since the dialog opened.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['local-auth-list', stationId] });
      void queryClient.invalidateQueries({
        queryKey: ['local-auth-available-tokens', stationId],
      });
    },
  });

  const removeMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (entryIds: number[]) =>
      api.post<{ status: string; count: number }>(
        `/v1/stations/${stationId}/local-auth-list/remove`,
        { entryIds },
      ),
    // Also after a refusal: the entry may be gone already.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['local-auth-list', stationId] });
      setRemoveTarget(null);
    },
  });

  function toggleToken(tokenId: string): void {
    setSelectedTokenIds((prev) => {
      const next = new Set(prev);
      if (next.has(tokenId)) {
        next.delete(tokenId);
      } else {
        next.add(tokenId);
      }
      return next;
    });
  }

  return (
    <>
      <TabPanel
        title={t('stations.localAuthList')}
        actions={
          <div className="flex flex-wrap gap-2">
            <PushButton
              access="stations:write"
              label={t('stations.pushToStation')}
              pending={pushMutation.isPending}
              disabled={!isOnline || pushMutation.isPending}
              onClick={() => {
                setPushConfirmOpen(true);
              }}
            />
            <CreateButton
              access="stations:write"
              label={t('stations.addTokens')}
              variant="outline"
              onClick={() => {
                setSelectedTokenIds(new Set());
                setTokenSearch('');
                setAddOpen(true);
              }}
            />
          </div>
        }
      >
        {/* Unpushed changes banner */}
        {hasUnpushedChanges && (
          <Alert variant="warning" className="mb-4">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{t('stations.unpushedChanges')}</AlertDescription>
          </Alert>
        )}

        {/* Version info bar */}
        <DescriptionList layout="bar" className="mb-4 gap-x-4">
          <DescriptionItem label={t('stations.csmsVersion')}>
            {String(localVersion)}
          </DescriptionItem>
          <DescriptionItem label={t('stations.lastSync')}>
            {lastSyncAt != null ? formatDateTime(lastSyncAt, timezone) : '-'}
          </DescriptionItem>
        </DescriptionList>

        {/* Entries table */}
        {isLoading ? (
          <LoadingState />
        ) : isError ? (
          <ErrorState
            onRetry={() => {
              void refetch();
            }}
          />
        ) : entries.length === 0 ? (
          <EmptyState>{t('stations.noLocalAuthEntries')}</EmptyState>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <SortableTableHead sortKey="idToken" sort={entriesSort}>
                      {t('stations.tokenColumn')}
                    </SortableTableHead>
                    <SortableTableHead sortKey="tokenType" sort={entriesSort}>
                      {t('stations.typeColumn')}
                    </SortableTableHead>
                    <SortableTableHead sortKey="driver" sort={entriesSort}>
                      {t('stations.driverColumn')}
                    </SortableTableHead>
                    <SortableTableHead sortKey="authStatus" sort={entriesSort}>
                      {t('stations.authStatusColumn')}
                    </SortableTableHead>
                    <SortableTableHead sortKey="addedAt" sort={entriesSort}>
                      {t('stations.addedAtColumn')}
                    </SortableTableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entries.map((entry) => (
                    <TableRow key={entry.id}>
                      <TableCell>{entry.idToken}</TableCell>
                      <TableCell>{entry.tokenType}</TableCell>
                      <TableCell>{entry.driverName ?? '-'}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <Badge variant={entry.authStatus === 'Accepted' ? 'default' : 'outline'}>
                            {stateText(t, entry.authStatus)}
                          </Badge>
                          {entry.pushedAt == null && (
                            <Badge variant="warning">{t('stations.pending')}</Badge>
                          )}
                          {entry.driverTokenId == null && (
                            // Backing driver_tokens row was deleted; FK is
                            // SET NULL. The push reconciler drops these on the
                            // next Send Local List, but operators need to see
                            // them before that.
                            <Badge variant="destructive">{t('stations.tokenDeleted')}</Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>{formatDateTime(entry.addedAt, timezone)}</TableCell>
                      <TableCell>
                        <RemoveIconButton
                          access="stations:write"
                          title={t('stations.removeEntry')}
                          disabled={removeMutation.isPending}
                          onClick={() => {
                            setRemoveTarget(entry);
                          }}
                        />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="mt-4">
              <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
            </div>
          </>
        )}
      </TabPanel>

      {/* Push Confirm Dialog */}
      <ConfirmDialog
        open={pushConfirmOpen}
        onOpenChange={setPushConfirmOpen}
        title={t('stations.pushToStation')}
        description={t('stations.confirmPushToStation')}
        confirmLabel={t('stations.pushToStation')}
        variant="default"
        onConfirm={() => {
          pushMutation.mutate();
        }}
      >
        {localVersion === 0 && (
          <Alert variant="warning">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{t('stations.pushVersionZeroWarning')}</AlertDescription>
          </Alert>
        )}
      </ConfirmDialog>

      {/* Remove Confirm Dialog */}
      <ConfirmDialog
        open={removeTarget != null}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
        title={t('stations.removeEntry')}
        description={t('stations.confirmRemoveEntry')}
        confirmLabel={t('stations.removeEntry')}
        isPending={removeMutation.isPending}
        onConfirm={() => {
          if (removeTarget != null) removeMutation.mutate([removeTarget.id]);
          return false;
        }}
      />

      {/* Add Tokens Dialog */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('stations.addTokens')}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4">
            <p className="text-sm text-muted-foreground">{t('stations.localAuthPrepaidHint')}</p>
            <SearchInput
              value={tokenSearch}
              onDebouncedChange={setTokenSearch}
              placeholder={t('stations.searchTokens')}
              className="w-full"
            />
            <div className="max-h-[300px] overflow-y-auto border rounded-md">
              {availableTokens.length === 0 ? (
                <p className="text-sm text-muted-foreground p-4">
                  {t(tokenSearch !== '' ? 'common.noSearchMatches' : 'stations.noAvailableTokens')}
                </p>
              ) : (
                availableTokens.map((token) => (
                  <Label
                    key={token.id}
                    className="font-normal leading-5 flex items-center gap-3 px-4 py-2 hover:bg-accent cursor-pointer border-b last:border-b-0"
                  >
                    <Checkbox
                      checked={selectedTokenIds.has(token.id)}
                      onChange={() => {
                        toggleToken(token.id);
                      }}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm truncate">{token.idToken}</div>
                      <div className="text-xs text-muted-foreground">
                        {token.tokenType}
                        {token.driverName != null ? ` - ${token.driverName}` : ''}
                      </div>
                    </div>
                  </Label>
                ))
              )}
            </div>
            {availableTotal > availableTokens.length && (
              <p className="text-xs text-muted-foreground">
                {t('stations.moreTokensHint', {
                  shown: availableTokens.length,
                  total: availableTotal,
                })}
              </p>
            )}
            {selectedTokenIds.size > 0 && (
              <p className="text-xs text-muted-foreground">
                {t('stations.selectedCount', { count: selectedTokenIds.size })}
              </p>
            )}
          </div>
          <DialogFooter>
            <CancelButton
              onClick={() => {
                setAddOpen(false);
              }}
            />
            <CreateButton
              access="stations:write"
              label={t('stations.addTokens')}
              pending={addMutation.isPending}
              disabled={selectedTokenIds.size === 0 || addMutation.isPending}
              onClick={() => {
                addMutation.mutate(Array.from(selectedTokenIds));
              }}
            />
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
