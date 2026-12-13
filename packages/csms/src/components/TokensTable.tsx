// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import { TokenStatusBadge } from '@/components/token/TokenStatusBadge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import type { ListSort } from '@/hooks/use-list-sort';
import { formatDate } from '@/lib/timezone';
import type { ColumnMeta, ColumnVisibility } from '@/lib/column-visibility';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';

export const TOKENS_COLUMNS: ColumnMeta[] = [
  {
    key: 'token',
    label: 'tokens.token',
    defaultVisible: true,
    defaultVisibleMobile: true,
    alwaysVisible: true,
  },
  { key: 'label', label: 'tokens.label', defaultVisible: true, defaultVisibleMobile: true },
  { key: 'driver', label: 'tokens.driver', defaultVisible: true, defaultVisibleMobile: true },
  { key: 'fleet', label: 'tokens.fleet', defaultVisible: true, defaultVisibleMobile: false },
  { key: 'type', label: 'tokens.type', defaultVisible: true, defaultVisibleMobile: false },
  {
    key: 'status',
    label: 'common.status',
    defaultVisible: true,
    defaultVisibleMobile: true,
    alwaysVisible: true,
  },
  {
    key: 'expiresAt',
    label: 'tokens.expiresAt',
    defaultVisible: true,
    defaultVisibleMobile: false,
  },
  { key: 'created', label: 'common.created', defaultVisible: true, defaultVisibleMobile: false },
];

/** The sort keys of `GET /v1/tokens` (`tokenListSort` in the API token service). */
export const TOKEN_SORT_KEYS = [
  'idToken',
  'label',
  'driver',
  'tokenType',
  'status',
  'expiresAt',
  'createdAt',
] as const;
export type TokenSortKey = (typeof TOKEN_SORT_KEYS)[number];

export interface Token {
  id: string;
  driverId?: string | null;
  idToken: string;
  tokenType: string;
  label?: string | null;
  isActive: boolean;
  expiresAt?: string | null;
  revokedAt?: string | null;
  revokedReason?: string | null;
  createdAt: string;
  driverFirstName?: string | null;
  driverLastName?: string | null;
  /** The fleet that owns the card, null for a driver's own card. */
  fleetId?: string | null;
  fleetName?: string | null;
}

interface TokensTableProps {
  tokens: Token[] | undefined;
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  timezone: string;
  isLoading?: boolean;
  isError?: boolean;
  onRetry?: (() => void) | undefined;
  showDriver?: boolean;
  emptyMessage?: string;
  visibility?: ColumnVisibility;
  /** The list's sort; without it the headers do not sort. */
  sort?: ListSort<TokenSortKey> | undefined;
  /** The Fleet column (the fleet that owns a card). */
  showFleet?: boolean;
}

export function TokensTable({
  tokens,
  timezone,
  isLoading,
  isError = false,
  onRetry,
  showDriver = true,
  emptyMessage,
  visibility,
  sort,
  showFleet = true,
}: TokensTableProps): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const isVisible = (key: string): boolean => visibility == null || visibility[key] !== false;
  const colSpan = TOKENS_COLUMNS.filter(
    (c) =>
      (c.key !== 'driver' || showDriver) && (c.key !== 'fleet' || showFleet) && isVisible(c.key),
  ).length;

  return (
    <>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              {isVisible('token') && (
                <SortableTableHead sortKey="idToken" sort={sort}>
                  {t('tokens.token')}
                </SortableTableHead>
              )}
              {isVisible('label') && (
                <SortableTableHead sortKey="label" sort={sort}>
                  {t('tokens.label')}
                </SortableTableHead>
              )}
              {showDriver && isVisible('driver') && (
                <SortableTableHead sortKey="driver" sort={sort}>
                  {t('tokens.driver')}
                </SortableTableHead>
              )}
              {showFleet && isVisible('fleet') && <TableHead>{t('tokens.fleet')}</TableHead>}
              {isVisible('type') && (
                <SortableTableHead sortKey="tokenType" sort={sort}>
                  {t('tokens.type')}
                </SortableTableHead>
              )}
              {isVisible('status') && (
                <SortableTableHead sortKey="status" sort={sort}>
                  {t('common.status')}
                </SortableTableHead>
              )}
              {isVisible('expiresAt') && (
                <SortableTableHead sortKey="expiresAt" sort={sort}>
                  {t('tokens.expiresAt')}
                </SortableTableHead>
              )}
              {isVisible('created') && (
                <SortableTableHead sortKey="createdAt" sort={sort}>
                  {t('common.created')}
                </SortableTableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading === true && (
              <TableStateRow colSpan={colSpan}>
                <LoadingState />
              </TableStateRow>
            )}
            {isError && isLoading !== true && (
              <TableStateRow colSpan={colSpan}>
                <ErrorState onRetry={onRetry} />
              </TableStateRow>
            )}
            {tokens?.map((token) => (
              <TableRow
                key={token.id}
                className={canOpen(`/tokens/${token.id}`) ? 'cursor-pointer' : undefined}
                data-testid={`token-row-${token.id}`}
                onClick={
                  canOpen(`/tokens/${token.id}`)
                    ? () => {
                        void navigate(`/tokens/${token.id}`);
                      }
                    : undefined
                }
              >
                {isVisible('token') && (
                  <TableCell className="font-medium text-link">{token.idToken}</TableCell>
                )}
                {isVisible('label') && (
                  <TableCell data-testid="token-label-cell">{token.label ?? ''}</TableCell>
                )}
                {showDriver && isVisible('driver') && (
                  <TableCell>
                    {token.driverId != null && token.driverFirstName != null ? (
                      <EntityLink
                        to={`/drivers/${token.driverId}`}
                        className="text-link hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        {token.driverFirstName} {token.driverLastName}
                      </EntityLink>
                    ) : token.driverId != null ? (
                      // Without drivers:read the API sends no driver name.
                      <span data-testid="token-driver-unnamed">{t('common.unnamedDriver')}</span>
                    ) : (
                      <span className="text-muted-foreground">{t('tokens.unassigned')}</span>
                    )}
                  </TableCell>
                )}
                {showFleet && isVisible('fleet') && (
                  <TableCell>
                    {token.fleetId != null ? (
                      <EntityLink
                        to={`/fleets/${token.fleetId}`}
                        className="text-link hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        {token.fleetName ?? t('tokens.fleet')}
                      </EntityLink>
                    ) : (
                      ''
                    )}
                  </TableCell>
                )}
                {isVisible('type') && <TableCell>{token.tokenType}</TableCell>}
                {isVisible('status') && (
                  <TableCell data-testid="row-click-target">
                    <TokenStatusBadge token={token} />
                  </TableCell>
                )}
                {isVisible('expiresAt') && (
                  <TableCell>
                    {(() => {
                      if (token.expiresAt == null) return 'n/a';
                      const ms = new Date(token.expiresAt).getTime();
                      const days = Math.ceil((ms - Date.now()) / 86_400_000);
                      const text = formatDate(token.expiresAt, timezone);
                      if (days < 0) return <span className="text-destructive">{text}</span>;
                      if (days <= 30) return <span className="text-warning-text">{text}</span>;
                      return text;
                    })()}
                  </TableCell>
                )}
                {isVisible('created') && (
                  <TableCell>{formatDate(token.createdAt, timezone)}</TableCell>
                )}
              </TableRow>
            ))}
            {!isLoading && !isError && tokens?.length === 0 && (
              <TableStateRow colSpan={colSpan}>
                <EmptyState>{emptyMessage ?? t('tokens.noTokensFound')}</EmptyState>
              </TableStateRow>
            )}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
