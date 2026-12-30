// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { IdText } from '@/components/ui/id-text';
import { Badge } from '@/components/ui/badge';
import { InfoNote } from '@/components/ui/info-note';
import { Tooltip } from '@/components/ui/tooltip';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { CodeBlock } from '@/components/ai/CodeBlock';
import { actorDisplay, AuditActorBadge, type AuditEntry } from '@/components/EntityHistoryTab';
import { auditEntryActionLabel, auditEntryEntityLabel, auditReportId } from '@/lib/audit-labels';
import { auditNote } from '@/lib/audit-notes';
import { auditEntityRoute } from '@/lib/audit-entity-routes';
import {
  auditChoiceLabel,
  auditFieldChanges,
  auditFieldLabel,
  isCentsField,
  isRedactedValue,
} from '@/lib/audit-diff';
import { useHasPermission } from '@/lib/auth';
import { useCanOpenPath } from '@/navigation/route-access';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { formatCents } from '@/lib/formatting';
import { useCompanyCurrency } from '@/hooks/use-company-currency';
import { SectionHeading } from '@/components/ui/section-heading';

interface AuditEntryDialogProps {
  entry: AuditEntry | null;
  onOpenChange: (open: boolean) => void;
}

function formatTimestamp(iso: string, timezone: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : formatDateTime(d, timezone);
}

/** A stored point in time, as JSON writes it (`2026-12-25T15:15:00.000Z`). */
const STORED_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

function FieldValue({
  fieldKey,
  value,
  moneyCurrency = null,
  notRecorded = false,
  names,
}: {
  fieldKey: string;
  value: unknown;
  /** The currency of an amount in cents; null for any other field. */
  moneyCurrency?: string | null;
  notRecorded?: boolean;
  names?: Record<string, string> | undefined;
}): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  if (notRecorded) {
    return <span className="italic text-muted-foreground">{t('audit.notRecorded')}</span>;
  }
  if (value == null) return <span className="text-muted-foreground">--</span>;
  if (isRedactedValue(value)) {
    return <span className="italic text-muted-foreground">{t('audit.redacted')}</span>;
  }
  if (typeof value === 'number' && moneyCurrency != null) {
    return <span>{formatCents(value, moneyCurrency)}</span>;
  }
  const choice = auditChoiceLabel(t, fieldKey, value);
  if (choice != null) return <span>{choice}</span>;
  if (typeof value === 'string') {
    const name = names?.[value];
    if (name != null) {
      return (
        <Tooltip content={value}>
          <span className="wrap-anywhere">{name}</span>
        </Tooltip>
      );
    }
    const text = STORED_TIME.test(value) ? formatTimestamp(value, timezone) : value;
    return <span className="wrap-anywhere">{text}</span>;
  }
  if (typeof value === 'number') {
    return <span>{String(value)}</span>;
  }
  return (
    <div className="w-0 min-w-full" data-testid="json-detail">
      <CodeBlock code={JSON.stringify(value, null, 2)} language="JSON" bounded />
    </div>
  );
}

/** One audit row in full: who, what, when, and a Field / Before / After table of its changes. */
export function AuditEntryDialog({
  entry,
  onOpenChange,
}: AuditEntryDialogProps): React.JSX.Element | null {
  if (entry == null) return null;
  return <AuditEntryDialogBody entry={entry} onOpenChange={onOpenChange} />;
}

