// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ListPageHeader } from '@/components/ui/list-page-header';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useListSort } from '@/hooks/use-list-sort';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useNavigate } from 'react-router';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { CreateButton } from '@/components/create-button';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { api } from '@/lib/api';
import { useHasAllSiteAccess } from '@/lib/auth';
import { configTemplateManageable, type ConfigTemplateScope } from '@/lib/config-template-access';
import { formatDateTime } from '@/lib/timezone';
import { useUserTimezone } from '@/lib/timezone';
import { LoadingLogo } from '@/components/loading-logo';
import { EmptyState, ErrorState } from '@/components/ui/content-state';
import { useListPage } from '@/hooks/use-list-page';

/** The sort keys of `GET /v1/config-templates` (the API list sort definition in `lib/sorts/`). */
const CONFIG_TEMPLATE_SORT_KEYS = ['name', 'description', 'variableCount', 'createdAt'] as const;

interface ConfigTemplate {
  id: string;
  name: string;
  description: string | null;
  variables: unknown[];
  matchingStationsCount: number;
  createdAt: string;
  stationId: string | null;
  targetFilter: ConfigTemplateScope['targetFilter'];
}

export function ConfigTemplates({ embedded }: { embedded?: boolean } = {}): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();
  // Templates for every site are listed to site users too, but only all-site users delete them.
  const hasAllSiteAccess = useHasAllSiteAccess();
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const listSort = useListSort(CONFIG_TEMPLATE_SORT_KEYS);
  // A new sort starts again at page 1.
  const sort = {
    ...listSort,
    toggle: (key: (typeof CONFIG_TEMPLATE_SORT_KEYS)[number]) => {
      setPage(1);
      listSort.toggle(key);
    },
  };
  const sortQuery = new URLSearchParams(listSort.params).toString();
  const [deleteTarget, setDeleteTarget] = useState<ConfigTemplate | null>(null);

  const { data, isLoading, isLoadingError, refetch } = useQuery({
    queryKey: ['config-templates', page, limit, listSort.params],
    queryFn: () =>
      api.get<{ data: ConfigTemplate[]; total: number }>(
        `/v1/config-templates?page=${String(page)}&limit=${String(limit)}${sortQuery ? `&${sortQuery}` : ''}`,
      ),
  });

  const deleteMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (id: string) => api.delete(`/v1/config-templates/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['config-templates'] });
      setDeleteTarget(null);
    },
  });

  const totalPages = pageCount(data?.total ?? 0);

  const createBtn = (
    <CreateButton
      label={t('common.create')}
      access="settings.stationConfig:write"
      onClick={() => {
        void navigate('/station-configurations/new');
      }}
    />
  );

  const content = (
    <>
      {!embedded && (
        <div className="mb-4">
          <ListPageHeader title={t('nav.configTemplates')} actions={createBtn} />
        </div>
      )}

      <Card>
        {embedded && (
          <CardHeader
            variant="actions"
            title={t('nav.configTemplates')}
            description={t('configTemplates.subtitle')}
            actions={createBtn}
          />
        )}
        <CardContent className={embedded ? '' : 'pt-6'}>
          {isLoading ? (
            <LoadingLogo size="inline" />
          ) : isLoadingError ? (
            <ErrorState
              onRetry={() => {
                void refetch();
              }}
            />
          ) : data == null || data.data.length === 0 ? (
            <EmptyState>{t('configTemplates.noTemplates')}</EmptyState>
          ) : (
            <>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <SortableTableHead sortKey="name" sort={sort}>
                        {t('common.name')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="description" sort={sort}>
                        {t('common.description')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="variableCount" sort={sort}>
                        {t('configTemplates.variableCount')}
                      </SortableTableHead>
                      <TableHead className="text-right">
                        {t('configTemplates.matchingStations')}
                      </TableHead>
                      <SortableTableHead sortKey="createdAt" sort={sort}>
                        {t('common.created')}
                      </SortableTableHead>
                      <TableHead className="w-12" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.data.map((template) => (
                      <TableRow
                        key={template.id}
                        className="cursor-pointer hover:bg-muted/50"
                        data-testid={`config-template-row-${template.id}`}
                        onClick={() => {
                          void navigate(`/station-configurations/${template.id}`);
                        }}
                      >
                        <TableCell className="font-medium" data-testid="row-click-target">
                          {template.name}
                        </TableCell>
                        <TableCell className="text-xs whitespace-normal wrap-break-word max-w-md">
                          {template.description ?? '-'}
                        </TableCell>
                        <TableCell className="text-xs">
                          {Array.isArray(template.variables) ? template.variables.length : 0}
                        </TableCell>
                        <TableCell className="text-right text-xs">
                          {template.matchingStationsCount}
                        </TableCell>
                        <TableCell className="text-xs">
                          {formatDateTime(template.createdAt, timezone)}
                        </TableCell>
                        <TableCell
                          className="text-right"
                          onClick={(e) => {
                            e.stopPropagation();
                          }}
                        >
                          {configTemplateManageable(template, hasAllSiteAccess) && (
                            <RemoveIconButton
                              title={t('common.delete')}
                              access="settings.stationConfig:write"
                              onClick={() => {
                                setDeleteTarget(template);
                              }}
                            />
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
            </>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={deleteTarget != null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={t('configTemplates.confirmDelete')}
        description={t('configTemplates.confirmDeleteDescription')}
        confirmLabel={t('common.delete')}
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          if (deleteTarget != null) {
            deleteMutation.mutate(deleteTarget.id);
          }
          return false;
        }}
      />
    </>
  );

  if (embedded) return content;

  return <div className="space-y-6">{content}</div>;
}
