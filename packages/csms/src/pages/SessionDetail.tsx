// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { operatorSessionTone } from '@evtivity/lib/record-status';
import { operatorSessionLabel } from '@/lib/session-status-label';
import { canRefundPayment } from '@evtivity/lib/payment-refundable';
import { useState } from 'react';
import { useParams } from 'react-router';
import { useTab } from '@/hooks/use-tab';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { DetailPage } from '@/components/ui/detail-page';
import { EntityNavButtons } from '@/components/entity-nav-buttons';
import { CopyableId } from '@/components/copyable-id';
import { MeterValuesTable } from '@/components/MeterValuesTable';
import { SessionDetailsTab } from '@/components/session/SessionDetailsTab';
import type { SessionCost } from '@/components/session/SessionCostCard';
import { SessionGuestTab } from '@/components/session/SessionGuestTab';
import {
  SessionPaymentTab,
  type PaymentRecord,
  type TerminalAttention,
} from '@/components/session/SessionPaymentTab';
import type { NoPaymentReason } from '@/components/session/SessionNoPaymentReason';
import {
  SessionRebillCard,
  type RebillBlockedReason,
  type RebillStatus,
} from '@/components/session/SessionRebillCard';
import {
  SessionCheckBillingCard,
  type ImplausibleSession,
} from '@/components/session/SessionCheckBillingCard';
import { Badge } from '@/components/ui/badge';
import { Tooltip } from '@/components/ui/tooltip';
import { accountBillingState, isBilledOnAccount } from '@/lib/account-billing';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { SiteTimeZone } from '@/lib/site-timezone';
import { api } from '@/lib/api';
import { formatCents, formatDuration, formatEnergy } from '@/lib/formatting';
import { useUserTimezone } from '@/lib/timezone';
import { LoadingLogo } from '@/components/loading-logo';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { useHasCompanyWidePermission, useHasPermission } from '@/lib/auth';
import { ExplainButton } from '@/components/ai/ExplainButton';
import { StopButton } from '@/components/stop-button';
import { BillToButton } from '@/components/bill-to-button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { getErrorMessage } from '@/lib/error-message';
import { RecordInsight } from '@/components/ai/insights/RecordInsight';
import { RecordInsightsTab } from '@/components/ai/insights/RecordInsightsTab';
import { useCanSendOcppCommand } from '@/lib/ocpp-command-access';

interface GuestSessionInfo {
  sessionToken: string;
  guestEmail: string;
  status: string;
  preAuthAmountCents: number | null;
  provider: string | null;
  providerPaymentId: string | null;
  expiresAt: string;
  createdAt: string;
}

interface SessionDetailData {
  id: string;
  stationId: string;
  stationName: string | null;
  /** OCPP EVSE number of the session, null when unknown. */
  evseId?: number | null;
  /** The station is connected now. */
  stationOnline?: boolean;
  siteName: string | null;
  /** IANA time zone of the site. */
  siteTimezone?: string | null;
  driverId: string | null;
  driverName: string | null;
  transactionId: string | null;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  idleStartedAt: string | null;
  energyDeliveredWh: number | null;
  currentCostCents: number | null;
  finalCostCents: number | null;
  currency: string;
  stoppedReason: string | null;
  reservationId: string | null;
  reservationNumber?: number | null;
  freeVend: boolean | null;
  roaming?: { partnerId: string; partnerName: string; tokenUid: string | null } | null;
  billingMode?: 'card' | 'account' | null;
  billingFleetName?: string | null;
  /** Billed on the driver's own member invoice (a fleet that invoices each driver). */
  memberBilled?: boolean;
  invoiceId?: string | null;
  invoiceStatus?: string | null;
  checkBilling?: boolean;
  implausible?: ImplausibleSession['implausible'];
  implausibleDetails?: ImplausibleSession['implausibleDetails'];
  implausibleCheckedAt?: string | null;
  rebillStatus?: RebillStatus | null;
  rebillClaimedAt?: string | null;
  rebillable: boolean;
  rebillBlockedReason: RebillBlockedReason | null;
  rebillAmountCents: number | null;
  rebillPassesLimit: boolean;
  co2AvoidedKg: number | null;
  /** False without the right to see payments: every payment field is null then. */
  paymentVisible?: boolean;
  paymentRecord: PaymentRecord | null;
  /** Why there is no payment record, null when there is one. */
  noPaymentReason?: NoPaymentReason | null;
  guestSession: GuestSessionInfo | null;
  token: {
    id: string;
    idToken: string;
    tokenType: string;
    pncContract?: { id: number; pcid: string; status: 'active' | 'revoked' } | null;
  } | null;
  vehicle: {
    id: string;
    make: string | null;
    model: string | null;
    year: string | null;
    licensePlate?: string | null;
    autochargeEnabled?: boolean;
  } | null;
  deletedVehicleName?: string | null;
  vehicleCapture?: { value: string; type: string; source: string } | null;
  autocharge?: boolean;
  cost?: SessionCost | null;
  /** What the driver still owes after a failed or missing payment, in cents. */
  owedCents?: number | null;
  /** The part of the cost the payment provider has not answered for: not owed until it is known. */
  waitingCents?: number | null;
  /** The payment at a payment terminal has no answer for a day. */
  terminalAttention?: TerminalAttention | null;
  metadata: Record<string, unknown> | null;
}

