// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PageHeader } from '@/components/PageHeader';
import { useState, useEffect } from 'react';
import { Link, useParams, useNavigate, useLocation } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  Zap,
  Clock,
  ReceiptText,
  MapPin,
  Pause,
  AlertCircle,
  Check,
  Leaf,
  CalendarClock,
  ChevronRight,
} from 'lucide-react';
import { CopyableId } from '@/components/copyable-id';
import { Button } from '@/components/ui/button';
import { CostLines, type SessionCostLine } from '@/components/CostLines';
import { StatTile } from '@/components/StatTile';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { LinkCard } from '@/components/ui/link-card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ErrorCard } from '@/components/ui/error-card';
import { RadioCard } from '@/components/ui/radio';
import { useToast } from '@/components/ui/toast';
import { SessionCharts } from '@/components/SessionCharts';
import { SessionVehicleCard, type SessionVehicleCapture } from '@/components/SessionVehicleCard';
import { ReportIssue } from '@/components/ReportIssue';
import { api } from '@/lib/api';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import { getErrorMessage } from '@/lib/error-message';
import {
  formatCents,
  formatEnergy,
  formatDate,
  formatDistance,
  formatNumber,
  formatTaxPercent,
} from '@/lib/utils';
import { usePriceDisplay } from '@/hooks/use-price-display';
import { useAuth } from '@/lib/auth';
import { SessionNotes } from '@/components/SessionNotes';
import { useDriverTimezone } from '@/lib/timezone';
import { LoadingLogo } from '@/components/loading-logo';
import type { SessionAccountBilling } from '@/lib/fleet-billing';
import { isUnchargedSession, sessionDisplayCostCents } from '@evtivity/lib/session-cost';
import { sessionEndReason } from '@evtivity/lib/session-end-reason';
import { useChargingPointPath } from '@/hooks/use-charging-point-path';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { StopButton } from '@/components/stop-button';
import { PressArea } from '@/components/ui/press-area';

/** Longer than the API's 35 s wait for the station's stop answer plus the session end. */
const STOP_SAFETY_TIMEOUT_MS = 50_000;

interface SessionDetailData {
  id: string;
  transactionId: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  energyDeliveredWh: string | null;
  currentCostCents: number | null;
  // Net amount and tax contained in the cost, split per tariff as billed.
  // Null when the cost contains no tax or the split is not known.
  netCents: number | null;
  taxCents: number | null;
  // Null when tariffs with different tax rates applied.
  taxRate: string | null;
  finalCostCents: number | null;
  /** Free charging: no price applies and no card is held. */
  isFree?: boolean;
  costLines?: SessionCostLine[] | null;
  currency: string;
  meterStart: number | null;
  meterStop: number | null;
  stoppedReason: string | null;
  stationName: string | null;
  siteName: string | null;
  unitName?: string | null;
  evseId?: number | null;
  connectorId?: number | null;
  connectorType?: string | null;
  siteAddress: string | null;
  siteCity: string | null;
  siteState: string | null;
  updatedAt: string | null;
  idleStartedAt: string | null;
  /** Who paused a running session, null while it charges. */
  pausedBy?: 'vehicle' | 'charger' | null;
  idleFeeStartsAt?: string | null;
  /** Transaction limit the station reported reaching (it then suspends charging). */
  limitReached?: 'cost' | 'energy' | 'time' | null;
  currentPowerW: number | null;
  batteryPercent: number | null;
  co2AvoidedKg: number | null;
  payment: {
    status: string;
    preAuthAmountCents: number | null;
    capturedAmountCents: number | null;
    refundedAmountCents?: number;
    currency: string;
  } | null;
  reservationId: string | null;
  /** Set when the session is billed to a fleet (charge on account). */
  accountBilling?: SessionAccountBilling | null;
  token: { idToken: string; tokenType: string } | null;
  vehicle: {
    id: string;
    make: string | null;
    model: string | null;
    year: string | null;
    vin?: string | null;
    evccid?: string | null;
    autochargeEnabled?: boolean;
    efficiencyMiPerKwh: number;
  } | null;
  /** The vehicle id the charger sent at the start (Autocharge). */
  vehicleCapture?: SessionVehicleCapture | null;
  /** The session was started by an Autocharge vehicle. */
  autocharge?: boolean;
  /** Autocharge is on at the session's site. */
  autochargeAvailable?: boolean;
}

