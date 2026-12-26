// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useParams, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Check,
  Clock,
  Info,
  Pause,
  ReceiptText,
  Zap,
} from 'lucide-react';
import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorState } from '@/components/ui/content-state';
import { CostLines, type SessionCostLine } from '@/components/CostLines';
import { SessionNotes } from '@/components/SessionNotes';
import { StatTile } from '@/components/StatTile';
import {
  GuestReceiptEmail,
  guestPaymentText,
  useTimeLeft,
  type GuestPayment,
} from '@/components/GuestSessionPayment';
import { useToast } from '@/components/ui/toast';
import { AuthBranding, AuthFooter, useAuthBranding } from '@/components/AuthBranding';
import { SessionCharts } from '@/components/SessionCharts';
import { api, ApiError } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { readStartKey } from '@/lib/guest-start-key';
import { costContainsTax } from '@evtivity/lib/price-display';
import { formatCents, formatEnergy, formatDate } from '@/lib/utils';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { StopButton } from '@/components/stop-button';
import type { SessionEndReason } from '@evtivity/lib/session-end-reason';

interface GuestSessionStatus {
  status: string;
  stationOcppId: string;
  evseId: number;
  /** The unit (charger box) of the EVSE on a station with units, null otherwise. */
  unitName?: string | null;
  isSimulator?: boolean;
  energyDeliveredWh?: string | null;
  currentCostCents?: number | null;
  finalCostCents?: number | null;
  taxCents?: number | null;
  costLines?: SessionCostLine[] | null;
  currency?: string;
  /** Free vend: the session costs nothing. */
  isFree?: boolean;
  /** Why the session ended or never started. */
  endReason?: SessionEndReason | null;
  /** Until when the cable must be plugged in, while the start waits for it. */
  startExpiresAt?: string | null;
  stationOnline?: boolean;
  payment?: GuestPayment | null;
  /** Where the receipt goes, the name part shortened. */
  receiptEmail?: string | null;
  /** True when the charging session ended faulted (unbilled). */
  faulted?: boolean;
  startedAt?: string | null;
  endedAt?: string | null;
  idleStartedAt?: string | null;
  /** Who paused a running session, null while it charges. */
  pausedBy?: 'vehicle' | 'charger' | null;
  idleFeeStartsAt?: string | null;
  /** Transaction limit the station reported reaching (cost: the hold amount). */
  limitReached?: 'cost' | 'energy' | 'time' | null;
}

/** Ends the guest did not ask for and that call for a look at the car or charger. */
const ENDED_BY_FAULT = new Set<string>(['fault', 'emergency_stop', 'power_loss', 'charger']);

function statusLabel(status: string, t: (key: string) => string): string {
  switch (status) {
    case 'pending_payment':
      return t('status.pendingPayment');
    case 'payment_authorized':
      return t('status.paymentAuthorized');
    case 'charging':
      return t('status.charging');
    case 'completed':
      return t('status.completed');
    case 'failed':
      return t('status.failed');
    case 'expired':
      return t('status.expired');
    default:
      return status;
  }
}

