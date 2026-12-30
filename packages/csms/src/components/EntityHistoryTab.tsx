// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { Badge } from '@/components/ui/badge';
import { Tooltip } from '@/components/ui/tooltip';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { auditEntryActionLabel, auditActorLabel, auditSortTexts } from '@/lib/audit-labels';
import { auditEntryNote } from '@/lib/audit-notes';
import { isConnectionEvent, securityEventLabel } from '@/lib/security-event-labels';
import { AuditEntryDialog } from '@/components/audit/AuditEntryDialog';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { useListPage } from '@/hooks/use-list-page';

export interface AuditEntry {
  id: number;
  entityType: string;
  entityId: string | null;
  entityIdSnapshot: string;
  action: string;
  actor: 'operator' | 'driver' | 'api_key' | 'system' | 'ocpp';
  actorUserId: string | null;
  actorDriverId: string | null;
  actorApiKeyId: string | null;
  actorLabel: string | null;
  actorName: string | null;
  /** Readable name of the entity (the audit list shows it instead of the id). */
  entityName?: string | null;
  /** Readable names of the ids in before and after. */
  valueNames?: Record<string, string>;
  before: unknown;
  after: unknown;
  notes: string | null;
  /** Set when the change came from the AI assistant, MCP or a confirmed AI action. */
  viaAi?: {
    channel: string;
    conversationId?: string;
    toolCallId?: string;
    mcpCallId?: string;
    proposalId?: string;
    confirmedBy?: string;
  } | null;
  createdAt: string;
}

/**
 * A name only the code knows: a job, a service or a reason, such as `reservation-expiry-check`,
 * `terminal-webhook:idtech` or `payment_failed`. Each begins with a small letter and has no space.
 * Words for people ("Station deleted"), OCPP messages (`BootNotification`) and email addresses stay.
 */
const INTERNAL_ACTOR_LABEL = /^[a-z][^\s@]*$/;

/**
 * The actor's name when known, else its kind (User, Driver, API key, System), never an id or an
 * internal name.
 */
export function actorDisplay(t: TFunction, row: AuditEntry): string {
  if (row.actorName != null && row.actorName !== '') return row.actorName;
  if (row.actorLabel != null && row.actorLabel !== '') {
    // A completed security profile change is logged under its connection event name.
    if (isConnectionEvent(row.actorLabel)) return securityEventLabel(t, row.actorLabel);
    if (!INTERNAL_ACTOR_LABEL.test(row.actorLabel)) return row.actorLabel;
  }
  if (row.actorUserId != null) return t('audit.actorKindUser');
  if (row.actorDriverId != null) return auditActorLabel(t, 'driver');
  if (row.actorApiKeyId != null) return auditActorLabel(t, 'api_key');
  return auditActorLabel(t, row.actor);
}

interface AuditPage {
  data: AuditEntry[];
  total: number;
}

/**
 * Per-entity extra column. Rendered between the Actor and Notes columns.
 * Use this to surface entity-specific fields from the before/after JSONB
 * snapshot (e.g. reservation status transition, tariff price change).
 */
export interface AuditExtraColumn {
  /** Column header label. */
  header: string;
  /** Render function receiving the row. Return any React node. */
  render: (row: AuditEntry) => React.ReactNode;
  /** Optional Tailwind class for the cell. */
  className?: string;
}

interface Props {
  entityType: string;
  /** When null, lists every audit row of `entityType` (uses /v1/audit?entityType=X). When set, lists rows for that specific entity (uses /v1/audit/:entityType/:entityId). */
  entityId: string | null;
  /** Further entity types merged into the same list. Only with entityId null (uses /v1/audit?entityTypes=X,Y). The query key stays under `['audit', entityType]`, so a write to a related type invalidates `['audit', entityType]`. */
  relatedEntityTypes?: string[];
  /** Entity-specific columns inserted between Actor and Notes. */
  extraColumns?: AuditExtraColumn[];
  /** The card title; defaults to History (the tab label). Pass '' for a card without a header inside another container. */
  title?: string;
  /** Extra classes for the outer Card, such as removing its border inside another container. */
  className?: string;
}

const ACTOR_VARIANTS: Record<string, 'info' | 'secondary' | 'warning' | 'outline'> = {
  operator: 'info',
  driver: 'secondary',
  api_key: 'warning',
  system: 'outline',
  ocpp: 'outline',
};

export function AuditActorBadge({ actor }: { actor: string }): React.JSX.Element {
  const { t } = useTranslation();
  return <Badge variant={ACTOR_VARIANTS[actor] ?? 'outline'}>{auditActorLabel(t, actor)}</Badge>;
}

function formatTimestamp(iso: string, timezone: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : formatDateTime(d, timezone);
}

/**
 * The sort keys of the History list, offered by both endpoints it reads (`auditListSort` and
 * `entityAuditListSort` in the API).
 */
export const ENTITY_HISTORY_SORT_KEYS = ['createdAt', 'action', 'actorType'] as const;
type EntityHistorySortKey = (typeof ENTITY_HISTORY_SORT_KEYS)[number];

