// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  IN_SESSION_STATUSES,
  isStatusIn,
  portDisplayStatus,
  evseDisplayStatus,
} from '@evtivity/lib/charger-status';
import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate, useSearchParams, useLocation, Link } from 'react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { formatCardBrand } from '@evtivity/lib/card-brand';
import { useTranslation } from 'react-i18next';
import { localTimeText } from '@/lib/local-time-text';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  CalendarClock,
  Info,
  Mail,
  MapPin,
  Phone,
  Star,
  User,
  Zap,
} from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { CreateButton } from '@/components/create-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { RadioCard } from '@/components/ui/radio';
import { Badge } from '@/components/ui/badge';
import { DateTimeRangeControl } from '@/components/ui/date-time-range-control';
import { fromZonedInput } from '@evtivity/lib/timezone';
import { endNotAfterStart, inFiveMinutes, oneHourAfter } from '@/lib/date-time-range';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { InfoNote } from '@/components/ui/info-note';
import { ReportIssue } from '@/components/ReportIssue';
import { useToast } from '@/components/ui/toast';
import { PricingDisplay } from '@/components/PricingDisplay';
import { isTariffFree } from '@evtivity/lib/payment-helpers';
import { usePriceDisplay } from '@/hooks/use-price-display';
import type { PricingInfo } from '@/components/PricingDisplay';
import { EvPlugAnimation } from '@/components/EvPlugAnimation';
import { api, ApiError } from '@/lib/api';
import { ErrorState } from '@/components/ui/content-state';
import { ChargerHeadingLines } from '@/components/ChargerHeading';
import { OpeningHours } from '@/components/OpeningHours';
import { PageHeader } from '@/components/PageHeader';
import { PortCard, PortGrid } from '@/components/PortCard';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import {
  DriverStartUncheckedError,
  DriverStartUnknownError,
  fetchActiveSessions,
  findStartedSession,
  startDriverSession,
} from '@/lib/driver-start';
import { getErrorMessage, isMissingRecord } from '@/lib/error-message';
import { useAuth } from '@/lib/auth';
import { accountBillingAt, useDriverBilling } from '@/lib/fleet-billing';
import { cn, formatDate } from '@/lib/utils';
import { isEvseSelectable, isFreeNow } from '@/lib/connector-status';
import { changedQuote, ReservationCosts, useReservationQuote } from '@/components/ReservationCosts';
import { STATION_POLL_FALLBACK_MS } from '@/lib/live-refresh';
import { stoppedByUnreadableDate } from '@/lib/unreadable-date';
import { useStationEvents } from '@/hooks/use-station-events';
import { useCableCheck } from '@/hooks/use-cable-check';
import { StatusDot } from '@/components/ui/status-dot';
import { FieldError } from '@/components/ui/field-error';

interface ConnectorItem {
  connectorId: number;
  connectorType: string | null;
  maxPowerKw: string | null;
  maxCurrentAmps: number | null;
  status: string;
}

interface EvseItem {
  evseId: number;
  /** The unit (physical charger box) of the EVSE, null when it has none. */
  unitId?: string | null;
  connectors: ConnectorItem[];
  reservationExpiresAt: string | null;
  reserved: boolean;
  reservedByMe: boolean;
}

interface MaintenanceInfo {
  active: boolean;
  plannedEndAt: string | null;
  message: string | null;
}

interface StationDetail {
  stationId: string;
  siteId: string | null;
  model: string | null;
  isOnline: boolean;
  isSimulator: boolean;
  siteName: string | null;
  siteAddress: string | null;
  siteCity: string | null;
  siteState: string | null;
  hoursOfOperation?: string | null;
  timezone?: string | null;
  siteContactName: string | null;
  siteContactEmail: string | null;
  siteContactPhone: string | null;
  paymentEnabled: boolean;
  evses: EvseItem[];
  /** Units of a station with several charger boxes; each is its own charger to drivers. */
  units?: { id: string; name: string; evseIds: number[]; availableCount: number }[];
  maintenance: MaintenanceInfo | null;
  stationUnavailable: boolean;
}

interface PaymentMethod {
  id: number;
  cardBrand: string | null;
  cardLast4: string | null;
  isDefault: boolean;
}

interface ChargerDetailProps {
  /**
   * Charge mode (default) presents the Start Charging flow: payment method
   * picker, Stripe pre-auth, RequestStartTransaction. Reserve mode swaps the
   * action for a Reserve Connector flow with start/expire pickers and posts
   * to /v1/portal/reservations. Reused on both routes (`/start/:stationId`
   * and `/reservations/new/:stationId`) so the connector grid, status,
   * favorites, and EV-warning logic stay in one place.
   */
  mode?: 'charge' | 'reserve';
}