function AuditEntryDialogBody({
  entry,
  onOpenChange,
}: {
  entry: AuditEntry;
  onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const navigate = useNavigate();
  const [showUnchanged, setShowUnchanged] = useState(false);
  const route = auditEntityRoute(entry.entityType);
  // A typed Permission of AUDIT_ENTITY_ROUTES; audit:read (held here) without a route.
  const permission = route?.permission ?? 'audit:read';
  const canOpenEntity = useHasPermission(permission);
  const canOpenPath = useCanOpenPath();

  const changes = useMemo(
    // The request id only keeps a repeated request from running twice.
    () => auditFieldChanges(entry.before, entry.after).filter((c) => c.key !== 'requestId'),
    [entry.before, entry.after],
  );
  const { currency: companyCurrency } = useCompanyCurrency();
  // The currency the entry recorded, else the company's.
  const recorded = changes.find((c) => c.key === 'currency');
  const entryCurrency = recorded?.after ?? recorded?.before ?? companyCurrency;
  const currencyOf = (key: string): string | null =>
    isCentsField(key) && typeof entryCurrency === 'string' ? entryCurrency : null;
  const hasBefore = entry.before != null;
  const hasAfter = entry.after != null;
  const changedCount = changes.filter((c) => c.changed).length;
  const visible =
    showUnchanged || !hasBefore || !hasAfter ? changes : changes.filter((c) => c.changed);
  const unchangedCount = changes.length - changedCount;
  const partial = changes.some((c) => c.notRecorded === 'after');
  // A report has no entity id of its own, whether it is still there or not.
  const reportId = auditReportId(entry);
  const deleted = reportId == null ? entry.entityId == null : entry.action === 'report_deleted';
  const entityId = reportId ?? entry.entityId ?? entry.entityIdSnapshot;
  const entityPath = route?.path(
    route.bySnapshot === true ? entry.entityIdSnapshot : (entry.entityId ?? ''),
  );
  // The page guard's rules too, so Go to Entity never opens a page that refuses the user.
  const showGoTo =
    route != null && entityPath != null && !deleted && canOpenEntity && canOpenPath(entityPath);
  const title = t('audit.entryTitle', {
    action: auditEntryActionLabel(t, entry),
    entity: auditEntryEntityLabel(t, entry),
  });

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{formatTimestamp(entry.createdAt, timezone)}</DialogDescription>
        </DialogHeader>

        <DescriptionList>
          <DescriptionItem label={t('audit.action')}>
            <Tooltip content={entry.action}>
              <Badge variant="outline">{auditEntryActionLabel(t, entry)}</Badge>
            </Tooltip>
          </DescriptionItem>
          <DescriptionItem label={t('audit.entityType')}>
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <Tooltip content={entry.entityType}>
                <Badge variant="secondary">{auditEntryEntityLabel(t, entry)}</Badge>
              </Tooltip>
              {deleted && (
                <span className="text-xs text-muted-foreground" data-testid="audit-entity-deleted">
                  {t('audit.entityDeleted')}
                </span>
              )}
            </span>
          </DescriptionItem>
          {entry.entityName != null && entry.entityName !== '' && entry.entityName !== entityId && (
            <DescriptionItem label={t('audit.entityName')}>{entry.entityName}</DescriptionItem>
          )}
          <DescriptionItem label={t('audit.entityId')}>
            <IdText value={entityId} />
          </DescriptionItem>
          <DescriptionItem label={t('audit.actor')}>
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <AuditActorBadge actor={entry.actor} />
              <span>{actorDisplay(t, entry)}</span>
            </span>
          </DescriptionItem>
          {entry.viaAi != null && (
            <DescriptionItem label={t('audit.viaAi')}>
              <span data-testid="audit-via-ai">
                {t(`audit.viaAiChannels.${entry.viaAi.channel}`, {
                  defaultValue: entry.viaAi.channel,
                })}
                {entry.viaAi.conversationId != null ? ` (${entry.viaAi.conversationId})` : ''}
              </span>
            </DescriptionItem>
          )}
          {entry.notes != null && entry.notes !== '' && (
            <DescriptionItem label={t('audit.notes')}>{auditNote(t, entry.notes)}</DescriptionItem>
          )}
        </DescriptionList>

        <div className="min-w-0 space-y-2" data-testid="audit-changes">
          <SectionHeading
            title={t('audit.changes')}
            actions={
              hasBefore && hasAfter && unchangedCount > 0 ? (
                <Button
                  type="button"
                  variant="link"
                  size="inline"
                  onClick={() => {
                    setShowUnchanged((v) => !v);
                  }}
                >
                  {showUnchanged ? t('audit.hideUnchanged') : t('audit.showUnchanged')}
                </Button>
              ) : undefined
            }
          />
          {partial && <InfoNote>{t('audit.partialEntry')}</InfoNote>}
          {visible.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="audit-no-changes">
              {/* Values without a change are behind Show Unchanged Fields. */}
              {t(changes.length > 0 ? 'audit.noFieldChanged' : 'audit.noChanges')}
            </p>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('audit.field')}</TableHead>
                    {hasBefore && <TableHead>{t('audit.before')}</TableHead>}
                    {hasAfter && <TableHead>{t('audit.after')}</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map((change) => (
                    <TableRow key={change.key} data-testid={`audit-field-${change.key}`}>
                      <TableCell
                        className="align-top text-sm font-medium whitespace-normal wrap-anywhere"
                        title={change.key}
                      >
                        {auditFieldLabel(t, change.key)}
                      </TableCell>
                      {hasBefore && (
                        <TableCell className="min-w-0 align-top text-sm whitespace-normal wrap-anywhere">
                          <FieldValue
                            fieldKey={change.key}
                            value={change.before}
                            moneyCurrency={currencyOf(change.key)}
                            notRecorded={change.notRecorded === 'before'}
                            names={entry.valueNames}
                          />
                        </TableCell>
                      )}
                      {hasAfter && (
                        <TableCell className="min-w-0 align-top text-sm whitespace-normal wrap-anywhere">
                          <FieldValue
                            fieldKey={change.key}
                            value={change.after}
                            moneyCurrency={currencyOf(change.key)}
                            notRecorded={change.notRecorded === 'after'}
                            names={entry.valueNames}
                          />
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t('common.close')}
          </Button>
          {showGoTo && (
            <Button
              type="button"
              onClick={() => {
                onOpenChange(false);
                void navigate(entityPath);
              }}
            >
              {t('audit.goToEntity')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
