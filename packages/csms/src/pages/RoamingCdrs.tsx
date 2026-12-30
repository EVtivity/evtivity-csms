// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Handshake, RefreshCw, RotateCcw, Send, Undo2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { EntityLink } from '@/components/entity-link';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Textarea } from '@/components/ui/textarea';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { useToast } from '@/components/ui/toast';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort } from '@/hooks/use-list-sort';
import { booleanTexts, textsAt } from '@/lib/sort-texts';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { SaveError } from '@/components/ui/field-error';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { cdrPushStatusVariant } from '@/lib/status-variants';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { formatMajorAmount, formatNumber } from '@/lib/formatting';
import { FormField } from '@/components/ui/form-field';

interface CdrEntry {
  id: number;
  partnerId: string;
  ocpiCdrId: string;
  chargingSessionId: string | null;
  totalEnergy: string;
  totalCost: string;
  currency: string;
  isCredit: boolean;
  hasCredit: boolean;
  supersededAt: string | null;
  pushStatus: string;
  waitReason: 'waiting_for_credit' | 'waiting_for_original' | 'held' | null;
  pushError: string | null;
  createdAt: string;
  partnerName: string | null;
}

interface MissingCosts {
  sessions: Array<{ chargingSessionId: string; partnerName: string; endedAt: string }>;
  total: number;
}

interface HeldCredits {
  partnerId: string;
  partnerName: string;
  count: number;
}

type CdrAction = 'credit' | 'reissue' | 'push' | 'send' | 'settle';
/** What the open dialog is about: one CDR, or every held credit of a partner. */
type PendingAction =
  | { action: CdrAction; cdr: CdrEntry }
  | { action: 'sendAll' | 'settleAll'; held: HeldCredits };

const NEEDS_REASON = new Set(['credit', 'reissue', 'settle', 'settleAll']);

const ACTION_ICONS = {
  credit: Undo2,
  reissue: RotateCcw,
  push: RefreshCw,
  send: Send,
  settle: Handshake,
} as const;

/** The operator actions a CDR of ours offers now. */
function cdrActions(cdr: CdrEntry): CdrAction[] {
  if (cdr.chargingSessionId == null) return [];
  const actions: CdrAction[] = [];
  if (!cdr.isCredit && cdr.supersededAt == null) {
    // OCPI 10.1: a sent CDR is never changed. Credit it, then issue a new one.
    actions.push(cdr.hasCredit ? 'reissue' : 'credit');
  }
  if (cdr.waitReason === 'held') actions.push('send');
  else if (cdr.pushStatus === 'failed') actions.push('push');
  if (cdr.isCredit && (cdr.pushStatus === 'failed' || cdr.pushStatus === 'pending')) {
    actions.push('settle');
  }
  return actions;
}

/** The sort keys of `GET /v1/ocpi/cdrs` (`ocpiCdrListSort` in the API). */
export const ROAMING_CDR_SORT_KEYS = [
  'partner',
  'ocpiCdrId',
  'totalEnergy',
  'totalCost',
  'type',
  'pushStatus',
  'createdAt',
] as const;

