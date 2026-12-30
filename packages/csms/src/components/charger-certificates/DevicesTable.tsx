// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { ListSort } from '@/hooks/use-list-sort';
import type { ColumnVisibility } from '@/lib/column-visibility';
import { formatDate, useUserTimezone } from '@/lib/timezone';
import { useCanOpenPath } from '@/navigation/route-access';
import {
  DEVICE_COLUMNS,
  HEALTH_BADGE,
  devicePath,
  nextRenewalText,
  type CertificateDevice,
  type DeviceSortKey,
} from './devices';

/** The chargers chosen for a batch. */
export interface DeviceSelection {
  has: (id: string) => boolean;
  select: (devices: CertificateDevice[], on: boolean) => void;
}

/** A Local Controller renews by itself, and nothing can be installed on a charger without the functions. */
const selectable = (device: CertificateDevice): boolean =>
  device.type === 'charger' &&
  device.installation == null &&
  !(device.status === 'none' && device.notSupported != null);

export function DevicesTable({
  devices,
  isLoading,
  isError,
  onRetry,
  visibility,
  sort,
  selection,
}: {
  devices: CertificateDevice[] | undefined;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  visibility: ColumnVisibility;
  sort: ListSort<DeviceSortKey>;
  /** Absent for a user who may not install: then there is no checkbox column. */
  selection?: DeviceSelection;
}): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const visible = (key: string): boolean => visibility[key] !== false;
  const columns =
    DEVICE_COLUMNS.filter((column) => visible(column.key)).length + (selection == null ? 0 : 1);
  const onPage = devices?.filter(selectable) ?? [];
  const chosen = onPage.filter((device) => selection?.has(device.id)).length;
  const none = <span className="text-muted-foreground">{t('chargerCertificates.next.none')}</span>;

  return (
    <Table>
      <TableHeader>
        <TableRow>
          {selection != null && (
            <TableHead className="w-10 pr-0">
              <Checkbox
                aria-label={t('chargerCertificates.selectPage')}
                checked={onPage.length > 0 && chosen === onPage.length}
                indeterminate={chosen > 0 && chosen < onPage.length}
                disabled={onPage.length === 0}
                onChange={(e) => {
                  selection.select(onPage, e.target.checked);
                }}
              />
            </TableHead>
          )}
          <SortableTableHead sortKey="name" sort={sort}>
            {t('chargerCertificates.columns.name')}
          </SortableTableHead>
          {visible('type') && (
            <SortableTableHead sortKey="type" sort={sort}>
              {t('chargerCertificates.columns.type')}
            </SortableTableHead>
          )}
          {visible('site') && (
            <SortableTableHead sortKey="site" sort={sort}>
              {t('chargerCertificates.columns.site')}
            </SortableTableHead>
          )}
          {visible('status') && (
            <SortableTableHead sortKey="status" sort={sort}>
              {t('common.status')}
            </SortableTableHead>
          )}
          {visible('expires') && (
            <SortableTableHead sortKey="expires" sort={sort}>
              {t('chargerCertificates.columns.expires')}
            </SortableTableHead>
          )}
          {visible('lastRenewal') && (
            <SortableTableHead sortKey="lastRenewal" sort={sort}>
              {t('chargerCertificates.columns.lastRenewal')}
            </SortableTableHead>
          )}
          {visible('nextRenewal') && (
            <TableHead>{t('chargerCertificates.columns.nextRenewal')}</TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {isLoading && (
          <TableStateRow colSpan={columns}>
            <LoadingState />
          </TableStateRow>
        )}
        {isError && !isLoading && (
          <TableStateRow colSpan={columns}>
            <ErrorState onRetry={onRetry} />
          </TableStateRow>
        )}
        {devices?.length === 0 && (
          <TableStateRow colSpan={columns}>
            <EmptyState>{t('chargerCertificates.noDevices')}</EmptyState>
          </TableStateRow>
        )}
        {devices?.map((device) => {
          const path = devicePath(device);
          const opens = canOpen(path);
          return (
            <TableRow
              key={device.id}
              data-testid={`device-${device.id}`}
              className={opens ? 'cursor-pointer' : undefined}
              onClick={
                opens
                  ? () => {
                      void navigate(path);
                    }
                  : undefined
              }
            >
              {selection != null && (
                <TableCell
                  className="w-10 pr-0"
                  onClick={(e) => {
                    e.stopPropagation();
                  }}
                >
                  <Checkbox
                    aria-label={t('chargerCertificates.selectDevice', { name: device.name })}
                    checked={selection.has(device.id)}
                    disabled={!selectable(device)}
                    onChange={(e) => {
                      selection.select([device], e.target.checked);
                    }}
                  />
                </TableCell>
              )}
              <TableCell
                className={opens ? 'font-medium text-link' : 'font-medium'}
                data-testid="row-click-target"
              >
                {device.name}
              </TableCell>
              {visible('type') && (
                <TableCell>{t(`chargerCertificates.type.${device.type}`)}</TableCell>
              )}
              {visible('site') && <TableCell>{device.siteName ?? none}</TableCell>}
              {visible('status') && (
                <TableCell>
                  <span className="flex flex-wrap gap-1.5">
                    <Badge variant={HEALTH_BADGE[device.status]}>
                      {t(`chargerCertificates.health.${device.status}`)}
                    </Badge>
                    {device.installation === 'waiting' && (
                      <Badge variant="outline">{t('chargerCertificates.waitingToStart')}</Badge>
                    )}
                    {device.installation === 'running' && (
                      <Badge variant="info">{t('chargerCertificates.installing')}</Badge>
                    )}
                    {device.installation === 'not_back' && (
                      <Badge variant="destructive">
                        {t('chargerCertificates.run.notBackBadge')}
                      </Badge>
                    )}
                    {device.status === 'none' && device.notSupported != null && (
                      <Badge variant="outline">{t('chargerCertificates.notSupportedBadge')}</Badge>
                    )}
                    {device.mayStillSwitchUntil != null && (
                      <Badge variant="warning">
                        {t('chargerCertificates.mayStillSwitch', {
                          date: formatDate(device.mayStillSwitchUntil, timezone),
                        })}
                      </Badge>
                    )}
                  </span>
                </TableCell>
              )}
              {visible('expires') && (
                <TableCell className="whitespace-nowrap">
                  {device.validTo == null ? none : formatDate(device.validTo, timezone)}
                </TableCell>
              )}
              {visible('lastRenewal') && (
                <TableCell className="whitespace-nowrap">
                  {device.renewedAt == null ? (
                    <span className="text-muted-foreground">
                      {t('chargerCertificates.next.never')}
                    </span>
                  ) : (
                    formatDate(device.renewedAt, timezone)
                  )}
                </TableCell>
              )}
              {visible('nextRenewal') && (
                <TableCell
                  className={
                    device.nextRenewal.kind === 'date' ? undefined : 'text-muted-foreground'
                  }
                >
                  {device.status === 'none' && device.notSupported != null
                    ? t(`chargerCertificates.notSupported.${device.notSupported}`)
                    : nextRenewalText(device, t, timezone)}
                  {device.failedRenewals > 0 && (
                    <span className="block text-xs text-muted-foreground">
                      {t('chargerCertificates.failedTries', { count: device.failedRenewals })}
                    </span>
                  )}
                </TableCell>
              )}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
