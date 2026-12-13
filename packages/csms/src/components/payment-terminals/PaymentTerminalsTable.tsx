// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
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
import { formatDateTime } from '@/lib/timezone';
import { terminalName, terminalProviderName, type PaymentTerminal } from './payment-terminal-types';
import { StatusDot } from '@/components/ui/status-dot';

/** The device status: a green dot while online, a gray one while offline, a dash when unknown. */
export function TerminalOnlineStatus({
  terminal,
  timezone,
}: {
  terminal: Pick<PaymentTerminal, 'online' | 'lastSeenAt'>;
  timezone: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  if (terminal.online == null) {
    return <span className="text-muted-foreground">{t('paymentTerminals.onlineUnknown')}</span>;
  }
  return (
    <span className="flex flex-col gap-0.5">
      <span className="flex items-center gap-2">
        <StatusDot tone={terminal.online ? 'success' : 'muted'} ping={terminal.online} size="md" />
        {terminal.online ? t('paymentTerminals.online') : t('paymentTerminals.offline')}
      </span>
      {terminal.lastSeenAt != null && (
        <span className="text-xs text-muted-foreground">
          {t('paymentTerminals.lastSeen', { time: formatDateTime(terminal.lastSeenAt, timezone) })}
        </span>
      )}
    </span>
  );
}

/** The sort keys of `GET /v1/payment-terminals` (`paymentTerminalListSort` in the API). */
export const PAYMENT_TERMINAL_SORT_KEYS = [
  'name',
  'model',
  'site',
  'station',
  'provider',
  'status',
  'online',
] as const;

export type PaymentTerminalSortKey = (typeof PAYMENT_TERMINAL_SORT_KEYS)[number];

interface PaymentTerminalsTableProps {
  terminals: PaymentTerminal[] | undefined;
  timezone: string;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  /** The list's sort; without it the headers do not sort. */
  sort?: ListSort<PaymentTerminalSortKey> | undefined;
}

const COLUMN_COUNT = 8;

/** The payment terminal list; a row opens the terminal page. */
export function PaymentTerminalsTable({
  terminals,
  timezone,
  isLoading,
  isError,
  onRetry,
  sort,
}: PaymentTerminalsTableProps): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const na = t('common.na');

  return (
    <div className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <SortableTableHead sortKey="name" sort={sort}>
              {t('paymentTerminals.columns.label')}
            </SortableTableHead>
            <SortableTableHead sortKey="model" sort={sort}>
              {t('paymentTerminals.columns.model')}
            </SortableTableHead>
            <SortableTableHead sortKey="site" sort={sort}>
              {t('paymentTerminals.columns.site')}
            </SortableTableHead>
            <SortableTableHead sortKey="station" sort={sort}>
              {t('paymentTerminals.columns.station')}
            </SortableTableHead>
            <SortableTableHead sortKey="provider" sort={sort}>
              {t('paymentTerminals.columns.provider')}
            </SortableTableHead>
            <SortableTableHead sortKey="status" sort={sort}>
              {t('paymentTerminals.columns.status')}
            </SortableTableHead>
            <SortableTableHead sortKey="online" sort={sort}>
              {t('paymentTerminals.columns.online')}
            </SortableTableHead>
            <TableHead>{t('paymentTerminals.columns.sim')}</TableHead>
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
          {!isLoading && !isError && terminals?.length === 0 && (
            <TableStateRow colSpan={COLUMN_COUNT}>
              <EmptyState>{t('paymentTerminals.noTerminals')}</EmptyState>
            </TableStateRow>
          )}
          {terminals?.map((terminal) => (
            <TableRow
              key={terminal.id}
              className={
                canOpen(`/payment-terminals/${terminal.id}`) ? 'cursor-pointer' : undefined
              }
              data-testid={`payment-terminal-row-${terminal.id}`}
              onClick={
                canOpen(`/payment-terminals/${terminal.id}`)
                  ? () => {
                      void navigate(`/payment-terminals/${terminal.id}`);
                    }
                  : undefined
              }
            >
              <TableCell
                className="max-w-48 truncate font-medium text-link"
                data-testid="row-click-target"
                title={terminalName(terminal, t)}
              >
                {terminalName(terminal, t)}
              </TableCell>
              {/* The serial number sits under the model, as the connector under the
                  station, so the eight columns fit a desktop page. */}
              <TableCell>
                <span className="flex flex-col">
                  <span>{terminal.model ?? na}</span>
                  {terminal.serialNumber != null && (
                    <span className="text-xs text-muted-foreground">{terminal.serialNumber}</span>
                  )}
                </span>
              </TableCell>
              <TableCell className="min-w-32 whitespace-normal">
                {terminal.siteId != null ? (
                  <EntityLink
                    to={`/sites/${terminal.siteId}`}
                    className="text-link hover:underline"
                    onClick={(e) => {
                      e.stopPropagation();
                    }}
                  >
                    {terminal.siteName ?? t('common.unnamedSite')}
                  </EntityLink>
                ) : (
                  na
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {terminal.stationId != null ? (
                  <span className="flex flex-col">
                    <EntityLink
                      to={`/stations/${terminal.stationId}`}
                      className="text-link hover:underline"
                      onClick={(e) => {
                        e.stopPropagation();
                      }}
                    >
                      {terminal.stationOcppId ?? t('common.unnamedStation')}
                    </EntityLink>
                    <span className="text-xs text-muted-foreground">
                      {terminal.evseNumber != null
                        ? t('paymentTerminals.connector', { number: terminal.evseNumber })
                        : t('paymentTerminals.wholeStation')}
                    </span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">{t('paymentTerminals.notPaired')}</span>
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {terminalProviderName(t, terminal.provider)}
              </TableCell>
              <TableCell>
                <Badge variant={terminal.status === 'active' ? 'success' : 'secondary'}>
                  {t(`paymentTerminals.status.${terminal.status}`)}
                </Badge>
              </TableCell>
              {/* The last seen time wraps under the status instead of widening the table. */}
              <TableCell className="min-w-36 whitespace-normal">
                <TerminalOnlineStatus terminal={terminal} timezone={timezone} />
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {terminal.simAttached ? t('paymentTerminals.simAttached') : t('common.no')}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