export function RoamingCdrs(): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('roaming:write');
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [reason, setReason] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const listSort = useListSort(ROAMING_CDR_SORT_KEYS, {
    type: booleanTexts(t('roaming.cdrs.credit'), t('roaming.cdrs.charge')),
    pushStatus: textsAt(t, 'roaming.pushStatuses'),
  });

  const {
    data: cdrs,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
  } = usePaginatedQuery<CdrEntry>('ocpi-cdrs', '/v1/ocpi/cdrs', listSort.params);

  const missingCostsQuery = useQuery({
    queryKey: ['ocpi-cdrs', 'missing-costs'],
    queryFn: () => api.get<MissingCosts>('/v1/ocpi/cdrs/missing-costs'),
  });
  const missingCosts = missingCostsQuery.data;
  const heldCreditsQuery = useQuery({
    queryKey: ['ocpi-cdrs', 'held-credits'],
    queryFn: () => api.get<HeldCredits[]>('/v1/ocpi/cdrs/held-credits'),
  });

  const heldCredits = heldCreditsQuery.data;

  const actionMutation = useMutation({
    mutationFn: (request: PendingAction) => {
      if ('held' in request) {
        const { partnerId } = request.held;
        return api.post(
          '/v1/ocpi/cdrs/held-credits',
          request.action === 'sendAll'
            ? { partnerId, action: 'send' }
            : { partnerId, action: 'settled_outside', reason: reason.trim() },
        );
      }
      const { action, cdr } = request;
      const id = encodeURIComponent(cdr.ocpiCdrId);
      switch (action) {
        case 'credit':
          return api.post('/v1/ocpi/cdrs/credit', {
            originalCdrId: cdr.ocpiCdrId,
            reason: reason.trim(),
          });
        case 'reissue':
          return api.post(`/v1/ocpi/cdrs/${id}/reissue`, { reason: reason.trim() });
        case 'settle':
          return api.post(`/v1/ocpi/cdrs/${id}/settle`, { reason: reason.trim() });
        case 'send':
        case 'push':
          return api.post(`/v1/ocpi/cdrs/${id}/push`, {});
      }
    },
    onSuccess: (_result, { action }) => {
      toast({ title: t(`roaming.cdrs.${action}Done`), variant: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['ocpi-cdrs'] });
      setPending(null);
    },
    // The dialog stays open with the reason and what was typed (`SaveError`).
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ['ocpi-cdrs'] });
    },
  });

  const needsReason = pending != null && NEEDS_REASON.has(pending.action);
  const ask = (next: PendingAction): void => {
    setReason('');
    setHasSubmitted(false);
    actionMutation.reset();
    setPending(next);
  };
  const columns = canWrite ? 8 : 7;

  return (
    <div className="space-y-6">
      <TabPanel title={t('nav.roamingCdrs')} body="flush">
        {missingCostsQuery.isLoadingError && (
          <ErrorState
            message={t('roaming.cdrs.missingCostLoadFailed')}
            testId="missing-costs-error"
            onRetry={() => {
              void missingCostsQuery.refetch();
            }}
          />
        )}
        {heldCreditsQuery.isLoadingError && (
          <ErrorState
            message={t('roaming.cdrs.heldLoadFailed')}
            testId="held-credits-error"
            onRetry={() => {
              void heldCreditsQuery.refetch();
            }}
          />
        )}
        {missingCosts != null && missingCosts.total > 0 && (
          <div className="p-4 pb-0 md:p-6 md:pb-0">
            <Alert variant="warning" className="items-start" data-testid="missing-costs">
              <AlertTriangle className="mt-0.5 h-4 w-4" />
              <AlertDescription className="space-y-2">
                <p className="font-medium">
                  {t('roaming.cdrs.missingCostLine', { count: missingCosts.total })}
                </p>
                <p>{t('roaming.cdrs.missingCostHint')}</p>
                <ul className="space-y-1">
                  {missingCosts.sessions.map((s) => (
                    <li key={s.chargingSessionId}>
                      <EntityLink
                        className="text-link hover:underline"
                        to={`/sessions/${s.chargingSessionId}`}
                      >
                        {s.chargingSessionId}
                      </EntityLink>{' '}
                      ({s.partnerName}, {formatDateTime(s.endedAt, timezone)})
                    </li>
                  ))}
                </ul>
                {missingCosts.total > missingCosts.sessions.length && (
                  <p>
                    {t('roaming.cdrs.missingCostMore', {
                      count: missingCosts.total - missingCosts.sessions.length,
                    })}
                  </p>
                )}
              </AlertDescription>
            </Alert>
          </div>
        )}
        {heldCredits != null && heldCredits.length > 0 && (
          <div className="space-y-2 p-4 md:p-6">
            {heldCredits.map((held) => (
              <Alert
                key={held.partnerId}
                variant="warning"
                className="items-start"
                data-testid="held-credits"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4" />
                <AlertDescription className="space-y-2">
                  <p className="font-medium">
                    {t('roaming.cdrs.heldLine', { partner: held.partnerName, count: held.count })}
                  </p>
                  <p>{t('roaming.cdrs.heldHint')}</p>
                  {canWrite && (
                    <div className="flex flex-wrap gap-2">
                      {(['sendAll', 'settleAll'] as const).map((action) => (
                        <Button
                          key={action}
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            ask({ action, held });
                          }}
                        >
                          {t(`roaming.cdrs.${action}Action`)}
                        </Button>
                      ))}
                    </div>
                  )}
                </AlertDescription>
              </Alert>
            ))}
          </div>
        )}
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="partner" sort={listSort}>
                  {t('roaming.cdrs.partner')}
                </SortableTableHead>
                <SortableTableHead sortKey="ocpiCdrId" sort={listSort}>
                  {t('roaming.cdrs.cdrId')}
                </SortableTableHead>
                <SortableTableHead sortKey="totalEnergy" sort={listSort}>
                  {t('roaming.cdrs.energy')}
                </SortableTableHead>
                <SortableTableHead sortKey="totalCost" sort={listSort}>
                  {t('roaming.cdrs.cost')}
                </SortableTableHead>
                <SortableTableHead sortKey="type" sort={listSort}>
                  {t('roaming.cdrs.type')}
                </SortableTableHead>
                <SortableTableHead sortKey="pushStatus" sort={listSort}>
                  {t('roaming.cdrs.pushStatus')}
                </SortableTableHead>
                <SortableTableHead sortKey="createdAt" sort={listSort}>
                  {t('common.created')}
                </SortableTableHead>
                {canWrite && <TableHead>{t('common.actions')}</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableStateRow colSpan={columns}>
                  <LoadingState />
                </TableStateRow>
              ) : isError ? (
                <TableStateRow colSpan={columns}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              ) : cdrs == null || cdrs.length === 0 ? (
                <TableStateRow colSpan={columns}>
                  <EmptyState>{t('roaming.cdrs.noCdrs')}</EmptyState>
                </TableStateRow>
              ) : (
                cdrs.map((cdr) => (
                  <TableRow key={cdr.id}>
                    <TableCell className="font-medium">{cdr.partnerName ?? '-'}</TableCell>
                    <TableCell className="whitespace-nowrap">{cdr.ocpiCdrId}</TableCell>
                    <TableCell>{formatNumber(parseFloat(cdr.totalEnergy), 2)} kWh</TableCell>
                    <TableCell>{formatMajorAmount(cdr.totalCost, cdr.currency)}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        <Badge variant={cdr.isCredit ? 'destructive' : 'default'}>
                          {cdr.isCredit ? t('roaming.cdrs.credit') : t('roaming.cdrs.charge')}
                        </Badge>
                        {cdr.supersededAt != null && (
                          <Badge variant="secondary">{t('roaming.cdrs.superseded')}</Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={cdrPushStatusVariant(cdr.pushStatus)}>
                        {t(
                          `roaming.pushStatuses.${cdr.pushStatus}` as 'roaming.pushStatuses.sent',
                          {
                            defaultValue: cdr.pushStatus,
                          },
                        )}
                      </Badge>
                      {cdr.waitReason != null && (
                        <p className="mt-1 max-w-64 text-xs whitespace-normal text-muted-foreground">
                          {t(`roaming.cdrs.${cdr.waitReason}`)}
                        </p>
                      )}
                      {cdr.pushStatus === 'failed' && cdr.pushError != null && (
                        <p className="mt-1 max-w-64 text-xs wrap-anywhere whitespace-normal text-muted-foreground">
                          {cdr.pushError === 'CDR_DIFFERS_AT_PARTNER'
                            ? t('roaming.cdrs.differsAtPartner')
                            : cdr.pushError}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>{formatDateTime(cdr.createdAt, timezone)}</TableCell>
                    {canWrite && (
                      <TableCell>
                        <div className="flex flex-wrap gap-2">
                          {cdrActions(cdr).map((action) => {
                            const Icon = ACTION_ICONS[action];
                            return (
                              <Button
                                key={action}
                                variant="outline"
                                size="sm"
                                className="gap-1.5"
                                onClick={() => {
                                  ask({ action, cdr });
                                }}
                              >
                                <Icon className="h-4 w-4" />
                                {t(`roaming.cdrs.${action}Action`)}
                              </Button>
                            );
                          })}
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </TabPanel>

      {totalPages > 1 && <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />}

      <ConfirmDialog
        open={pending != null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
          setHasSubmitted(false);
        }}
        title={pending != null ? t(`roaming.cdrs.${pending.action}Title`) : ''}
        description={pending != null ? t(`roaming.cdrs.${pending.action}Description`) : ''}
        confirmLabel={pending != null ? t(`roaming.cdrs.${pending.action}Action`) : ''}
        variant={pending?.action === 'credit' ? 'destructive' : 'default'}
        isPending={actionMutation.isPending}
        onConfirm={() => {
          if (pending == null) return false;
          setHasSubmitted(true);
          if (needsReason && reason.trim() === '') return false;
          actionMutation.mutate(pending);
          return false;
        }}
      >
        {needsReason && (
          <FormField
            id="cdr-reason"
            label={t('roaming.cdrs.reason')}
            error={hasSubmitted && reason.trim() === '' ? t('validation.required') : undefined}
          >
            <Textarea
              id="cdr-reason"
              value={reason}
              maxLength={500}
              onChange={(e) => {
                setReason(e.target.value);
              }}
            />
          </FormField>
        )}
        {actionMutation.isError && <SaveError error={actionMutation.error} />}
      </ConfirmDialog>
    </div>
  );
}
