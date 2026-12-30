// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { operatorTone } from '@evtivity/lib/record-status';
import { operatorSessionLabel } from '@/lib/session-status-label';
import { canRefundPayment } from '@evtivity/lib/payment-refundable';
import { stateText } from '@/lib/state-text';
import { useRef, useState, useEffect } from 'react';
import { useParams } from 'react-router';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import {
  keepPreviousData,
  useQuery,
  useQueries,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { DetailPage } from '@/components/ui/detail-page';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { AddIconButton } from '@/components/add-icon-button';
import { CopyableId } from '@/components/copyable-id';
import { useToast } from '@/components/ui/toast';
import { getErrorMessage } from '@/lib/error-message';
import { UnusableCardConfirm, unusableCardOf } from '@/components/payments/UnusableCardConfirm';
import { refundTries, type RefundTry } from '@/components/payments/refund-tries';
import { ledgerErrorMessage } from '@/components/payments/use-ledger-try';
import { RefundButton } from '@/components/refund-button';
import { useHasPermission } from '@/lib/auth';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { DecimalInput } from '@/components/ui/decimal-input';
import { SearchCombobox } from '@/components/ui/search-combobox';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from '@/components/ui/table';
import { MessageThread } from '@/components/support/MessageThread';
import { CaseInfoSidebar } from '@/components/support/CaseInfoSidebar';
import { SupportCaseAiBadge, SupportCaseAiCard } from '@/components/support/SupportCaseAiCard';
import type { SupportCaseAiFields } from '@/components/support/SupportCaseAiCard';
import { SupportCaseInsights } from '@/components/ai/insights/SupportCaseInsights';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { parseMajorInputToCents } from '@evtivity/lib/currency';
import { api } from '@/lib/api';
import { sessionLabel, sessionSearchQuery } from '@/lib/session-label';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { formatCents, formatNumber } from '@/lib/formatting';
import { LoadingLogo } from '@/components/loading-logo';
import { FormField } from '@/components/ui/form-field';
import { useListPage } from '@/hooks/use-list-page';

interface Attachment {
  id: number;
  messageId: number;
  fileName: string;
  fileSize: number;
  contentType: string;
  createdAt: string;
}

interface Message {
  id: number;
  senderType: 'driver' | 'operator' | 'system' | 'assistant';
  senderId: string | null;
  body: string;
  isInternal: boolean;
  createdAt: string;
  attachments: Attachment[];
}

interface SessionRef {
  id: string;
  transactionId: string;
  startedAt?: string | null;
  siteTimezone?: string | null;
  stationName: string | null;
  driverName: string | null;
  status: string | null;
}

interface CaseDetail extends SupportCaseAiFields {
  id: string;
  caseNumber: string;
  subject: string;
  description: string;
  status: string;
  category: string;
  priority: string;
  driverId: string | null;
  driverName: string | null;
  driverEmail: string | null;
  sessions: SessionRef[];
  stationId: string | null;
  stationName: string | null;
  assignedTo: string | null;
  assignedToName: string | null;
  createdByDriver: boolean;
  resolvedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  messages: Message[];
  /** Messages of the thread this user sees, in all pages. */
  messageTotal: number;
  attachments: Message['attachments'];
}

interface PaymentRecord {
  id: number;
  status: string;
  capturedAmountCents: number | null;
  refundedAmountCents: number;
  /** What can still be refunded (the server counts refunds that are pending or unanswered). */
  refundableCents: number;
  pendingOperation?: string | null;
  openRequest?: { operation: string; asksAgain: boolean } | null;
  currency: string;
}

export function SupportCaseDetail(): React.JSX.Element {
  const { t } = useTranslation();
  // A refund needs support:write and payments:write, as its route does.
  const canWriteSupport = useHasPermission('support:write');
  const canWritePayments = useHasPermission('payments:write');
  const canRefund = canWriteSupport && canWritePayments;
  const timezone = useUserTimezone();
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();

  const [refundSession, setRefundSession] = useState<SessionRef | null>(null);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundError, setRefundError] = useState('');
  const [removeSessionId, setRemoveSessionId] = useState<string | null>(null);
  const [sessionSearch, setSessionSearch] = useState('');
  const [showSessionSearch, setShowSessionSearch] = useState(false);
  const linkedSessionsRef = useRef<HTMLDivElement>(null);
  const addSessionRef = useRef<HTMLButtonElement>(null);

  const { data: securityPublic } = useQuery({
    queryKey: ['security-public'],
    queryFn: () => api.get<{ supportAiEnabled: boolean }>('/v1/security/public'),
  });

  const supportAiEnabled = securityPublic?.supportAiEnabled === true;

  // Page 1 of the thread holds the newest messages; the case fields come with every page.
  const {
    page: messagePage,
    setPage: setMessagePage,
    pageSize: messagePageSize,
    pageCount: messagePageCount,
  } = useListPage();
  const {
    data: caseDetail,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['support-cases', id, { messagePage, messagePageSize }],
    queryFn: () =>
      api.get<CaseDetail>(
        `/v1/support-cases/${id ?? ''}?page=${String(messagePage)}&limit=${String(messagePageSize)}`,
      ),
    enabled: id != null,
    placeholderData: keepPreviousData,
  });
  const messageTotalPages = messagePageCount(caseDetail?.messageTotal ?? 0);

  // The total grows when a message arrives, on any page.
  const newestMessageId = caseDetail?.messageTotal ?? 0;
  useEffect(() => {
    if (id == null) return;
    api
      .post(`/v1/support-cases/${id}/read`, {})
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: ['support-cases'] });
      })
      .catch((err: unknown) => {
        // Mark-read failure leaves the badge stale; surface for debugging.
        console.warn('[SupportCaseDetail] mark-read failed', err);
      });
  }, [id, newestMessageId, queryClient]);

  const { data: s3Status } = useQuery({
    queryKey: ['s3-status', 'support'],
    queryFn: () => api.get<{ configured: boolean }>('/v1/support-cases/attachment-storage'),
  });

  // Fetch payment for each linked session
  const paymentQueries = useQueries({
    queries: (caseDetail?.sessions ?? []).map((session) => ({
      queryKey: ['session-payment', session.id],
      queryFn: () => api.get<PaymentRecord>(`/v1/sessions/${session.id}/payment`),
      retry: false,
    })),
  });

  const paymentBySessionId = new Map<string, PaymentRecord>();
  if (caseDetail != null) {
    for (let i = 0; i < caseDetail.sessions.length; i++) {
      const session = caseDetail.sessions[i];
      const query = paymentQueries[i];
      if (session != null && query?.data != null) {
        paymentBySessionId.set(session.id, query.data);
      }
    }
  }

  interface SessionSearchResult {
    id: string;
    transactionId: string;
    startedAt?: string | null;
    siteTimezone?: string | null;
    stationName: string | null;
    driverName: string | null;
    status: string | null;
    finalCostCents: number | null;
    currency: string;
  }

  const sessionSearchQueryState = useQuery({
    queryKey: ['session-search', sessionSearch, caseDetail?.driverId],
    queryFn: () =>
      api.get<{ data: SessionSearchResult[] }>(
        `/v1/sessions?${sessionSearchQuery(sessionSearch, caseDetail?.driverId)}`,
      ),
    enabled: sessionSearch.length >= 2,
  });
  const sessionSearchResults = sessionSearchQueryState.data;

  const { toast } = useToast();

  function closeSessionSearch(): void {
    // The search field goes away: a focus in it returns to the button that opened it.
    if (linkedSessionsRef.current?.contains(document.activeElement) === true) {
      addSessionRef.current?.focus();
    }
    setSessionSearch('');
    setShowSessionSearch(false);
  }

  const addSessionMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (sessionId: string) =>
      api.patch(`/v1/support-cases/${id ?? ''}`, { addSessionIds: [sessionId] }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['support-cases'] });
      closeSessionSearch();
      toast({ variant: 'success', title: t('supportCases.sessionAdded') });
    },
  });

  const removeSessionMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (sessionId: string) =>
      api.patch(`/v1/support-cases/${id ?? ''}`, { removeSessionIds: [sessionId] }),
    onSuccess: () => {
      toast({ variant: 'success', title: t('supportCases.sessionRemoved') });
      void queryClient.invalidateQueries({ queryKey: ['support-cases'] });
    },
  });

  const refundPathOf = (sessionId: string) => `/v1/support-cases/${id ?? ''}/refund/${sessionId}`;
  const refundMutation = useMutation({
    mutationFn: (sent: RefundTry) =>
      api.post<{ refundStatus?: 'succeeded' | 'pending' }>(
        `/v1/support-cases/${id ?? ''}/refund`,
        sent.body,
      ),
    onSuccess: (refund, sent) => {
      refundTries.succeeded(sent);
      toast({
        variant: 'success',
        title: t(
          refund.refundStatus === 'pending'
            ? 'supportCases.refundPending'
            : 'supportCases.refundIssued',
        ),
      });
      void queryClient.invalidateQueries({ queryKey: ['support-cases'] });
      void queryClient.invalidateQueries({ queryKey: ['session-payment', sent.body.sessionId] });
      setRefundSession(null);
      setRefundAmount('');
    },
    onError: (err: unknown, sent) => {
      refundTries.failed(err, sent);
      // An RFID card that cannot be used asks first (UnusableCardConfirm).
      if (unusableCardOf(err) != null) return;
      // The refund may be made, or the session is out of the case: both are read again.
      void queryClient.invalidateQueries({ queryKey: ['support-cases'] });
      void queryClient.invalidateQueries({ queryKey: ['session-payment', sent.body.sessionId] });
      toast({ variant: 'destructive', title: ledgerErrorMessage(err, t) });
    },
  });

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (caseDetail == null) {
    return (
      <DetailLoadError
        backTo="/support-cases"
        title={t('supportCases.title')}
        error={error}
        onRetry={refetch}
      />
    );
  }

  function canRefundSession(sessionId: string): boolean {
    const payment = paymentBySessionId.get(sessionId);
    return canRefund && payment != null && canRefundPayment(payment);
  }

  // Taken out of the case while the window is open: the server would refuse its refund.
  const refundSessionGone =
    refundSession != null &&
    !refundMutation.isPending &&
    !caseDetail.sessions.some((session) => session.id === refundSession.id);

  function handleRefundConfirm(): boolean {
    if (refundSession == null || refundSessionGone) return false;
    const cents = parseMajorInputToCents(refundAmount);
    if (cents == null || cents <= 0) {
      setRefundError(t('supportCases.refundAmountRequired'));
      return false;
    }
    const payment = paymentBySessionId.get(refundSession.id);
    if (payment == null) {
      setRefundError(t('common.loadError'));
      return false;
    }
    const remaining = payment.refundableCents;
    // After a lost answer the refund may be made: what is left says nothing about its repeat.
    if (cents > remaining && !refundTries.repeats(refundPathOf(refundSession.id), [refundAmount])) {
      setRefundError(
        t('supportCases.refundExceedsRemaining', {
          amount: formatCents(remaining, payment.currency),
        }),
      );
      return false;
    }
    setRefundError('');
    // Closes with the answer (`onSuccess`): a refused refund keeps the amount.
    const sessionId = refundSession.id;
    refundMutation.mutate(
      refundTries.next(refundPathOf(sessionId), [refundAmount], { sessionId, amountCents: cents }),
    );
    return false;
  }

  return (
    <DetailPage
      backTo="/support-cases"
      title={caseDetail.caseNumber}
      subtitle={<CopyableId id={caseDetail.id} />}
      badges={
        <>
          <Badge variant={operatorTone('supportCase', caseDetail.status)}>
            {t(`supportCases.statuses.${caseDetail.status}`, caseDetail.status)}
          </Badge>
          <SupportCaseAiBadge
            aiState={caseDetail.aiState ?? null}
            resolutionSource={caseDetail.resolutionSource ?? null}
          />
        </>
      }
      nav={<EntityNavButtons resource="support-cases" basePath="/support-cases" currentId={id} />}
    >
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-6">
          {/* Subject and description */}
          <Card>
            <CardHeader>
              <CardTitle>{caseDetail.subject}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div className="whitespace-pre-wrap rounded-md border bg-muted/30 p-3">
                {caseDetail.description}
              </div>
              {caseDetail.driverName != null && (
                <Row label={t('supportCases.driver')}>
                  <EntityLink
                    to={`/drivers/${caseDetail.driverId ?? ''}`}
                    className="text-link hover:underline"
                  >
                    {caseDetail.driverName}
                  </EntityLink>
                  {caseDetail.driverEmail != null && (
                    <>
                      {' '}
                      <span className="ml-1 text-muted-foreground">({caseDetail.driverEmail})</span>
                    </>
                  )}
                </Row>
              )}
              <Row label={t('common.created')}>
                {formatDateTime(caseDetail.createdAt, timezone)}
              </Row>
              <Row label={t('common.lastUpdated')}>
                {formatDateTime(caseDetail.updatedAt, timezone)}
              </Row>
              {caseDetail.resolvedAt != null && (
                <Row label={t('supportCases.resolvedAt')}>
                  {formatDateTime(caseDetail.resolvedAt, timezone)}
                </Row>
              )}
              <div ref={linkedSessionsRef} className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">
                    {t('supportCases.linkedSessions')}
                  </span>
                  <AddIconButton
                    ref={addSessionRef}
                    access="support:write"
                    title={t('supportCases.addSession')}
                    onClick={() => {
                      setShowSessionSearch(true);
                    }}
                  />
                </div>
                {showSessionSearch && (
                  <SearchCombobox
                    query={sessionSearch}
                    onQueryChange={setSessionSearch}
                    searched={sessionSearchResults != null && sessionSearch.length >= 2}
                    loadError={
                      sessionSearchQueryState.isLoadingError
                        ? {
                            message: getErrorMessage(
                              sessionSearchQueryState.error,
                              t,
                              'supportCases.sessionsLoadFailed',
                            ),
                            onRetry: () => {
                              void sessionSearchQueryState.refetch();
                            },
                          }
                        : null
                    }
                    autoFocus
                    aria-label={t('supportCases.searchSessionPlaceholder')}
                    placeholder={t('supportCases.searchSessionPlaceholder')}
                    onClose={closeSessionSearch}
                    closeLabel={t('common.close')}
                    items={
                      sessionSearch.length >= 2
                        ? (sessionSearchResults?.data ?? []).filter(
                            (s) => !caseDetail.sessions.some((cs) => cs.id === s.id),
                          )
                        : []
                    }
                    getKey={(s) => s.id}
                    onSelect={(s) => {
                      addSessionMutation.mutate(s.id);
                    }}
                    renderItem={(s) => (
                      <div className="flex flex-col gap-0.5">
                        <span className="text-sm font-medium">
                          {sessionLabel(
                            t,
                            {
                              stationOcppId: s.stationName,
                              startedAt: s.startedAt,
                              transactionId: s.transactionId,
                            },
                            s.siteTimezone ?? timezone,
                          )}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {[
                            s.driverName,
                            s.status != null ? operatorSessionLabel(t, { status: s.status }) : null,
                            s.finalCostCents != null
                              ? formatCents(s.finalCostCents, s.currency)
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' \u00B7 ')}
                        </span>
                      </div>
                    )}
                  />
                )}
                {caseDetail.sessions.length > 0 && (
                  <div className="rounded-md border overflow-hidden">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t('supportCases.sessionColumn')}</TableHead>
                          <TableHead>{t('supportCases.station')}</TableHead>
                          <TableHead>{t('supportCases.driver')}</TableHead>
                          <TableHead>{t('supportCases.status')}</TableHead>
                          <TableHead>{t('supportCases.chargedColumn')}</TableHead>
                          <TableHead>{t('supportCases.refundedColumn')}</TableHead>
                          <TableHead className="text-right">
                            {t('supportCases.actionsColumn')}
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {caseDetail.sessions.map((session) => {
                          const payment = paymentBySessionId.get(session.id);
                          const captured = payment?.capturedAmountCents ?? 0;
                          const refunded = payment?.refundedAmountCents ?? 0;
                          const remaining = payment?.refundableCents ?? 0;
                          const currency = payment?.currency.toUpperCase();
                          const fmt = (cents: number) => formatNumber(cents / 100, 2);
                          return (
                            <TableRow key={session.id}>
                              <TableCell>
                                <EntityLink
                                  to={`/sessions/${session.id}`}
                                  className="text-link hover:underline text-sm"
                                >
                                  {sessionLabel(
                                    t,
                                    {
                                      startedAt: session.startedAt,
                                      transactionId: session.transactionId,
                                    },
                                    session.siteTimezone ?? timezone,
                                  )}
                                </EntityLink>
                              </TableCell>
                              <TableCell className="text-sm">
                                {session.stationName ?? '-'}
                              </TableCell>
                              <TableCell className="text-sm">{session.driverName ?? '-'}</TableCell>
                              <TableCell className="text-sm">
                                {session.status != null ? (
                                  <Badge variant={operatorTone('session', session.status)}>
                                    {stateText(t, session.status)}
                                  </Badge>
                                ) : (
                                  '-'
                                )}
                              </TableCell>
                              <TableCell className="text-sm">
                                {payment != null && currency != null && captured > 0
                                  ? `${fmt(captured)} ${currency}`
                                  : '-'}
                              </TableCell>
                              <TableCell className="text-sm">
                                {payment != null && currency != null && refunded > 0 ? (
                                  <span className="text-destructive">
                                    -{fmt(refunded)} {currency}
                                    {payment.status === 'refunded' && (
                                      <Badge variant="outline" className="ml-2 text-xs">
                                        {t('supportCases.fullyRefunded')}
                                      </Badge>
                                    )}
                                  </span>
                                ) : (
                                  '-'
                                )}
                              </TableCell>
                              <TableCell className="text-right">
                                <div className="flex items-center justify-end gap-2">
                                  {canRefundSession(session.id) && currency != null && (
                                    <RefundButton
                                      access={['support:write', 'payments:write']}
                                      label={`${t('supportCases.refundSession')} ${fmt(remaining)} ${currency}`}
                                      size="sm"
                                      onClick={() => {
                                        setRefundSession(session);
                                        setRefundAmount((remaining / 100).toFixed(2));
                                      }}
                                    />
                                  )}
                                  <RemoveIconButton
                                    access="support:write"
                                    title={t('supportCases.removeSession')}
                                    onClick={() => {
                                      setRemoveSessionId(session.id);
                                    }}
                                  />
                                </div>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </div>
              {caseDetail.stationName != null && (
                <Row label={t('supportCases.station')}>{caseDetail.stationName}</Row>
              )}
            </CardContent>
          </Card>

          {/* Messages thread */}
          <MessageThread
            caseId={caseDetail.id}
            messages={caseDetail.messages}
            messagePage={messagePage}
            messageTotalPages={messageTotalPages}
            onMessagePageChange={setMessagePage}
            timezone={timezone}
            s3Configured={s3Status?.configured}
            supportAiEnabled={supportAiEnabled}
            onMessageSent={() => {
              // The new message is the newest: show page 1.
              setMessagePage(1);
              void queryClient.invalidateQueries({ queryKey: ['support-cases'] });
            }}
          />

          <EntityHistoryTab
            entityType="support_case"
            entityId={id ?? ''}
            title={t('audit.history')}
          />
        </div>

        {/* Sidebar controls */}
        <div className="space-y-4">
          <CaseInfoSidebar key={caseDetail.id} caseDetail={caseDetail} />
          <SupportCaseAiCard fields={caseDetail} timezone={timezone} />
          <SupportCaseInsights caseId={caseDetail.id} />
        </div>
      </div>

      <UnusableCardConfirm
        error={refundMutation.error}
        isPending={refundMutation.isPending}
        onConfirm={() => {
          const sent = refundMutation.variables;
          if (sent != null) {
            refundMutation.mutate({ ...sent, body: { ...sent.body, acceptUnusableCard: true } });
          }
        }}
        onCancel={refundMutation.reset}
      />

      <ConfirmDialog
        open={refundSession != null && unusableCardOf(refundMutation.error) == null}
        isPending={refundMutation.isPending}
        onOpenChange={(open) => {
          if (!open) {
            if (refundSession != null) refundTries.closed(refundPathOf(refundSession.id));
            setRefundSession(null);
            setRefundAmount('');
            setRefundError('');
          }
        }}
        title={t('supportCases.issueRefund')}
        closeOnly={refundSessionGone}
        description={t(
          refundSessionGone ? 'supportCases.refundSessionGone' : 'supportCases.confirmRefund',
        )}
        confirmLabel={t('supportCases.issueRefund')}
        confirmIcon={<RotateCcw className="h-4 w-4" />}
        onConfirm={handleRefundConfirm}
      >
        {!refundSessionGone && (
          <FormField
            id="support-case-refund-amount"
            label={t('supportCases.refundAmountLabel')}
            error={refundError !== '' ? refundError : undefined}
          >
            <DecimalInput
              id="support-case-refund-amount"
              decimalScale={2}
              value={refundAmount}
              onChange={(value) => {
                setRefundAmount(value);
                setRefundError('');
              }}
            />
          </FormField>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={removeSessionId != null}
        onOpenChange={(open) => {
          if (!open) setRemoveSessionId(null);
        }}
        title={t('supportCases.removeSession')}
        description={t('supportCases.confirmRemoveSession')}
        confirmLabel={t('supportCases.removeSession')}
        variant="destructive"
        onConfirm={() => {
          if (removeSessionId != null) {
            removeSessionMutation.mutate(removeSessionId);
          }
          setRemoveSessionId(null);
        }}
      />
    </DetailPage>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex items-start gap-2 text-sm">
      <span className="text-muted-foreground shrink-0 w-24">{label}</span>
      <div className="min-w-0 flex-1 wrap-anywhere">{children}</div>
    </div>
  );
}
