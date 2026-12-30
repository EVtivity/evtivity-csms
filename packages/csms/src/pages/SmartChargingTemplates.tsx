// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ListPageHeader } from '@/components/ui/list-page-header';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useListSort } from '@/hooks/use-list-sort';
import { textsAt } from '@/lib/sort-texts';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useNavigate } from 'react-router';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { CreateButton } from '@/components/create-button';
import { Badge } from '@/components/ui/badge';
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
import { formatDateTime } from '@/lib/timezone';
import { useUserTimezone } from '@/lib/timezone';
import { LoadingLogo } from '@/components/loading-logo';
import { EmptyState, ErrorState } from '@/components/ui/content-state';
import { useListPage } from '@/hooks/use-list-page';

/** The sort keys of `GET /v1/smart-charging/templates` (the API list sort definition in `lib/sorts/`). */
const SMART_CHARGING_TEMPLATE_SORT_KEYS = [
  'name',
  'description',
  'profilePurpose',
  'profileKind',
  'chargingRateUnit',
  'ocppVersion',
  'createdAt',
] as const;

interface SmartChargingTemplate {
  id: string;
  name: string;
  description: string | null;
  profilePurpose: string;
  profileKind: string;
  chargingRateUnit: string;
  ocppVersion: string;
  createdAt: string;
  matchingStationsCount: number;
}

export function SmartChargingTemplates({
  embedded,
}: { embedded?: boolean } = {}): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useUserTimezone();
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const listSort = useListSort(SMART_CHARGING_TEMPLATE_SORT_KEYS, {
    profilePurpose: textsAt(t, 'smartCharging.purposes'),
    profileKind: textsAt(t, 'smartCharging.kinds'),
  });
  // A new sort starts again at page 1.
  const sort = {
    ...listSort,
    toggle: (key: (typeof SMART_CHARGING_TEMPLATE_SORT_KEYS)[number]) => {
      setPage(1);
      listSort.toggle(key);
    },
  };
  const sortQuery = new URLSearchParams(listSort.params).toString();

  const { data, isLoading, isLoadingError, refetch } = useQuery({
    queryKey: ['smart-charging-templates', page, limit, listSort.params],
    queryFn: () =>
      api.get<{ data: SmartChargingTemplate[]; total: number }>(
        `/v1/smart-charging/templates?page=${String(page)}&limit=${String(limit)}${sortQuery ? `&${sortQuery}` : ''}`,
      ),
  });

  const totalPages = pageCount(data?.total ?? 0);

  const createBtn = (
    <CreateButton
      access="smartCharging:write"
      label={t('smartCharging.createTemplate')}
      onClick={() => {
        void navigate('/smart-charging/new');
      }}
    />
  );

  const content = (
    <>
      {!embedded && (
        <div className="mb-4">
          <ListPageHeader title={t('smartCharging.title')} actions={createBtn} />
        </div>
      )}

      <Card>
        {embedded && (
          <CardHeader
            variant="actions"
            title={t('smartCharging.title')}
            description={t('smartCharging.subtitle')}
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
            <EmptyState>{t('smartCharging.noTemplates')}</EmptyState>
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
                      <SortableTableHead sortKey="profilePurpose" sort={sort}>
                        {t('smartCharging.profilePurpose')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="profileKind" sort={sort}>
                        {t('smartCharging.profileKind')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="chargingRateUnit" sort={sort}>
                        {t('smartCharging.chargingRateUnit')}
                      </SortableTableHead>
                      <SortableTableHead sortKey="ocppVersion" sort={sort}>
                        {t('smartCharging.ocppVersion')}
                      </SortableTableHead>
                      <TableHead className="text-right">
                        {t('smartCharging.matchingStations')}
                      </TableHead>
                      <SortableTableHead sortKey="createdAt" sort={sort}>
                        {t('common.created')}
                      </SortableTableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.data.map((template) => (
                      <TableRow
                        key={template.id}
                        className="cursor-pointer hover:bg-muted/50"
                        data-testid={`smart-charging-template-row-${template.id}`}
                        onClick={() => {
                          void navigate(`/smart-charging/${template.id}`);
                        }}
                      >
                        <TableCell className="font-medium" data-testid="row-click-target">
                          {template.name}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground max-w-xs truncate">
                          {template.description ?? ''}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">
                            {t(`smartCharging.purposes.${template.profilePurpose}`, {
                              defaultValue: template.profilePurpose,
                            })}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs">
                          {t(`smartCharging.kinds.${template.profileKind}`, {
                            defaultValue: template.profileKind,
                          })}
                        </TableCell>
                        <TableCell className="text-xs">{template.chargingRateUnit}</TableCell>
                        <TableCell className="text-xs">OCPP {template.ocppVersion}</TableCell>
                        <TableCell className="text-right text-xs">
                          {template.matchingStationsCount}
                        </TableCell>
                        <TableCell className="text-xs">
                          {formatDateTime(template.createdAt, timezone)}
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
    </>
  );

  if (embedded) return content;

  return <div className="space-y-6">{content}</div>;
}