export function EntityHistoryTab({
  entityType,
  entityId,
  relatedEntityTypes = [],
  extraColumns = [],
  title,
  className,
}: Props): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const canReadAudit = useHasPermission('audit:read');
  // Default the header to the shared "History" label so every detail page
  // shows a consistent title. Pass title={''} (or null via a future opt-out)
  // to suppress when the surrounding container already labels the section.
  const resolvedTitle = title ?? t('audit.history');
  const { page, setPage, pageSize, pageCount } = useListPage();
  const [openEntry, setOpenEntry] = useState<AuditEntry | null>(null);
  const sortTexts = useMemo(() => auditSortTexts(t), [t]);
  const urlSort = useListSort(ENTITY_HISTORY_SORT_KEYS, sortTexts);
  // A new sort starts again at page 1.
  const listSort: ListSort<EntityHistorySortKey> = {
    ...urlSort,
    toggle: (key) => {
      urlSort.toggle(key);
      setPage(1);
    },
  };
  const sortQuery = new URLSearchParams(listSort.params).toString();
  const typeFilter =
    relatedEntityTypes.length > 0
      ? `entityTypes=${[entityType, ...relatedEntityTypes].map(encodeURIComponent).join(',')}`
      : `entityType=${encodeURIComponent(entityType)}`;
  const auditUrl =
    entityId == null
      ? `/v1/audit?${typeFilter}&page=${String(page)}&limit=${String(pageSize)}`
      : `/v1/audit/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}?page=${String(page)}&limit=${String(pageSize)}`;
  const listUrl = sortQuery === '' ? auditUrl : `${auditUrl}&${sortQuery}`;
  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery<AuditPage>({
    queryKey: [
      'audit',
      entityType,
      entityId ?? '__all__',
      page,
      pageSize,
      relatedEntityTypes,
      sortQuery,
    ],
    queryFn: () => api.get<AuditPage>(listUrl),
    // Refetch every time the History tab mounts so operators see new entries
    // without manually reloading the page.
    refetchOnMount: 'always',
    staleTime: 0,
    // Don't fetch when the operator lacks audit:read. The component renders
    // null below so the request would just 403.
    enabled: canReadAudit,
  });

  const rows = data?.data ?? [];
  const total = data?.total ?? 0;
  const totalPages = pageCount(total);

  // Hide entirely when the operator lacks audit:read. Standalone callers
  // (Card-wrapped, no surrounding Tabs) get full hiding from this branch.
  // Callers that render this inside a Tabs panel should also hide their
  // TabsTrigger via useHasPermission('audit:read'); otherwise the trigger
  // remains but the panel renders blank.
  if (!canReadAudit) return <></>;

  return (
    <>
      <TabPanel
        {...(resolvedTitle !== '' ? { title: resolvedTitle } : {})}
        className={className}
        body="flush"
        isLoading={isLoading}
        isError={isError}
        onRetry={() => {
          void refetch();
        }}
        isEmpty={rows.length === 0}
        emptyMessage={t('audit.noHistory')}
      >
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="createdAt" sort={listSort}>
                  {t('audit.when', 'When')}
                </SortableTableHead>
                <SortableTableHead sortKey="action" sort={listSort}>
                  {t('audit.action', 'Action')}
                </SortableTableHead>
                <SortableTableHead sortKey="actorType" sort={listSort}>
                  {t('audit.actorType', 'Type')}
                </SortableTableHead>
                <TableHead>{t('audit.actor', 'Actor')}</TableHead>
                {extraColumns.map((col) => (
                  <TableHead key={col.header}>{col.header}</TableHead>
                ))}
                <TableHead>{t('audit.notes', 'Notes')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow
                  key={row.id}
                  className="cursor-pointer"
                  data-testid={`audit-row-${String(row.id)}`}
                  onClick={() => {
                    setOpenEntry(row);
                  }}
                >
                  <TableCell className="whitespace-nowrap text-xs" data-testid="row-click-target">
                    {formatTimestamp(row.createdAt, timezone)}
                  </TableCell>
                  <TableCell>
                    <Tooltip content={row.action}>
                      <Badge variant="secondary">{auditEntryActionLabel(t, row)}</Badge>
                    </Tooltip>
                  </TableCell>
                  <TableCell>
                    <AuditActorBadge actor={row.actor} />
                  </TableCell>
                  <TableCell className="text-sm">{actorDisplay(t, row)}</TableCell>
                  {extraColumns.map((col) => (
                    <TableCell key={col.header} className={col.className ?? 'text-xs'}>
                      {col.render(row)}
                    </TableCell>
                  ))}
                  <TableCell className="text-xs text-muted-foreground">
                    {auditEntryNote(t, row)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {totalPages > 1 ? (
          <div className="border-t p-3">
            <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
          </div>
        ) : null}
      </TabPanel>
      <AuditEntryDialog
        entry={openEntry}
        onOpenChange={(open) => {
          if (!open) setOpenEntry(null);
        }}
      />
    </>
  );
}