export function SessionDetail(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const userTimezone = useUserTimezone();

  const [tab, setTab] = useTab('details');
  const canReadAudit = useHasPermission('audit:read');
  const canRefundPayments = useHasPermission('payments:write');
  // The stop-active-session route needs stations:write and sessions:write.
  const canStopSession = useCanSendOcppCommand()('RequestStopTransaction');
  const canEndSession = useHasPermission('sessions:write');
  // Account invoices span every site: moving a session between them needs all-site access.
  const canMoveBilling = useHasCompanyWidePermission('payments:write');
  const [billingConfirmOpen, setBillingConfirmOpen] = useState(false);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [stopConfirmOpen, setStopConfirmOpen] = useState(false);
  const [endConfirmOpen, setEndConfirmOpen] = useState(false);
  const { flags } = useFeatureFlags();
  const showInsightsTab = useHasPermission('aiInsights:read') && flags.aiInsightsEnabled;

  const {
    data: session,
    isLoading,
    error,
    refetch,
  } = useQuery<SessionDetailData>({
    queryKey: ['sessions', id],
    queryFn: () => api.get<SessionDetailData>(`/v1/sessions/${id ?? ''}`),
    enabled: id != null,
  });

  // Stops the session through the EVSE stop route the station page uses.
  const stopMutation = useMutation({
    mutationFn: (target: { stationId: string; evseId: number }) =>
      api.post<{ sessionId: string; transactionId: string }>(
        `/v1/stations/${target.stationId}/evses/${String(target.evseId)}/stop-active-session`,
        {},
      ),
    onSuccess: () => {
      toast({ variant: 'success', title: t('stations.stopSessionDispatched') });
    },
    onError: (err: unknown) => {
      toast({
        variant: 'destructive',
        title: getErrorMessage(err, t, 'stations.stopSessionFailed'),
      });
    },
    onSettled: () => {
      setStopConfirmOpen(false);
      // Also after a refusal: at a station that went offline the page offers End Session instead.
      void queryClient.invalidateQueries({ queryKey: ['sessions', id] });
    },
  });

  // Moves the unbilled account session between the fleet invoice and the member invoice.
  const billingMutation = useMutation({
    mutationFn: (recipient: 'fleet' | 'member') =>
      api.patch<{ moved: boolean }>(`/v1/sessions/${id ?? ''}/billing-recipient`, { recipient }),
    onSuccess: () => {
      toast({ variant: 'success', title: t('billingRecipient.moved') });
      void queryClient.invalidateQueries({ queryKey: ['sessions', id] });
    },
    onError: (err: unknown) => {
      toast({
        variant: 'destructive',
        title: getErrorMessage(err, t, 'billingRecipient.moveFailed'),
      });
    },
    onSettled: () => {
      setBillingConfirmOpen(false);
    },
  });

  // Ends the session in the CSMS, without its offline station.
  const endMutation = useMutation({
    mutationFn: (sessionId: string) =>
      api.post<{ sessionId: string; transactionId: string }>(`/v1/sessions/${sessionId}/end`, {}),
    onSuccess: () => {
      toast({ variant: 'success', title: t('sessions.endSessionRequested') });
      void queryClient.invalidateQueries({ queryKey: ['sessions', id] });
    },
    onError: (err: unknown) => {
      toast({
        variant: 'destructive',
        title: getErrorMessage(err, t, 'sessions.endSessionFailed'),
      });
    },
    onSettled: () => {
      setEndConfirmOpen(false);
    },
  });

  if (isLoading) {
    return (
      <div className="space-y-6">
        <LoadingLogo size="inline" />
      </div>
    );
  }

  if (session == null) {
    return (
      <DetailLoadError
        backTo="/sessions"
        title={t('nav.sessions')}
        error={error}
        onRetry={refetch}
      />
    );
  }

  const currency = session.currency;
  const payment = session.paymentRecord;
  const showPayment = session.paymentVisible !== false;
  const canRefund = canRefundPayments && payment != null && canRefundPayment(payment);
  const tokenMismatch =
    session.metadata != null &&
    typeof session.metadata === 'object' &&
    'reservationTokenMismatch' in session.metadata
      ? (session.metadata['reservationTokenMismatch'] as {
          expected: string | null;
          actual: string | null;
        })
      : null;
  // An active session at an online station with a known EVSE can be stopped by
  // a user who controls stations. At an offline station, which cannot take a
  // stop, a user who manages sessions can end it in the CSMS instead.
  const stationOffline = session.stationOnline === false;
  const canStop =
    canStopSession && session.status === 'active' && session.evseId != null && !stationOffline;
  const canEnd = canEndSession && session.status === 'active' && stationOffline;
  const timezone = session.siteTimezone ?? userTimezone;
  const explainContext =
    id == null ? null : { kind: 'session' as const, id, label: session.stationName };

  return (
    <SiteTimeZone timezone={session.siteTimezone ?? null}>
      <DetailPage
        backTo="/sessions"
        title={t('sessions.title')}
        subtitle={<CopyableId id={id ?? ''} />}
        badges={
          <>
            <Badge variant={operatorSessionTone(session)}>{operatorSessionLabel(t, session)}</Badge>
            {session.rebillStatus === 'manual' && session.invoiceId == null && (
              <Badge variant="warning">{t('sessions.manualBilling')}</Badge>
            )}
            {session.checkBilling === true && (
              <Badge variant="warning">{t('sessions.checkBilling.badge')}</Badge>
            )}
            {isBilledOnAccount(session) && (
              <Badge
                variant="info"
                className="max-w-full whitespace-normal"
                data-testid="session-billing-badge"
              >
                {t(
                  session.memberBilled === true ? 'sessions.billedToMember' : 'sessions.billedTo',
                  {
                    fleet: session.billingFleetName ?? '',
                  },
                )}
                {showPayment &&
                  ` · ${t(`sessions.billingState.${accountBillingState(session.invoiceStatus)}`)}`}
              </Badge>
            )}
            {tokenMismatch != null && (
              <Tooltip
                content={t('sessions.reservationTokenMismatchTooltip')}
                triggerClassName="max-w-full"
              >
                <Badge variant="warning" className="max-w-full whitespace-normal">
                  {t('sessions.reservationTokenMismatch')}
                </Badge>
              </Tooltip>
            )}
            {(session.status === 'failed' || session.status === 'faulted') &&
              explainContext != null && <ExplainButton context={explainContext} />}
          </>
        }
        nav={<EntityNavButtons resource="sessions" basePath="/sessions" currentId={id} />}
        actions={
          <>
            {canStop && (
              <StopButton
                access={canStopSession}
                label={t('sessions.stopSession')}
                size="header"
                onClick={() => {
                  setStopConfirmOpen(true);
                }}
              />
            )}
            {canEnd && (
              <StopButton
                access={canEndSession}
                label={t('sessions.endSession')}
                size="header"
                onClick={() => {
                  setEndConfirmOpen(true);
                }}
              />
            )}
            {canMoveBilling &&
              isBilledOnAccount(session) &&
              session.invoiceId == null &&
              session.driverId != null && (
                <BillToButton
                  access={canMoveBilling}
                  recipient={session.memberBilled === true ? 'fleet' : 'member'}
                  size="header"
                  onClick={() => {
                    setBillingConfirmOpen(true);
                  }}
                />
              )}
          </>
        }
      >
        {canMoveBilling && (
          <ConfirmDialog
            open={billingConfirmOpen}
            onOpenChange={setBillingConfirmOpen}
            title={
              session.memberBilled === true
                ? t('billingRecipient.toFleetTitle')
                : t('billingRecipient.toDriverTitle')
            }
            description={
              session.memberBilled === true
                ? t('billingRecipient.sessionToFleetDescription', {
                    fleet: session.billingFleetName ?? '',
                  })
                : t('billingRecipient.sessionToDriverDescription', {
                    driver: session.driverName ?? '',
                  })
            }
            confirmLabel={
              session.memberBilled === true
                ? t('billingRecipient.billToFleet')
                : t('billingRecipient.billToDriver')
            }
            isPending={billingMutation.isPending}
            onConfirm={() => {
              billingMutation.mutate(session.memberBilled === true ? 'fleet' : 'member');
              return false;
            }}
          />
        )}

        {canStop && (
          <ConfirmDialog
            open={stopConfirmOpen}
            onOpenChange={setStopConfirmOpen}
            title={t('sessions.stopSessionConfirmTitle')}
            description={t('sessions.stopSessionConfirmDescription', {
              station: session.stationName ?? '',
              evseId: String(session.evseId),
            })}
            confirmLabel={t('sessions.stopSession')}
            isPending={stopMutation.isPending}
            onConfirm={() => {
              if (session.evseId != null) {
                stopMutation.mutate({ stationId: session.stationId, evseId: session.evseId });
              }
              // The question stays, with its button at work, until the station has answered.
              return false;
            }}
          />
        )}

        {canEnd && id != null && (
          <ConfirmDialog
            open={endConfirmOpen}
            onOpenChange={setEndConfirmOpen}
            title={t('sessions.endSessionConfirmTitle')}
            description={
              session.currentCostCents != null
                ? t('sessions.endSessionConfirmDescriptionWithCost', {
                    station: session.stationName ?? '',
                    energy: formatEnergy(session.energyDeliveredWh ?? 0),
                    cost: formatCents(session.currentCostCents, session.currency),
                  })
                : t('sessions.endSessionConfirmDescription', {
                    station: session.stationName ?? '',
                    energy: formatEnergy(session.energyDeliveredWh ?? 0),
                  })
            }
            confirmLabel={t('sessions.endSession')}
            isPending={endMutation.isPending}
            onConfirm={() => {
              endMutation.mutate(id);
              return false;
            }}
          />
        )}

        {id != null && showInsightsTab && (
          <RecordInsight
            filter={{ sessionId: id }}
            onOpen={() => {
              setTab('ai-insights');
            }}
          />
        )}

        <Tabs value={tab === 'payment' && !showPayment ? 'details' : tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
            <TabsTrigger value="meter-values">{t('sessions.meterValuesTab')}</TabsTrigger>
            {showPayment && <TabsTrigger value="payment">{t('sessions.payment')}</TabsTrigger>}
            {session.guestSession != null && (
              <TabsTrigger value="guest">{t('sessions.guestSessionTab')}</TabsTrigger>
            )}
            {showInsightsTab && (
              <TabsTrigger value="ai-insights">{t('aiInsights.list.title')}</TabsTrigger>
            )}
            {canReadAudit && <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>}
          </TabsList>

          <TabsContent value="details">
            {/* First: it explains the Check Billing badge of the header. */}
            <SessionCheckBillingCard session={session} timezone={timezone} />
            <SessionDetailsTab
              session={session}
              sessionId={id ?? ''}
              currency={currency}
              timezone={timezone}
              formatCents={formatCents}
              formatDuration={formatDuration}
            />
            <SessionRebillCard session={session} />
          </TabsContent>

          <TabsContent value="meter-values">
            <MeterValuesTable
              queryKey={['sessions', id ?? '', 'meter-values']}
              url={`/v1/sessions/${id ?? ''}/meter-values`}
              description={t('sessions.meterValuesDescription')}
            />
          </TabsContent>

          <TabsContent value="payment">
            <SessionPaymentTab
              sessionId={id ?? ''}
              payment={payment}
              canRefund={canRefund}
              formatCents={formatCents}
              timezone={timezone}
              owed={
                (session.owedCents ?? 0) > 0
                  ? {
                      cents: session.owedCents ?? 0,
                      currency,
                      invoiceId: session.invoiceId ?? null,
                      invoiceable: session.status === 'completed',
                      driverId: session.driverId ?? null,
                      costCents: session.finalCostCents ?? session.owedCents ?? 0,
                    }
                  : null
              }
              waitingCents={session.waitingCents ?? 0}
              costCents={session.status === 'completed' ? (session.finalCostCents ?? 0) : 0}
              terminal={session.terminalAttention ?? null}
              invoiceId={session.invoiceId ?? null}
              paidInvoiceId={
                payment != null && session.invoiceStatus === 'paid' && payment.status === 'failed'
                  ? (session.invoiceId ?? null)
                  : null
              }
              noPaymentReason={
                session.noPaymentReason != null
                  ? {
                      reason: session.noPaymentReason,
                      fleetName: session.billingFleetName ?? null,
                      memberBilled: session.memberBilled === true,
                      invoiceId: session.invoiceId ?? null,
                      onOpenGuestTab: () => {
                        setTab('guest');
                      },
                    }
                  : null
              }
            />
          </TabsContent>

          {session.guestSession != null && (
            <TabsContent value="guest">
              <SessionGuestTab
                guest={session.guestSession}
                showPayment={showPayment}
                currency={currency}
                timezone={timezone}
                formatCents={formatCents}
              />
            </TabsContent>
          )}

          {showInsightsTab && id != null && (
            <TabsContent value="ai-insights">
              <RecordInsightsTab filter={{ sessionId: id }} />
            </TabsContent>
          )}
          <TabsContent value="history">
            <EntityHistoryTab entityType="session" entityId={id ?? ''} />
          </TabsContent>
        </Tabs>
      </DetailPage>
    </SiteTimeZone>
  );
}
