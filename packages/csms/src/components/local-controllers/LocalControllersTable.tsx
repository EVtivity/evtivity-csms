// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useCanOpenPath } from '@/navigation/route-access';
import { EntityLink } from '@/components/entity-link';
import { Badge } from '@/components/ui/badge';
import { StatusDot } from '@/components/ui/status-dot';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import type { ListSort } from '@/hooks/use-list-sort';
import type { LocalController, LocalControllerSortKey } from './local-controller-types';

interface LocalControllersTableProps {
  controllers: LocalController[] | undefined;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  sort?: ListSort<LocalControllerSortKey> | undefined;
}

const COLUMN_COUNT = 6;

/** The local controller list; a row opens the controller page. */
export function LocalControllersTable({
  controllers,
  isLoading,
  isError,
  onRetry,
  sort,
}: LocalControllersTableProps): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const na = t('common.na');

  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <SortableTableHead sortKey="stationId" sort={sort}>
              {t('localControllers.columns.identity')}
            </SortableTableHead>
            <SortableTableHead sortKey="site" sort={sort}>
              {t('localControllers.columns.site')}
            </SortableTableHead>
            <SortableTableHead sortKey="dnsName" sort={sort}>
              {t('localControllers.columns.dnsName')}
            </SortableTableHead>
            <SortableTableHead sortKey="online" sort={sort}>
              {t('localControllers.columns.status')}
            </SortableTableHead>
            <SortableTableHead sortKey="firmwareVersion" sort={sort}>
              {t('localControllers.columns.version')}
            </SortableTableHead>
            <TableHead>{t('localControllers.columns.members')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && (
            <TableStateRow colSpan={COLUMN_COUNT}>
              <LoadingState />
            </TableStateRow>
          )}
          {isError && !isLoading && (
            <TableStateRow colSpan={COLUMN_COUNT}>
              <ErrorState onRetry={onRetry} />
            </TableStateRow>
          )}
          {!isLoading && !isError && controllers?.length === 0 && (
            <TableStateRow colSpan={COLUMN_COUNT}>
              <EmptyState>{t('localControllers.noControllers')}</EmptyState>
            </TableStateRow>
          )}
          {controllers?.map((lc) => {
            const path = `/local-controllers/${lc.id}`;
            return (
              <TableRow
                key={lc.id}
                className={canOpen(path) ? 'cursor-pointer' : undefined}
                onClick={
                  canOpen(path)
                    ? () => {
                        void navigate(path);
                      }
                    : undefined
                }
              >
                <TableCell className="font-medium text-link" data-testid="row-click-target">
                  {lc.stationId}
                </TableCell>
                <TableCell className="min-w-32 whitespace-normal">
                  <EntityLink
                    to={`/sites/${lc.siteId}`}
                    className="text-link hover:underline"
                    onClick={(e) => {
                      e.stopPropagation();
                    }}
                  >
                    {lc.siteName ?? t('common.unnamedSite')}
                  </EntityLink>
                </TableCell>
                <TableCell className="whitespace-nowrap">{lc.dnsName}</TableCell>
                <TableCell className="whitespace-nowrap">
                  <span className="flex items-center gap-2">
                    <StatusDot
                      tone={lc.isOnline ? 'success' : 'muted'}
                      ping={lc.isOnline}
                      size="md"
                    />
                    {lc.isOnline ? t('localControllers.online') : t('localControllers.offline')}
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <span className="flex items-center gap-2">
                    {lc.firmwareVersion ?? na}
                    {lc.firmwareVersion != null && !lc.versionCompatible && (
                      <Badge variant="destructive">
                        {t('localControllers.versionUnsupported')}
                      </Badge>
                    )}
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap">{lc.memberCount}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