export function ChargerDetail({ mode = 'charge' }: ChargerDetailProps = {}): React.JSX.Element {
  const searchPath = mode === 'reserve' ? '/reservations/new' : '/start';
  const { t } = useTranslation();
  const { stationId } = useParams<{ stationId: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const isAuthenticated = useAuth((s) => s.isAuthenticated);
  const priceDisplay = usePriceDisplay();
  // Signed-out visitors see times in the browser's time zone.
  const timezone = useAuth((s) => s.driver?.timezone);
  // reservedByMe depends on who asks, so the signed-in driver is in the key.
  const driverId = useAuth((s) => s.driver?.id ?? null);
  const driverBilling = useDriverBilling(isAuthenticated && mode === 'charge');
  useStationEvents(stationId);

  const evseParam = searchParams.get('evse');
  const [selectedEvseId, setSelectedEvseId] = useState<number | null>(
    evseParam != null ? Number(evseParam) : null,
  );
  // A QR code names one connector: show only that one until the driver asks
  // for the others, so a station with many connectors needs no extra pick.
  const [focusedEvseId, setFocusedEvseId] = useState<number | null>(
    evseParam != null ? Number(evseParam) : null,
  );
  const [selectedPm, setSelectedPm] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [isStarting, setIsStarting] = useState(false);
  // The reply to the start was lost: the page finds out what became of it.
  const [checkingStart, setCheckingStart] = useState(false);
  // Nobody could be asked: no start is offered until the server answers.
  const [startUnchecked, setStartUnchecked] = useState(false);
  const startController = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      startController.current?.abort();
    },
    [],
  );
  const { isCheckingStatus, showEvWarning, setShowEvWarning, runWithCableCheck } = useCableCheck();

  // The reservation window as wall-clock values of the site, null until the driver changes
  // one: then the start is in five minutes and the end an hour later.
  const [openedAt] = useState(() => Date.now());
  const [pickedStartsAt, setReserveStartsAt] = useState<string | null>(null);
  const [pickedExpiresAt, setReserveExpiresAt] = useState<string | null>(null);
  const [isReserving, setIsReserving] = useState(false);

  const {
    data: station,
    isLoading,
    isLoadingError,
    error: loadError,
    refetch: refetchStation,
  } = useQuery({
    queryKey: ['station-detail', stationId, driverId],
    queryFn: () => api.get<StationDetail>(`/v1/portal/chargers/${stationId ?? ''}`),
    enabled: stationId != null,
    // The event stream of useStationEvents is the update path; the slow poll covers a
    // stream that is down.
    refetchInterval: STATION_POLL_FALLBACK_MS,
    // Override the global 30s staleTime so re-mount and focus always refetch
    // the live connector status instead of serving cached state.
    staleTime: 0,
  });

  const {
    data: pricing,
    error: pricingError,
    isLoadingError: pricingFailed,
    refetch: refetchPricing,
  } = useQuery({
    queryKey: ['charger-pricing', stationId],
    queryFn: () => api.get<PricingInfo>(`/v1/portal/chargers/${stationId ?? ''}/pricing`),
    enabled: stationId != null && isAuthenticated,
    retry: false,
  });

  // Fetch in reserve mode too: the reservation may incur a no-show holding
  // fee or a cancellation fee, so we always need a card on file regardless
  // of whether the site has paid charging enabled. Charge mode continues to
  // gate on paymentEnabled to avoid an unnecessary fetch on free sites.
  const { data: paymentMethods } = useQuery({
    queryKey: ['portal-payment-methods'],
    queryFn: () => api.get<PaymentMethod[]>('/v1/portal/payment-methods'),
    enabled: mode === 'reserve' || station?.paymentEnabled === true,
  });
  const hasDefaultPaymentMethod =
    paymentMethods != null && paymentMethods.some((pm) => pm.isDefault);

  // A reservation counts at the site, wherever the device is.
  const siteTimezone =
    station?.timezone ?? timezone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const reserveStartsAt = pickedStartsAt ?? inFiveMinutes(openedAt, siteTimezone);
  const reserveExpiresAt =
    pickedExpiresAt ?? oneHourAfter(inFiveMinutes(openedAt, siteTimezone), siteTimezone);

  // Reservation policy (max hours) for the reserve-mode hint. Public endpoint.
  const { data: features } = usePortalFeatures();
  const reservationMaxHours = features?.reservationMaxHours ?? 0;

  const queryClient = useQueryClient();
  const { toast } = useToast();

  // A station with units (a master box and its extenders) shows one unit as
  // its own charger: the `unit` param from a search row, or the unit of the
  // QR-scanned EVSE. A unit id the station does not have is ignored, so the
  // page never names another station's unit.
  const unitParam = searchParams.get('unit');
  const stationUnits = station?.units ?? [];
  const evseFocusUnitId =
    focusedEvseId != null
      ? (station?.evses.find((evse) => evse.evseId === focusedEvseId)?.unitId ?? null)
      : null;
  const activeUnit =
    stationUnits.find((unit) => unit.id === unitParam) ??
    (evseFocusUnitId != null
      ? stationUnits.find((unit) => unit.id === evseFocusUnitId)
      : undefined);
  const activeUnitId = activeUnit?.id ?? null;
  const unitQuery = activeUnitId != null ? `?unitId=${encodeURIComponent(activeUnitId)}` : '';
  const unitBody = activeUnitId != null ? { unitId: activeUnitId } : {};

  const { data: favoriteData } = useQuery({
    queryKey: ['favorite-check', stationId, activeUnitId],
    queryFn: () =>
      api.get<{ isFavorite: boolean; favoriteId: number | null }>(
        `/v1/portal/favorites/check/${stationId ?? ''}${unitQuery}`,
      ),
    enabled: stationId != null && isAuthenticated,
  });

  // Asked again whenever the picked port changes its state, and while it is busy: a session
  // that began or ended meanwhile (a plug-in start, a tap elsewhere) decides what is said.
  const pickedEvse = station?.evses.find((evse) => evse.evseId === selectedEvseId);
  const pickedStatus =
    pickedEvse != null ? evseDisplayStatus(pickedEvse.connectors.map((c) => c.status)) : null;
  const {
    data: activeSessions,
    isPlaceholderData: sessionsOutdated,
    isLoadingError: sessionsUnknown,
  } = useQuery({
    queryKey: ['portal-active-sessions', stationId, pickedStatus],
    queryFn: fetchActiveSessions,
    enabled: isAuthenticated,
    placeholderData: keepPreviousData,
    // A state the port was in before is asked about again, never answered from memory.
    gcTime: 0,
    refetchInterval:
      pickedStatus != null && isStatusIn(IN_SESSION_STATUSES, pickedStatus)
        ? STATION_POLL_FALLBACK_MS
        : false,
  });
  const sessionsKnown = !isAuthenticated || (activeSessions != null && !sessionsOutdated);

  const hasActiveSession =
    activeSessions != null &&
    activeSessions.data.length > 0 &&
    activeSessions.data.every((s) => s.stationId !== stationId);

  const addFavoriteMutation = useMutation({
    mutationFn: () => api.post('/v1/portal/favorites', { stationId, ...unitBody }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['favorite-check', stationId] });
      void queryClient.invalidateQueries({ queryKey: ['portal-favorites'] });
      toast({ variant: 'success', title: t('favorites.added') });
    },
  });

  const removeFavoriteMutation = useMutation({
    mutationFn: (favoriteId: number) => api.delete(`/v1/portal/favorites/${String(favoriteId)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['favorite-check', stationId] });
      void queryClient.invalidateQueries({ queryKey: ['portal-favorites'] });
      toast({ variant: 'success', title: t('favorites.removed') });
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t, 'favorites.removeFailed') });
    },
  });

  const [showRemoveFavorite, setShowRemoveFavorite] = useState(false);
  const [showRemoveWatch, setShowRemoveWatch] = useState(false);

  // Station Watch: alert me when this station has a free connector. Charge mode
  // only (reserve mode has its own flow).
  const { data: watchData } = useQuery({
    queryKey: ['station-watch-check', stationId, activeUnitId],
    queryFn: () =>
      api.get<{ isWatching: boolean; watchId: number | null }>(
        `/v1/portal/station-watches/check/${stationId ?? ''}${unitQuery}`,
      ),
    enabled: stationId != null && isAuthenticated && mode === 'charge',
  });

  const addWatchMutation = useMutation({
    mutationFn: () => api.post('/v1/portal/station-watches', { stationId, ...unitBody }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['station-watch-check', stationId] });
      void queryClient.invalidateQueries({ queryKey: ['portal-station-watches'] });
      toast({ variant: 'success', title: t('watch.added') });
    },
    onError: () => {
      toast({ variant: 'destructive', title: t('watch.addFailed') });
    },
  });

  const removeWatchMutation = useMutation({
    mutationFn: (watchId: number) => api.delete(`/v1/portal/station-watches/${String(watchId)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['station-watch-check', stationId] });
      void queryClient.invalidateQueries({ queryKey: ['portal-station-watches'] });
      toast({ variant: 'success', title: t('watch.removed') });
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  // Auto-select default payment method
  if (selectedPm == null && paymentMethods != null) {
    const defaultPm = paymentMethods.find((pm) => pm.isDefault);
    if (defaultPm != null) {
      setSelectedPm(defaultPm.id);
    } else if (paymentMethods.length > 0 && paymentMethods[0] != null) {
      setSelectedPm(paymentMethods[0].id);
    }
  }

  // A free tariff with a paid tariff ahead (split billing) needs a payment
  // method like a paid one: the start decides from the whole group (B3).
  // The picked EVSE's own answer from the API (its kind decides: on a station
  // with AC and DC tariffs the Both tariff above may be free while DC is not).
  const evseFree = pricing?.evseFree?.find((e) => e.evseId === selectedEvseId)?.free;
  const isFree =
    pricing != null && (evseFree ?? (isTariffFree(pricing) && pricing.paidTariffAhead !== true));
  // The window as the API prices it; null while a field is empty or the end is not after the start.
  const quoteQuery =
    stationId != null &&
    reserveStartsAt !== '' &&
    reserveExpiresAt !== '' &&
    !endNotAfterStart(reserveStartsAt, reserveExpiresAt, siteTimezone)
      ? {
          stationId,
          evseId: selectedEvseId,
          startsAt: fromZonedInput(reserveStartsAt, siteTimezone),
          expiresAt: fromZonedInput(reserveExpiresAt, siteTimezone),
        }
      : null;
  const reservationQuote = useReservationQuote(mode === 'reserve' ? quoteQuery : null);
  // Charge on account: the fleet pays, so no card is picked or sent.
  const accountBilling = mode === 'charge' ? accountBillingAt(pricing, driverBilling) : null;
  const fleetName = accountBilling?.fleetName ?? null;

  async function doStart(): Promise<void> {
    if (stationId == null || selectedEvseId == null) return;
    await openStartedSession((signal) =>
      startDriverSession(
        stationId,
        selectedEvseId,
        selectedPm != null && fleetName == null ? { paymentMethodId: selectedPm } : {},
        {
          onChecking: () => {
            setCheckingStart(true);
          },
          signal,
        },
      ),
    );
  }

  async function askForStart(): Promise<void> {
    if (stationId == null) return;
    setCheckingStart(true);
    await openStartedSession((signal) => findStartedSession(stationId, signal));
  }

  async function openStartedSession(find: (signal: AbortSignal) => Promise<string>): Promise<void> {
    const controller = new AbortController();
    startController.current = controller;
    setIsStarting(true);
    setStartUnchecked(false);
    setError('');
    try {
      const sessionId = await find(controller.signal);
      void navigate(`/sessions/${sessionId}`, { replace: true, state: { fromCharge: true } });
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      if (err instanceof DriverStartUncheckedError) {
        setStartUnchecked(true);
        return;
      }
      setError(
        err instanceof DriverStartUnknownError
          ? t('stationDetail.startNotConfirmed')
          : getErrorMessage(err, t, 'stationDetail.failedToStart'),
      );
    } finally {
      setIsStarting(false);
      setCheckingStart(false);
    }
  }

  // Reserve-mode submit. Posts to the same /v1/portal/reservations endpoint
  // the old inline form used; on success navigates back to the reservations
  // list, which re-fetches via query invalidation in Reservations.tsx (the
  // user lands on the new entry without an extra step).
  async function handleReserve(): Promise<void> {
    if (stationId == null || reserveStartsAt === '' || reserveExpiresAt === '') return;
    if (selectedEvseId == null) {
      setError(t('reservations.choosePort'));
      return;
    }
    if (endNotAfterStart(reserveStartsAt, reserveExpiresAt, siteTimezone)) return;
    setError('');
    // An unreadable value is refused here, so a malformed body is never sent.
    const expiresDate = fromZonedInput(reserveExpiresAt, siteTimezone);
    if (!Number.isFinite(expiresDate.getTime())) {
      setError(t('reservations.createFailed'));
      return;
    }
    let startsIso: string | undefined;
    if (reserveStartsAt !== '') {
      const startsDate = fromZonedInput(reserveStartsAt, siteTimezone);
      if (!Number.isFinite(startsDate.getTime())) {
        setError(t('reservations.createFailed'));
        return;
      }
      startsIso = startsDate.toISOString();
    }
    setIsReserving(true);
    try {
      const body: {
        stationId: string;
        evseId: number;
        startsAt?: string;
        expiresAt: string;
        agreedTermsKey?: string;
      } = {
        stationId,
        evseId: selectedEvseId,
        expiresAt: expiresDate.toISOString(),
      };
      if (startsIso != null) body.startsAt = startsIso;
      // The server makes no reservation when the fees are others by now.
      const termsKey = reservationQuote.quote?.termsKey;
      if (termsKey != null) body.agreedTermsKey = termsKey;
      await api.post('/v1/portal/reservations', body);
      // Mark the list cache stale so Reservations.tsx refetches on mount.
      // Without this, navigating back to the list shows the cached page
      // (without the new entry) until the user manually refreshes.
      await queryClient.invalidateQueries({ queryKey: ['portal-reservations'] });
      void navigate('/reservations');
    } catch (err: unknown) {
      // The form shows the new fees, and the driver reserves again or not.
      const quote = changedQuote(err);
      if (quote != null) reservationQuote.replace(quote);
      setError(getErrorMessage(err, t, 'reservations.createFailed'));
    } finally {
      setIsReserving(false);
    }
  }

  async function handleStart(): Promise<void> {
    if (selectedEvseId == null) return;
    await runWithCableCheck(
      () =>
        api.post<{ connectorStatus: string }>(
          `/v1/portal/chargers/${stationId ?? ''}/evse/${String(selectedEvseId)}/check-status`,
          {},
        ),
      () => doStart(),
      setError,
    );
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <p className="text-muted-foreground">{t('charger.loadingInfo')}</p>
      </div>
    );
  }

  // A failed refresh keeps the data already shown.
  if (station == null) {
    if (isLoadingError && !isMissingRecord(loadError)) {
      return (
        <ErrorState
          message={getErrorMessage(loadError, t, 'common.loadError')}
          onRetry={() => void refetchStation()}
        />
      );
    }
    return <PageHeader title={t('charger.notFound')} fallbackTo={searchPath} />;
  }

  // Auto-select the connector when exactly one is selectable, so a single-
  // connector station is ready to start or reserve without a tap. Runs only
  // while nothing is selected, so it never overrides a manual pick or the
  // QR-scanned evse param. While a QR code narrows the grid to one connector,
  // only that one may be picked: never a connector the driver cannot see.
  // An evse param that the station does not have falls back to the full grid.
  const focusedEvse =
    focusedEvseId != null ? station.evses.find((evse) => evse.evseId === focusedEvseId) : undefined;
  const scopeEvses =
    activeUnit != null && unitParam === activeUnit.id
      ? station.evses.filter((evse) => evse.unitId === activeUnit.id)
      : station.evses;
  const visibleEvses = focusedEvse != null ? [focusedEvse] : scopeEvses;
  const hiddenEvseCount = scopeEvses.length - visibleEvses.length;
  const selectOptions = {
    mode,
    isOnline: station.isOnline,
    maintenanceActive: station.maintenance?.active === true,
    stationUnavailable: station.stationUnavailable,
    startsAt:
      reserveStartsAt === '' ? Number.NaN : fromZonedInput(reserveStartsAt, siteTimezone).getTime(),
    busyCheckHours: features?.reservationBusyCheckHours ?? 0,
  };
  const stationReservable =
    station.isOnline && !selectOptions.maintenanceActive && !station.stationUnavailable;
  const selectedEvse = station.evses.find((evse) => evse.evseId === selectedEvseId);
  // The start moved to a time at which the chosen port is still taken.
  const selectedPortBusy =
    mode === 'reserve' && selectedEvse != null && !isEvseSelectable(selectedEvse, selectOptions);
  if (selectedEvseId == null) {
    const selectable = visibleEvses.filter((evse) => isEvseSelectable(evse, selectOptions));
    if (selectable.length === 1 && selectable[0] != null) {
      setSelectedEvseId(selectable[0].evseId);
    }
  }

  // A port named by its web address or QR code may be busy: no start is offered there. The
  // port turns busy during the driver's own start too, which keeps its button.
  const ownSessionId = (sessionsKnown ? activeSessions : undefined)?.data.find(
    (s) => s.stationId === stationId,
  )?.id;
  const portRefusal =
    mode === 'charge' &&
    !isStarting &&
    selectedEvse != null &&
    !isEvseSelectable(selectedEvse, selectOptions)
      ? selectedEvse.reserved && !selectedEvse.reservedByMe
        ? 'charger.connectorReserved'
        : isStatusIn(
              IN_SESSION_STATUSES,
              evseDisplayStatus(selectedEvse.connectors.map((c) => c.status)),
            )
          ? // Said only with a fresh answer: the port may be busy with the driver's own session.
            sessionsKnown
            ? 'errors.EVSE_IN_USE'
            : sessionsUnknown
              ? 'errors.CONNECTOR_NOT_AVAILABLE'
              : 'charger.checkingStatus'
          : 'errors.CONNECTOR_NOT_AVAILABLE'
      : null;

  // Charge-mode payment + start gating only -- reserve mode never needs
  // payment-method selection or active-session checks.
  const showPaymentSection =
    mode === 'charge' &&
    portRefusal == null &&
    selectedEvseId != null &&
    station.paymentEnabled &&
    !isFree &&
    fleetName == null &&
    isAuthenticated &&
    !hasActiveSession;
  const showFleetBilling =
    mode === 'charge' &&
    portRefusal == null &&
    selectedEvseId != null &&
    !isFree &&
    fleetName != null &&
    isAuthenticated &&
    !hasActiveSession;
  const showStartButton =
    mode === 'charge' &&
    portRefusal == null &&
    selectedEvseId != null &&
    (isFree || !station.paymentEnabled || fleetName != null || selectedPm != null) &&
    !hasActiveSession;
  // Reserve mode shows the time pickers + Reserve button as soon as the
  // user lands on the page so they can pick a connector OR leave it null.
  // Reserve allows null evseId (station-level "any connector" reservation).
  const newReservationsOff = features?.reservationEnabled === false;
  const showReserveSection = mode === 'reserve' && station.isOnline && !newReservationsOff;

  return (
    <div className="space-y-4">
      <PageHeader
        title={
          <span className="inline-flex items-center gap-1.5">
            <span data-testid="charger-title">{activeUnit?.name ?? station.stationId}</span>
            {favoriteData?.isFavorite === true && (
              <Star className="h-4 w-4 shrink-0 text-warning-text" fill="currentColor" />
            )}
          </span>
        }
        subtitle={
          <ChargerHeadingLines
            stationId={activeUnit != null ? station.stationId : null}
            siteName={station.siteName}
          />
        }
        fallbackTo={searchPath}
      >
        <div className="flex items-center gap-1.5">
          <StatusDot tone={station.isOnline ? 'success' : 'muted'} />
          <span className="text-xs font-medium">
            {station.isOnline ? t('charger.online') : t('charger.offline')}
          </span>
        </div>
      </PageHeader>

      {/* Location */}
      {station.siteAddress != null && station.siteId != null ? (
        <Link
          to={`/location/${station.siteId}?from=${encodeURIComponent(`${location.pathname}${location.search}`)}`}
          className="flex items-start gap-2 text-sm text-link hover:underline transition-colors"
        >
          <MapPin className="h-4 w-4 mt-0.5 shrink-0" />
          <span>
            {station.siteAddress}
            {station.siteCity != null && `, ${station.siteCity}`}
            {station.siteState != null && `, ${station.siteState}`}
          </span>
        </Link>
      ) : station.siteAddress != null ? (
        <div className="flex items-start gap-2 text-sm text-muted-foreground">
          <MapPin className="h-4 w-4 mt-0.5 shrink-0" />
          <span>
            {station.siteAddress}
            {station.siteCity != null && `, ${station.siteCity}`}
            {station.siteState != null && `, ${station.siteState}`}
          </span>
        </div>
      ) : null}

      <OpeningHours
        hours={station.hoursOfOperation}
        timezone={station.timezone}
        beforeStart={mode === 'charge'}
      />

      {!station.isOnline && (
        <Alert variant="warning" data-testid="station-offline-notice">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>{t('charger.offlineNotice')}</AlertDescription>
        </Alert>
      )}

      {station.stationUnavailable && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{t('errors.STATION_UNAVAILABLE')}</AlertDescription>
        </Alert>
      )}

      {station.maintenance?.active === true && (
        <Alert variant="warning" className="items-start">
          <AlertTriangle className="mt-0.5 h-4 w-4" />
          <div>
            <AlertTitle>{t('charger.maintenanceTitle')}</AlertTitle>
            <AlertDescription>
              {station.maintenance.plannedEndAt != null && (
                <p>
                  {t('charger.maintenanceUntil', {
                    time: formatDate(station.maintenance.plannedEndAt, timezone),
                  })}
                </p>
              )}
              {station.maintenance.message != null && station.maintenance.message.length > 0 && (
                <p className="mt-1">{station.maintenance.message}</p>
              )}
            </AlertDescription>
          </div>
        </Alert>
      )}

      {/* Site Contact */}
      {(station.siteContactName != null ||
        station.siteContactEmail != null ||
        station.siteContactPhone != null) && (
        <Card>
          <CardHeader className="p-4 pb-2">
            <CardTitle className="text-sm">{t('charger.siteContact')}</CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-0 space-y-1.5">
            {station.siteContactName != null && (
              <div className="flex items-center gap-2 text-sm">
                <User className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <span>{station.siteContactName}</span>
              </div>
            )}
            {station.siteContactEmail != null && (
              <div className="flex items-center gap-2 text-sm">
                <Mail className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <a
                  href={`mailto:${station.siteContactEmail}`}
                  className="text-link hover:underline"
                >
                  {station.siteContactEmail}
                </a>
              </div>
            )}
            {station.siteContactPhone != null && (
              <div className="flex items-center gap-2 text-sm">
                <Phone className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <a href={`tel:${station.siteContactPhone}`} className="text-link hover:underline">
                  {station.siteContactPhone}
                </a>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* EVSE selection instruction */}
      {station.evses.length > 0 &&
        !hasActiveSession &&
        (focusedEvse == null || selectedEvseId == null) && (
          <p className="text-sm text-muted-foreground">
            {t(mode === 'reserve' ? 'reservations.choosePort' : 'stationDetail.selectConnector')}
          </p>
        )}

      {/* Active session overlay */}
      {hasActiveSession && (
        <Card className="flex flex-col items-center gap-3 p-6 text-center">
          <AlertCircle className="h-8 w-8 text-warning-text" />
          <p className="text-sm font-medium">{t('stationDetail.activeSessionWarning')}</p>
        </Card>
      )}

      {/* EVSE grid — one tile per EVSE */}
      {station.evses.length > 0 && !hasActiveSession && (
        <PortGrid count={visibleEvses.length}>
          {visibleEvses.map((evse) => {
            const isSelected = selectedEvseId === evse.evseId;
            const selectable = isEvseSelectable(evse, selectOptions);
            const status = evseDisplayStatus(evse.connectors.map((c) => c.status));
            return (
              <PortCard
                key={evse.evseId}
                evseId={evse.evseId}
                connectors={evse.connectors}
                status={
                  mode === 'reserve' && evse.reserved && status === 'available'
                    ? 'reserved'
                    : portDisplayStatus(status, selectable)
                }
                note={
                  mode === 'reserve' && stationReservable && !isFreeNow(evse)
                    ? t(
                        selectable
                          ? 'reservations.portBusyNow'
                          : 'reservations.portNeedsLaterStart',
                      )
                    : null
                }
                available={selectable}
                selected={isSelected}
                reservationExpiresAt={evse.reservationExpiresAt}
                timezone={timezone}
                onSelect={() => {
                  setSelectedEvseId(isSelected ? null : evse.evseId);
                  setError('');
                }}
              />
            );
          })}
        </PortGrid>
      )}

      {/* Back to the full grid when a QR code narrowed it to one connector */}
      {hiddenEvseCount > 0 && !hasActiveSession && (
        <Button
          variant="link"
          className="px-0"
          onClick={() => {
            setFocusedEvseId(null);
          }}
        >
          {t('stationDetail.showAllConnectors', { total: scopeEvses.length })}
        </Button>
      )}

      {/* The prices, after the port they are for and before how to pay */}
      {pricing != null && priceDisplay != null ? (
        <PricingDisplay
          pricing={pricing}
          evseId={selectedEvseId}
          priceDisplay={priceDisplay}
          showReservationFee={features?.reservationEnabled !== false}
          holdCents={mode === 'charge' && !isFree ? (pricing.holdCents ?? null) : null}
        />
      ) : (
        // A charger without any price answers 404 and charges nothing.
        pricingFailed &&
        !(pricingError instanceof ApiError && pricingError.status === 404) && (
          <ErrorState
            className="py-2"
            message={t('charger.price.unavailable')}
            onRetry={() => void refetchPricing()}
          />
        )
      )}

      {mode === 'reserve' && newReservationsOff && (
        <InfoNote>{t('reservations.newTurnedOff')}</InfoNote>
      )}

      {/* Reservation time pickers + Reserve button (reserve mode) */}
      {showReserveSection && (
        <Card>
          <CardHeader className="p-4 pb-2">
            <CardTitle className="text-base">{t('reservations.reserveConnector')}</CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-0 space-y-3" data-date-fields>
            {!hasDefaultPaymentMethod && paymentMethods != null && (
              <Alert variant="warning">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>
                  {t('reservations.paymentMethodRequired')}{' '}
                  <Link to="/payment-methods" className="underline font-medium">
                    {t('payments.addPaymentMethod')}
                  </Link>
                </AlertDescription>
              </Alert>
            )}
            <DateTimeRangeControl
              id="reserve"
              layout="fields"
              timeZone={siteTimezone}
              from={reserveStartsAt}
              to={reserveExpiresAt}
              onFromChange={(value) => {
                setReserveStartsAt(value);
                setError('');
              }}
              onToChange={(value) => {
                setReserveExpiresAt(value);
                setError('');
              }}
              labels={{ from: t('reservations.startsAt'), to: t('reservations.expiresAt') }}
            />
            <p className="text-xs text-muted-foreground" data-testid="reserve-timezone">
              {localTimeText(siteTimezone, t)}
            </p>
            {quoteQuery != null && priceDisplay != null && (
              <ReservationCosts state={reservationQuote} priceDisplay={priceDisplay} />
            )}
            {reservationMaxHours > 0 && (
              <InfoNote>{t('reservations.maxHoursHint', { hours: reservationMaxHours })}</InfoNote>
            )}
            {error !== '' && <FieldError>{error}</FieldError>}
            <Button
              className="w-full gap-2"
              size="lg"
              disabled={
                isReserving ||
                reserveStartsAt === '' ||
                reserveExpiresAt === '' ||
                endNotAfterStart(reserveStartsAt, reserveExpiresAt, siteTimezone) ||
                selectedPortBusy ||
                // Never a booking whose costs the driver has not seen.
                !reservationQuote.isCurrent ||
                priceDisplay == null ||
                !hasDefaultPaymentMethod
              }
              onClick={(e) => {
                if (!stoppedByUnreadableDate(e.currentTarget)) void handleReserve();
              }}
            >
              <CalendarClock className="h-5 w-5" />
              {isReserving ? t('reservations.creating') : t('reservations.reserveConnector')}
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Payment method selection */}
      {showPaymentSection && (
        <Card>
          <CardHeader className="p-4 pb-2">
            <CardTitle className="text-base">{t('stationDetail.paymentMethod')}</CardTitle>
          </CardHeader>
          <CardContent className="p-4 pt-0 space-y-2">
            {paymentMethods == null || paymentMethods.length === 0 ? (
              <div>
                <p className="text-sm text-muted-foreground mb-2">
                  {t('stationDetail.addPaymentPrompt')}
                </p>
                <CreateButton
                  label={t('stationDetail.addPaymentMethod')}
                  variant="outline"
                  onClick={() => {
                    void navigate('/payment-methods');
                  }}
                />
              </div>
            ) : (
              paymentMethods.map((pm) => (
                <RadioCard
                  key={pm.id}
                  name="charger-payment-method"
                  value={pm.id}
                  checked={selectedPm === pm.id}
                  onChange={() => {
                    setSelectedPm(pm.id);
                  }}
                >
                  <Zap className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm">
                    {t('payments.cardEnding', {
                      brand: formatCardBrand(pm.cardBrand),
                      last4: pm.cardLast4 ?? '****',
                    })}
                  </span>
                  {pm.isDefault && <Badge variant="secondary">{t('common.default')}</Badge>}
                </RadioCard>
              ))
            )}
          </CardContent>
        </Card>
      )}

      {/* Charge on account: billed to the fleet instead of a card */}
      {showFleetBilling && (
        <Card data-testid="fleet-billing">
          <CardContent className="flex items-start gap-3 p-4">
            <Building2 className="mt-0.5 h-4 w-4 text-muted-foreground" />
            <div>
              <p className="text-sm font-medium">
                {accountBilling?.invoicedTo === 'member'
                  ? t('fleetBilling.billedToYouVia', { fleet: fleetName })
                  : t('fleetBilling.billedTo', { fleet: fleetName })}
              </p>
              <p className="text-xs text-muted-foreground">
                {accountBilling?.invoicedTo === 'member'
                  ? t('fleetBilling.memberStartHint')
                  : t('fleetBilling.startHint')}
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {ownSessionId != null && portRefusal != null ? (
        <Link
          to={`/sessions/${ownSessionId}`}
          className={cn(buttonVariants({ size: 'lg' }), 'w-full')}
        >
          {t('reservationDetail.viewSession')}
        </Link>
      ) : (
        // An offline, disabled or closed station says so above.
        portRefusal != null &&
        stationReservable && (
          <p
            role="status"
            className="text-center text-sm text-muted-foreground"
            data-testid="port-refusal"
          >
            {t(portRefusal)}
          </p>
        )
      )}

      {/* Start button */}
      {showStartButton && (
        <div className="space-y-2">
          {checkingStart && (
            <Alert variant="info" role="status" data-testid="driver-start-checking">
              <Info className="h-4 w-4" />
              <AlertDescription>{t('guest.startChecking')}</AlertDescription>
            </Alert>
          )}
          {error !== '' && <FieldError>{error}</FieldError>}
          {startUnchecked && (
            <Alert variant="warning" role="status" data-testid="driver-start-unchecked">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>
                <p>{t('stationDetail.startUnchecked')}</p>
                <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                  <Link to="/activity" className="font-medium underline">
                    {t('stationDetail.openActivity')}
                  </Link>
                  <Button
                    type="button"
                    variant="link"
                    size="text"
                    onClick={() => void askForStart()}
                  >
                    {t('guest.askAgain')}
                  </Button>
                </p>
              </AlertDescription>
            </Alert>
          )}
          <Button
            className="w-full gap-2"
            size="lg"
            disabled={isStarting || isCheckingStatus || startUnchecked}
            onClick={() => void handleStart()}
          >
            <Zap className="h-5 w-5" />
            {isCheckingStatus
              ? t('charger.checkingStatus')
              : isStarting
                ? t('stationDetail.starting')
                : t('stationDetail.startCharging')}
          </Button>
        </div>
      )}

      {/* Favorites */}
      {isAuthenticated &&
        (favoriteData?.isFavorite === true ? (
          <Button
            variant="outline"
            className="w-full"
            disabled={removeFavoriteMutation.isPending}
            onClick={() => {
              setShowRemoveFavorite(true);
            }}
          >
            {t('favorites.removeFromFavorites')}
          </Button>
        ) : (
          <Button
            variant="outline"
            className="w-full"
            disabled={addFavoriteMutation.isPending}
            onClick={() => {
              addFavoriteMutation.mutate();
            }}
          >
            {t('favorites.addToFavorites')}
          </Button>
        ))}

      {/* Station Watch: only when nothing is free to wait on. */}
      {mode === 'charge' &&
        isAuthenticated &&
        !(
          activeUnit != null
            ? station.evses.filter((e) => e.unitId === activeUnit.id)
            : station.evses
        ).some((e) => e.connectors.some((c) => c.status === 'available')) &&
        (watchData?.isWatching === true ? (
          <Button
            variant="outline"
            className="w-full"
            disabled={removeWatchMutation.isPending}
            onClick={() => {
              setShowRemoveWatch(true);
            }}
          >
            {t('watch.watching')}
          </Button>
        ) : (
          <Button
            variant="outline"
            className="w-full"
            disabled={addWatchMutation.isPending}
            onClick={() => {
              addWatchMutation.mutate();
            }}
          >
            {t('watch.notifyWhenFree')}
          </Button>
        ))}

      {/* Report Issue */}
      <ReportIssue stationId={station.stationId} stationName={station.stationId} />

      {/* EV not detected warning -- informational only. Cable must be in
          before charging can start; the simulator hard-rejects RemoteStart
          on no-cable, so a bypass button would just create a stuck session. */}
      <ConfirmDialog
        open={showEvWarning}
        onOpenChange={setShowEvWarning}
        title={t('charger.evNotDetectedTitle')}
        description={t('charger.evNotDetectedDescription')}
        confirmLabel={t('common.ok')}
        hideCancel
        onConfirm={() => undefined}
      >
        {station.isSimulator && (
          <Alert variant="info" className="mb-4">
            <Info className="h-4 w-4" />
            <AlertDescription>{t('charger.simulatorPlugInHint')}</AlertDescription>
          </Alert>
        )}
        <EvPlugAnimation
          connectorType={
            station.evses.find((e) => e.evseId === selectedEvseId)?.connectors[0]?.connectorType
          }
        />
      </ConfirmDialog>
      <ConfirmDialog
        open={showRemoveFavorite}
        onOpenChange={setShowRemoveFavorite}
        title={t('favorites.confirmRemoveTitle')}
        description={t('favorites.confirmRemoveDescription')}
        confirmLabel={t('favorites.removeFromFavorites')}
        variant="destructive"
        onConfirm={() => {
          if (favoriteData?.favoriteId != null) {
            removeFavoriteMutation.mutate(favoriteData.favoriteId);
          }
        }}
      />
      <ConfirmDialog
        open={showRemoveWatch}
        onOpenChange={setShowRemoveWatch}
        title={t('watch.removeTitle')}
        description={t('watch.removeMessage')}
        confirmLabel={t('common.remove')}
        variant="destructive"
        isPending={removeWatchMutation.isPending}
        onConfirm={() => {
          if (watchData?.watchId != null) removeWatchMutation.mutate(watchData.watchId);
        }}
      />
    </div>
  );
}