interface DriverVehicle {
  id: string;
  make: string | null;
  model: string | null;
  year: string | null;
}

interface PowerHistoryResponse {
  data: Array<{ timestamp: string; powerW: number }>;
}

interface EnergyHistoryResponse {
  data: Array<{ timestamp: string; energyWh: number }>;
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

export function SessionDetail(): React.JSX.Element {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const fromCharge = (location.state as { fromCharge?: boolean } | null)?.fromCharge === true;
  const timezone = useDriverTimezone();
  const distanceUnit = useAuth((s) => s.driver?.distanceUnit ?? 'miles');
  const priceDisplay = usePriceDisplay();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [showStopConfirm, setShowStopConfirm] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [showVehicleDialog, setShowVehicleDialog] = useState(false);
  const [pendingVehicleId, setPendingVehicleId] = useState<string | null>(null);

  const { data: session, isLoading } = useQuery({
    queryKey: ['portal-session', id],
    queryFn: () => api.get<SessionDetailData>(`/v1/portal/sessions/${id ?? ''}`),
    enabled: id != null,
    refetchInterval: (query) => {
      const last = query.state.data;
      if (last == null) return false;
      if (last.status === 'active') return 5000;
      // The session ended before its payment is final: ask on until it is, slowly
      // after a few minutes (a payment that waits for the operator).
      if (last.payment?.status !== 'pre_authorized' || last.endedAt == null) return false;
      return Date.now() - new Date(last.endedAt).getTime() < 180_000 ? 5000 : 60_000;
    },
  });

  const isActive = session?.status === 'active';
  const isIdle = isActive && (session.idleStartedAt != null || session.pausedBy != null);

  const { data: powerHistory } = useQuery({
    queryKey: ['portal-session-power', id],
    queryFn: () => api.get<PowerHistoryResponse>(`/v1/portal/sessions/${id ?? ''}/power-history`),
    enabled: id != null && isActive,
    refetchInterval: isActive ? 10000 : false,
  });

  const { data: energyHistory } = useQuery({
    queryKey: ['portal-session-energy', id],
    queryFn: () => api.get<EnergyHistoryResponse>(`/v1/portal/sessions/${id ?? ''}/energy-history`),
    enabled: id != null && isActive,
    refetchInterval: isActive ? 10000 : false,
  });

  const { data: driverVehicles } = useQuery({
    queryKey: ['portal-vehicles'],
    queryFn: () => api.get<DriverVehicle[]>('/v1/portal/vehicles'),
    enabled: showVehicleDialog,
  });

  const setVehicleMutation = useMutation({
    mutationFn: (vehicleId: string | null) =>
      api.patch(`/v1/portal/sessions/${id ?? ''}/vehicle`, { vehicleId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['portal-session', id] });
      setShowVehicleDialog(false);
    },
    onError: () => {
      toast({ variant: 'destructive', title: t('sessionDetail.vehicleUpdateFailed') });
    },
  });

  const { data: features } = usePortalFeatures();