function useElapsedTime(startedAt: string | null | undefined, isActive: boolean): string {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!isActive || startedAt == null) return;
    const interval = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(interval);
    };
  }, [isActive, startedAt]);

  if (startedAt == null) return 'n/a';
  const ms = (isActive ? now : Date.now()) - new Date(startedAt).getTime();
  if (ms < 0) return 'n/a';
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${String(hours)}h ${String(minutes)}m`;
  return `${String(minutes)}m ${String(seconds)}s`;
}

function formatStaticDuration(
  startedAt: string | null | undefined,
  endedAt: string | null | undefined,
): string {
  if (startedAt == null || endedAt == null) return 'n/a';
  const ms = new Date(endedAt).getTime() - new Date(startedAt).getTime();
  if (ms < 0) return 'n/a';
  const totalMinutes = Math.round(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return `${String(hours)}h ${String(minutes)}m`;
  return `${String(minutes)}m`;
}

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

export function GuestSession(): React.JSX.Element {
  const { t } = useTranslation();
  const { sessionToken } = useParams<{ sessionToken: string }>();
  const navigate = useNavigate();
  const [stopping, setStopping] = useState(false);
  const [showStopConfirm, setShowStopConfirm] = useState(false);
  const [showReceiptDialog, setShowReceiptDialog] = useState(true);
  const { companyName, companyLogo, branding } = useAuthBranding();
  const { toast } = useToast();

  const {
    data: session,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['guest-session', sessionToken],
    queryFn: () => api.get<GuestSessionStatus>(`/v1/portal/guest/status/${sessionToken ?? ''}`),
    enabled: sessionToken != null,
    refetchInterval: (query) => {
      if (isNotFound(query.state.error)) return false;
      const last = query.state.data;
      const status = last?.status;
      if (status === 'completed' || status === 'failed' || status === 'expired') {
        // The session ended before its payment is final: ask on until it is.
        return last?.payment?.state === 'settling' ? 5000 : false;
      }
      return 5000;
    },
  });

  const { data: powerHistory } = useQuery({
    queryKey: ['guest-power-history', sessionToken],
    queryFn: () =>
      api.get<{ data: Array<{ timestamp: string; powerW: number }> }>(
        `/v1/portal/guest/power-history/${sessionToken ?? ''}`,
      ),
    enabled:
      sessionToken != null && (session?.status === 'charging' || session?.status === 'completed'),
    refetchInterval: () => {
      const status = session?.status;
      if (status === 'completed' || status === 'failed' || status === 'expired') return false;
      return 10000;
    },
  });

  const { data: energyHistory } = useQuery({
    queryKey: ['guest-energy-history', sessionToken],
    queryFn: () =>
      api.get<{ data: Array<{ timestamp: string; energyWh: number }> }>(
        `/v1/portal/guest/energy-history/${sessionToken ?? ''}`,
      ),
    enabled:
      sessionToken != null && (session?.status === 'charging' || session?.status === 'completed'),
    refetchInterval: () => {
      const status = session?.status;
      if (status === 'completed' || status === 'failed' || status === 'expired') return false;
      return 10000;
    },
  });

  const isCharging = session?.status === 'charging';
  const isActive = isCharging || session?.status === 'payment_authorized';
  const elapsed = useElapsedTime(session?.startedAt ?? null, isActive);
  const timeLeft = useTimeLeft(isActive && !isCharging ? session.startExpiresAt : null);

  async function handleStop(): Promise<boolean> {
    if (sessionToken == null) return false;
    setStopping(true);
    try {
      await api.post(`/v1/portal/guest/stop/${sessionToken}`, {});
    } catch (err) {
      console.warn('Guest session stop request failed', err);
      // Stop request failed (network etc.). Drop the spinner so the user can
      // try again. If the OCPP RequestStopTransaction was actually dispatched
      // the polling effect below will still flip the status when it completes.
      setStopping(false);
      toast({ variant: 'destructive', title: getErrorMessage(err, t, 'guestSession.stopFailed') });
      return true;
    }
    // Keep the confirm dialog open with the spinner until the session
    // actually transitions to a terminal status. The polling effect resets
    // both `stopping` and `showStopConfirm` when that happens, which lets
    // the completed receipt dialog take over.
    return false;
  }

  // When the stop request was sent and the session reaches a terminal status,
  // close the confirm dialog so the receipt dialog can render.
  useEffect(() => {
    if (!stopping) return;
    const terminal =
      session?.status === 'completed' ||
      session?.status === 'failed' ||
      session?.status === 'expired';
    if (terminal) {
      setStopping(false);
      setShowStopConfirm(false);
    }
  }, [session?.status, stopping]);

  // Safety timeout. If the station never acks (offline, dropped command, etc.)
  // clear the spinner and surface a toast so the user can retry.
  useEffect(() => {
    if (!stopping) return;
    const timer = setTimeout(() => {
      setStopping(false);
      setShowStopConfirm(false);
      toast({ variant: 'warning', title: t('guestSession.stopTimeout') });
    }, 30000);
    return () => {
      clearTimeout(timer);
    };
  }, [stopping, toast, t]);

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <p className="text-muted-foreground">{t('guestSession.loadingSession')}</p>
      </div>
    );
  }

  // A failed refresh keeps the values and Stop; the note below says they are old. A link that
  // stopped working (the guest corrected the email address) shows nothing any more.
  const missing = isNotFound(error);
  if (session == null || missing) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center p-4">
        <AuthBranding companyName={companyName} companyLogo={companyLogo} />
        <Card className="w-full max-w-sm">
          <CardContent className="p-6">
            {missing ? (
              <ErrorState className="py-0" message={t('guestSession.notFound')} />
            ) : (
              <ErrorState
                className="py-0"
                message={getErrorMessage(error, t, 'guestSession.sessionError')}
                onRetry={() => void refetch()}
              />
            )}
          </CardContent>
        </Card>
        <AuthFooter companyName={companyName} branding={branding} />
      </div>
    );
  }

  const isDone = session.status === 'completed';
  const isFailed = session.status === 'failed' || session.status === 'expired';
  const isIdle = isCharging && (session.idleStartedAt != null || session.pausedBy != null);

  const statusClass = isIdle
    ? 'bg-warning text-warning-foreground'
    : isCharging
      ? 'bg-success text-success-foreground'
      : isFailed
        ? 'bg-destructive text-destructive-foreground'
        : isDone
          ? 'bg-primary text-primary-foreground'
          : 'bg-warning text-warning-foreground';

  const StatusIcon = isIdle ? Pause : isCharging ? Zap : isFailed ? AlertCircle : Check;

  const costCents = session.finalCostCents ?? session.currentCostCents;

  return (
    <div className="flex min-h-screen flex-col items-center justify-center p-4">
      <AuthBranding
        companyName={companyName}
        companyLogo={companyLogo}
        linkTo={`/charge/${session.stationOcppId}/${String(session.evseId)}`}
      />

      <div className="w-full max-w-sm space-y-4">
        {/* Status badge */}
        <div className="text-center space-y-2">
          <div
            className={`inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-xl font-bold ${statusClass}${isCharging ? ' animate-status-pulse' : isFailed ? ' animate-flash' : ''}`}
          >
            <StatusIcon className="h-5 w-5" />
            {isIdle
              ? t(session.pausedBy === 'charger' ? 'status.suspended_evse' : 'sessionDetail.idle')
              : statusLabel(session.status, t)}
          </div>
          {session.unitName != null && (
            <p className="text-sm font-medium" data-testid="guest-unit-name">
              {session.unitName}
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            {t('guest.stationPort', { stationId: session.stationOcppId, evseId: session.evseId })}
          </p>
          <SessionNotes
            active={isActive}
            pausedBy={session.pausedBy}
            limitReached={session.limitReached}
            idleFeeStartsAt={session.idleFeeStartsAt}
          />
        </div>

        {isError && (
          <Alert variant="warning" role="status" data-testid="guest-connection-lost">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{t('guestSession.connectionLost')}</AlertDescription>
          </Alert>
        )}
        {isActive && session.stationOnline === false && (
          <Alert variant="warning" role="status" data-testid="guest-station-offline">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{t('guestSession.stationOffline')}</AlertDescription>
          </Alert>
        )}

        {/* Why it ended, or why it never started */}
        {(isDone || isFailed) && (session.endReason != null || session.faulted === true) && (
          <Alert
            variant={isFailed || ENDED_BY_FAULT.has(session.endReason ?? '') ? 'warning' : 'info'}
            role="status"
            className="items-start"
            data-testid="guest-end-reason"
          >
            <Info className="mt-0.5 h-4 w-4" />
            <AlertDescription>
              {session.endReason != null && <p>{t(`sessionEndReason.${session.endReason}`)}</p>}
              {session.faulted === true && <p>{t('guestSession.faultedNotice')}</p>}
            </AlertDescription>
          </Alert>
        )}

        {/* Stats grid */}
        <div className="grid grid-cols-3 gap-3">
          <StatTile
            icon={Clock}
            label={t('guestSession.duration')}
            value={isActive ? elapsed : formatStaticDuration(session.startedAt, session.endedAt)}
          />
          <StatTile
            icon={ReceiptText}
            testId="guest-cost"
            label={
              costContainsTax(costCents, session.taxCents)
                ? t(isDone ? 'guestSession.totalCostInclTax' : 'guestSession.estimatedCostInclTax')
                : t(isDone ? 'guestSession.totalCost' : 'guestSession.estimatedCost')
            }
            value={
              session.isFree === true
                ? t('sessionDetail.free')
                : session.currency != null
                  ? formatCents(costCents, session.currency)
                  : 'n/a'
            }
          />
          <StatTile
            icon={Zap}
            label={t('guestSession.energyDelivered')}
            value={formatEnergy(session.energyDeliveredWh)}
          />
        </div>

        {session.payment != null && (
          <p className="text-center text-sm" role="status" data-testid="guest-payment">
            {guestPaymentText(session.payment, t)}
          </p>
        )}
        {isActive && session.receiptEmail != null && sessionToken != null && (
          <GuestReceiptEmail
            sessionToken={sessionToken}
            startKey={readStartKey(session.stationOcppId, session.evseId)}
            address={session.receiptEmail}
          />
        )}

        {/* Charts */}
        {(isActive || isDone) && (
          <SessionCharts
            powerData={powerHistory?.data ?? []}
            energyData={energyHistory?.data ?? []}
            energyDeliveredWh={session.energyDeliveredWh ?? null}
          />
        )}

        {/* Session details (only show once charging has started) */}
        {(isCharging || isDone || isFailed) && (
          <Card>
            <CardContent className="p-4">
              <DescriptionList>
                {session.startedAt != null && (
                  <DescriptionItem label={t('guestSession.started')}>
                    {formatDate(session.startedAt)}
                  </DescriptionItem>
                )}
                {session.endedAt != null && (
                  <DescriptionItem label={t('guestSession.ended')}>
                    {formatDate(session.endedAt)}
                  </DescriptionItem>
                )}
                {session.currency != null && (
                  <CostLines lines={session.costLines} currency={session.currency} />
                )}
              </DescriptionList>
            </CardContent>
          </Card>
        )}

        {/* Stop button */}
        {isCharging && (
          <StopButton
            size="lg"
            fullWidth
            label={t('guestSession.stopCharging')}
            pending={stopping}
            onClick={() => {
              setShowStopConfirm(true);
            }}
          />
        )}

        {/* Back button (terminal states only) */}
        {(isDone || isFailed) && (
          <Button
            variant="outline"
            className="w-full"
            size="lg"
            onClick={() => {
              void navigate(`/charge/${session.stationOcppId}/${String(session.evseId)}`);
            }}
          >
            <ArrowLeft className="mr-2 h-5 w-5" />
            {t('common.back')}
          </Button>
        )}

        <ConfirmDialog
          open={showStopConfirm}
          onOpenChange={(open) => {
            // Block dismissing while we wait for the stop to complete --
            // the spinner is the only feedback the user has that the
            // RequestStopTransaction is in flight.
            if (stopping && !open) return;
            setShowStopConfirm(open);
          }}
          title={t('guestSession.stopCharging')}
          description={t('sessionDetail.stopConfirmation')}
          confirmLabel={stopping ? t('guestSession.stopping') : t('guestSession.stopCharging')}
          onConfirm={async () => handleStop()}
          variant="destructive"
          isPending={stopping}
        />

        {isDone && (
          <ConfirmDialog
            open={showReceiptDialog}
            onOpenChange={setShowReceiptDialog}
            title={t('status.completed')}
            description={
              session.payment != null
                ? guestPaymentText(session.payment, t)
                : t('guestSession.receiptMessageFree')
            }
            confirmLabel={t('common.ok')}
            // The page behind keeps the cost, the energy and the reason.
            onConfirm={() => undefined}
            hideCancel
          />
        )}

        {isActive && !isCharging && (
          <Card>
            <CardContent className="space-y-1 p-6 text-center" data-testid="guest-plug-in">
              <p className="text-sm font-medium">{t('guestSession.plugIn')}</p>
              <p className="text-sm text-muted-foreground">
                {timeLeft != null
                  ? t(
                      session.payment != null
                        ? 'guestSession.plugInTimeLeft'
                        : 'guestSession.plugInTimeLeftFree',
                      { time: timeLeft },
                    )
                  : t('guestSession.waitingForCharger')}
              </p>
            </CardContent>
          </Card>
        )}
      </div>

      <AuthFooter companyName={companyName} branding={branding} />
    </div>
  );
}