  const stopMutation = useMutation({
    mutationFn: () => api.post(`/v1/portal/chargers/sessions/${id ?? ''}/stop`, {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['portal-session', id] });
      void queryClient.invalidateQueries({ queryKey: ['portal-active-sessions'] });
    },
    onError: (err: unknown) => {
      setStopping(false);
      setShowStopConfirm(false);
      // The station refused the stop (SESSION_STOP_REJECTED), is offline
      // (SESSION_STOP_QUEUED) or did not answer (STATION_TIMEOUT): the API code says which.
      toast({
        variant: 'destructive',
        title: getErrorMessage(err, t, 'sessionDetail.stopFailed'),
      });
    },
  });

  // Hold the spinner until the polled session.status transitions out of 'active'
  // (mirrors the guest flow). The mutation only confirms the API accepted the
  // request; the actual stop happens after the OCPP roundtrip.
  useEffect(() => {
    if (!stopping) return;
    if (session != null && session.status !== 'active') {
      setStopping(false);
      setShowStopConfirm(false);
    }
  }, [session?.status, stopping]);

  // Safety timeout. If the session does not end after the station accepted the
  // stop, clear the spinner and surface a toast so the user can retry. It runs
  // longer than the API's 35 s wait for the station's answer
  // (STOP_SAFETY_TIMEOUT_MS), so a rejection or timeout the API reports shows
  // its own toast first.
  useEffect(() => {
    if (!stopping) return;
    const timer = setTimeout(() => {
      setStopping(false);
      setShowStopConfirm(false);
      toast({ variant: 'warning', title: t('sessionDetail.stopTimeout') });
    }, STOP_SAFETY_TIMEOUT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [stopping, toast, t]);

  const elapsed = useElapsedTime(session?.startedAt, isActive);
  const chargingPointPath = useChargingPointPath();

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (session == null) {
    return <ErrorCard message={t('sessionDetail.notFound')} />;
  }

  const endReason = isActive ? null : sessionEndReason(session.stoppedReason);
  // Site / Station / Unit / EVSE / Connector type on one line.
  const chargingPoint = chargingPointPath(session);

  // A faulted or failed session that cost nothing was not charged (shared rule:
  // @evtivity/lib/session-cost). "Free" only for free charging: a paid session that has
  // cost nothing yet shows its amount.
  const costCents = sessionDisplayCostCents(session);
  const cost = isUnchargedSession(session)
    ? t('common.notCharged')
    : // A session without a tariff has no cost at all.
      (costCents ?? 0) === 0 && session.isFree === true
      ? t('sessionDetail.free')
      : formatCents(costCents, session.currency);
  // Costs include tax. The API splits out the tax they contain per tariff, as
  // billed: shown below the total (gross display), or as the net amount plus
  // the tax above it (net display).
  const { netCents, taxCents } = session;
  const hasTaxSplit = netCents != null && taxCents != null;
  const taxPercent = session.taxRate != null ? formatTaxPercent(Number(session.taxRate)) : null;
  const costLabel = hasTaxSplit
    ? t(isActive ? 'sessionDetail.costInclTax' : 'sessionDetail.totalCostInclTax')
    : t(isActive ? 'sessionDetail.cost' : 'sessionDetail.totalCost');
  const energy = formatEnergy(session.energyDeliveredWh);
  const efficiency = session.vehicle?.efficiencyMiPerKwh ?? 3.5;
  const miles = formatDistance(session.energyDeliveredWh, efficiency, distanceUnit);
  const vehicleLabel =
    session.vehicle != null
      ? [session.vehicle.make, session.vehicle.model]
          .filter((v) => v != null && v !== '')
          .join(' ') +
        (session.vehicle.year != null && session.vehicle.year !== ''
          ? ` (${session.vehicle.year})`
          : '')
      : null;

  const isFaulted = session.status === 'faulted' || session.status === 'failed';

  const statusClass = isIdle
    ? 'bg-warning text-warning-foreground'
    : isActive
      ? 'bg-success text-success-foreground'
      : isFaulted
        ? 'bg-destructive text-destructive-foreground'
        : 'bg-primary text-primary-foreground';

  const StatusIcon = isActive && !isIdle ? Zap : isIdle ? Pause : isFaulted ? AlertCircle : Check;

  const statusLabel = isIdle
    ? t(session.pausedBy === 'charger' ? 'status.suspended_evse' : 'sessionDetail.idle')
    : isActive
      ? t('sessionDetail.charging')
      : t(`sessionStatus.${session.status}`, { defaultValue: session.status });

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('sessionDetail.title')}
        subtitle={<CopyableId id={id ?? ''} />}
        onBack={() => {
          if (fromCharge) {
            void navigate('/');
          } else {
            void navigate(-1);
          }
        }}
      />

      {/* Status and miles estimate */}
      <div className="text-center space-y-2">
        <div
          className={`inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-xl font-bold ${statusClass}${isActive ? ' animate-status-pulse' : isFaulted ? ' animate-flash' : ''}`}
        >
          <StatusIcon className="h-5 w-5" />
          {statusLabel}
        </div>
        <SessionNotes
          active={isActive}
          pausedBy={session.pausedBy}
          limitReached={session.limitReached}
          idleFeeStartsAt={session.idleFeeStartsAt}
          timezone={timezone}
        />
        {session.energyDeliveredWh != null && (
          <PressArea
            onClick={() => {
              setPendingVehicleId(session.vehicle?.id ?? null);
              setShowVehicleDialog(true);
            }}
            className="block w-full rounded-md"
            aria-label={t('sessionDetail.changeVehicle')}
          >
            <p className="text-3xl font-bold hover:underline decoration-dotted underline-offset-4">
              {miles}
            </p>
            <p className="text-xs text-muted-foreground mt-0.5">
              {vehicleLabel ?? t('sessionDetail.tapToSetVehicle')}
            </p>
          </PressArea>
        )}
        {isActive && session.updatedAt != null && (
          <p className="text-xs text-muted-foreground">
            {t('sessionDetail.lastUpdated', {
              time: formatDate(session.updatedAt, timezone),
            })}
          </p>
        )}
      </div>

      {/* Stats grid */}
      <div className="grid grid-cols-3 gap-3">
        <StatTile
          icon={Clock}
          label={t('sessionDetail.timeElapsed')}
          value={isActive ? elapsed : formatStaticDuration(session.startedAt, session.endedAt)}
        />
        <StatTile icon={ReceiptText} label={costLabel} value={cost} testId="session-cost" />
        <StatTile icon={Zap} label={t('sessionDetail.energyAdded')} value={energy} />
      </div>

      {/* CO2 avoided */}
      {session.co2AvoidedKg != null && (
        <Card>
          <CardContent className="flex items-center gap-3 p-4">
            <Leaf className="h-5 w-5 text-success shrink-0" />
            <p className="text-sm font-medium text-success">
              {formatNumber(session.co2AvoidedKg, 2)} kg {t('sessions.co2Avoided')}
            </p>
          </CardContent>
        </Card>
      )}

      {/* Charts (active sessions) */}
      {isActive && (
        <SessionCharts
          powerData={powerHistory?.data ?? []}
          energyData={energyHistory?.data ?? []}
          currentPowerW={session.currentPowerW}
          batteryPercent={session.batteryPercent}
          energyDeliveredWh={session.energyDeliveredWh}
        />
      )}

      {/* Stop session button (active sessions) */}
      {isActive && (
        <StopButton
          size="lg"
          fullWidth
          label={t('sessionDetail.stopCharging')}
          pending={stopping}
          onClick={() => {
            setShowStopConfirm(true);
          }}
        />
      )}

      {/* The vehicle id the charger sent (Autocharge) */}
      {session.vehicleCapture != null && (
        <SessionVehicleCard
          sessionId={session.id}
          capture={session.vehicleCapture}
          autocharge={session.autocharge === true}
          autochargeAvailable={session.autochargeAvailable === true}
          vehicle={session.vehicle}
        />
      )}

      {/* Station info */}
      <Card>
        <CardContent className="flex items-start gap-3 p-4">
          <MapPin className="h-5 w-5 text-muted-foreground mt-0.5 shrink-0" />
          <div className="min-w-0">
            <p
              className="truncate text-sm font-medium"
              title={chargingPoint}
              data-testid="session-charging-point"
            >
              {chargingPoint === '' ? t('sessionDetail.unknownStation') : chargingPoint}
            </p>
            {(session.siteAddress != null || session.siteCity != null) && (
              <p className="text-xs text-muted-foreground">
                {[session.siteAddress, session.siteCity, session.siteState]
                  .filter(Boolean)
                  .join(', ')}
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Reservation link (hidden when reservations disabled system-wide) */}
      {session.reservationId != null && features?.reservationEnabled !== false && (
        <LinkCard hover="shadow" to={`/reservations/${session.reservationId}`}>
          <CardContent className="flex items-center justify-between p-4">
            <div className="flex items-center gap-3">
              <CalendarClock className="h-5 w-5 text-muted-foreground shrink-0" />
              <div>
                <p className="text-sm font-medium">{t('sessionDetail.fromReservation')}</p>
                <p className="text-xs text-muted-foreground">
                  {t('sessionDetail.fromReservationHint')}
                </p>
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-muted-foreground" />
          </CardContent>
        </LinkCard>
      )}

      {/* Session details (completed/all sessions) */}
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">{t('sessionDetail.details')}</CardTitle>
        </CardHeader>
        <CardContent>
          <DescriptionList>
            <DescriptionItem label={t('sessionDetail.started')}>
              {formatDate(session.startedAt, timezone)}
            </DescriptionItem>
            {session.endedAt != null && (
              <DescriptionItem label={t('sessionDetail.ended')}>
                {formatDate(session.endedAt, timezone)}
              </DescriptionItem>
            )}
            <DescriptionItem label={t('sessionDetail.energy')}>{energy}</DescriptionItem>
            {session.batteryPercent != null && (
              <DescriptionItem
                label={t('sessionDetail.battery')}
              >{`${formatNumber(session.batteryPercent, 0)}%`}</DescriptionItem>
            )}
            <CostLines lines={session.costLines} currency={session.currency} />
            {hasTaxSplit && priceDisplay === 'net' && (
              <>
                <DescriptionItem label={t('sessionDetail.netCost')}>
                  {formatCents(netCents, session.currency)}
                </DescriptionItem>
                <DescriptionItem
                  label={
                    taxPercent != null
                      ? t('sessionDetail.taxAdded', { rate: taxPercent })
                      : t('sessionDetail.taxAddedNoRate')
                  }
                >
                  {formatCents(taxCents, session.currency)}
                </DescriptionItem>
              </>
            )}
            <DescriptionItem label={costLabel}>{cost}</DescriptionItem>
            {hasTaxSplit && priceDisplay === 'gross' && (
              <DescriptionItem
                label={
                  taxPercent != null
                    ? t('sessionDetail.taxContained', { rate: taxPercent })
                    : t('sessionDetail.taxContainedNoRate')
                }
              >
                {formatCents(taxCents, session.currency)}
              </DescriptionItem>
            )}
            {endReason != null && (
              <DescriptionItem label={t('sessionDetail.stopReason')}>
                {t(`sessionEndReason.${endReason}`)}
              </DescriptionItem>
            )}
            {session.token != null && (
              <DescriptionItem label={t('sessionDetail.rfid')}>
                {session.token.idToken}
              </DescriptionItem>
            )}
          </DescriptionList>
        </CardContent>
      </Card>

      {/* Payment info */}
      {session.payment != null && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">{t('sessionDetail.payment')}</CardTitle>
          </CardHeader>
          <CardContent>
            <DescriptionList>
              <DescriptionItem label={t('sessionDetail.status')}>
                {t(`paymentStatus.${session.payment.status}`, {
                  defaultValue: session.payment.status,
                })}
              </DescriptionItem>
              <DescriptionItem label={t('sessionDetail.preAuthorized')}>
                {formatCents(session.payment.preAuthAmountCents, session.payment.currency)}
              </DescriptionItem>
              <DescriptionItem label={t('sessionDetail.captured')}>
                {formatCents(session.payment.capturedAmountCents, session.payment.currency)}
              </DescriptionItem>
              {(session.payment.refundedAmountCents ?? 0) > 0 && (
                <DescriptionItem label={t('sessionDetail.refunded')}>
                  {formatCents(session.payment.refundedAmountCents, session.payment.currency)}
                </DescriptionItem>
              )}
            </DescriptionList>
          </CardContent>
        </Card>
      )}

      {/* Charge on account: billed to the fleet */}
      {session.accountBilling != null && session.accountBilling.fleetName != null && (
        <Card data-testid="fleet-billing">
          <CardHeader>
            <CardTitle className="text-sm">{t('fleetBilling.title')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {session.accountBilling.invoicedTo === 'member' ? (
              <>
                <p className="text-sm font-medium">
                  {t('fleetBilling.billedToYouVia', { fleet: session.accountBilling.fleetName })}
                </p>
                <DescriptionList>
                  <DescriptionItem label={t('fleetBilling.status')}>
                    {t(`fleetBilling.stateMember.${session.accountBilling.state}`)}
                  </DescriptionItem>
                  {session.accountBilling.invoiceId != null && (
                    <DescriptionItem label={t('fleetBilling.invoice')}>
                      <Link
                        to={`/account/invoices/${session.accountBilling.invoiceId}`}
                        className="text-link hover:underline"
                        data-testid="session-invoice-link"
                      >
                        {session.accountBilling.invoiceNumber ?? t('fleetBilling.invoice')}
                      </Link>
                    </DescriptionItem>
                  )}
                </DescriptionList>
              </>
            ) : (
              <DescriptionList>
                <DescriptionItem label={t('fleetBilling.fleet')}>
                  {session.accountBilling.fleetName}
                </DescriptionItem>
                <DescriptionItem label={t('fleetBilling.status')}>
                  {t(`fleetBilling.state.${session.accountBilling.state}`)}
                </DescriptionItem>
              </DescriptionList>
            )}
          </CardContent>
        </Card>
      )}

      {/* Report issue */}
      <ReportIssue
        sessionId={session.id}
        stationName={session.stationName != null ? session.stationName : undefined}
        sessionStartedAt={session.startedAt != null ? session.startedAt : undefined}
      />

      {/* Vehicle picker dialog */}
      <ConfirmDialog
        open={showVehicleDialog}
        onOpenChange={(open) => {
          if (setVehicleMutation.isPending && !open) return;
          setShowVehicleDialog(open);
        }}
        title={t('sessionDetail.changeVehicle')}
        description={
          driverVehicles != null && driverVehicles.length === 0
            ? t('sessionDetail.noVehiclesAdd')
            : t('sessionDetail.changeVehicleDescription')
        }
        confirmLabel={
          driverVehicles != null && driverVehicles.length === 0
            ? t('sessionDetail.goToVehicles')
            : t('common.save')
        }
        cancelLabel={t('common.cancel')}
        isPending={setVehicleMutation.isPending}
        onConfirm={() => {
          if (driverVehicles != null && driverVehicles.length === 0) {
            void navigate('/vehicles');
            return undefined;
          }
          if (pendingVehicleId !== (session.vehicle?.id ?? null)) {
            setVehicleMutation.mutate(pendingVehicleId);
            return false;
          }
          return undefined;
        }}
      >
        {driverVehicles != null && driverVehicles.length > 0 && (
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {driverVehicles.map((v) => {
              const label =
                [v.make, v.model].filter((p) => p != null && p !== '').join(' ') +
                (v.year != null && v.year !== '' ? ` (${v.year})` : '');
              const checked = pendingVehicleId === v.id;
              return (
                <RadioCard
                  key={v.id}
                  name="session-vehicle"
                  value={v.id}
                  checked={checked}
                  onChange={() => {
                    setPendingVehicleId(v.id);
                  }}
                >
                  <span className="text-sm font-medium">{label}</span>
                </RadioCard>
              );
            })}
            {pendingVehicleId != null && (
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="link"
                  size="inline"
                  onClick={() => {
                    setPendingVehicleId(null);
                  }}
                >
                  {t('sessionDetail.clearVehicle')}
                </Button>
              </div>
            )}
          </div>
        )}
      </ConfirmDialog>

      {/* Stop confirmation dialog */}
      <ConfirmDialog
        open={showStopConfirm}
        onOpenChange={(open) => {
          // Block manual close while waiting for station ack -- effects above
          // close the dialog when terminal status arrives or the timeout fires.
          if (stopping && !open) return;
          setShowStopConfirm(open);
        }}
        title={t('sessionDetail.stopCharging')}
        description={t('sessionDetail.stopConfirmation')}
        confirmLabel={stopping ? t('sessionDetail.stopping') : t('sessionDetail.stopCharging')}
        onConfirm={() => {
          setStopping(true);
          stopMutation.mutate();
          return false;
        }}
        variant="destructive"
        isPending={stopping}
      />
    </div>
  );
}

function formatStaticDuration(startedAt: string | null, endedAt: string | null): string {
  if (startedAt == null || endedAt == null) return 'n/a';
  const ms = new Date(endedAt).getTime() - new Date(startedAt).getTime();
  if (ms < 0) return 'n/a';
  const totalMinutes = Math.round(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return `${String(hours)}h ${String(minutes)}m`;
  return `${String(minutes)}m`;
}
