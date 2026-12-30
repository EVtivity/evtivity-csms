// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { DateTimeRangeControl } from '@/components/ui/date-time-range-control';
import { Pagination } from '@/components/ui/pagination';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import {
  BulkReservationSlotRow,
  emptyBulkReservationSlot,
  type BulkReservationSlotState,
} from '@/components/fleet/BulkReservationSlotRow';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { refusalMessage } from '@/lib/error-message';
import { api } from '@/lib/api';
import { fromZonedInput, toZonedInput, zonedInputToIso } from '@evtivity/lib/timezone';
import { SiteTimeZone } from '@/lib/site-timezone';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { EntityLink } from '@/components/entity-link';
import { fleetReservationStatusVariant } from '@/lib/status-variants';
import { InfoNote } from '@/components/ui/info-note';
import {
  getDefaultStartsAt,
  getDefaultExpiresAt,
  validateReservationDateRange,
} from '@/lib/reservation-datetime';
import { useHasPermission } from '@/lib/auth';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { textsAt } from '@/lib/sort-texts';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { CancelButton } from '@/components/cancel-button';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useListPage } from '@/hooks/use-list-page';
import { evseIdOfChoice, stationConnectorsKey } from '@/hooks/use-connector-choices';
import { fleetReservationsKey } from '@/lib/list-query-keys';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { ReservationsOffNote } from '@/components/reservation/ReservationsOffNote';
import { reservationStart } from '@evtivity/lib/reservation-window';

/** The API accepts at most this many slots per bulk reservation. */
export const MAX_BULK_RESERVATION_SLOTS = 100;
/** The longest name the API accepts. */
const NAME_MAX_LENGTH = 255;

/** The sort keys of `GET /v1/fleets/:fleetId/reservations` (`fleetReservationListSort` in the API). */
export const FLEET_RESERVATION_SORT_KEYS = [
  'name',
  'status',
  'reservationCount',
  'startsAt',
  'expiresAt',
  'createdAt',
] as const;

type FleetReservationSortKey = (typeof FLEET_RESERVATION_SORT_KEYS)[number];

interface FleetReservation {
  id: string;
  fleetId: string;
  name: string | null;
  status: string;
  startsAt: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  reservationCount: number;
  /** Those that wait for their start or hold a station now: what Cancel All cancels. */
  openReservationCount: number;
  /** The slots whose own times differ from the booking's (one was moved by itself). */
  movedSlots?: Array<{
    id: string;
    stationOcppId: string;
    evseId: number | null;
    siteTimezone: string | null;
    startsAt: string | null;
    expiresAt: string;
  }>;
}

interface CreateResult {
  id: string;
  status: string;
  confirmed: number;
  failed: number;
  total: number;
  results: Array<{
    stationOcppId: string;
    evseId: number | null;
    reservationId: string | null;
    status: string;
    error: string | null;
    /** The code a single reservation is refused with, and the values its text names. */
    code?: string | null;
    details?: Record<string, string | number> | null;
  }>;
}

interface FleetReservationsTabProps {
  fleetId: string;
}

/** The tidy start a new booking opens with, as an instant. */
function defaultStartInstant(timezone: string): Date {
  return fromZonedInput(getDefaultStartsAt(timezone), timezone);
}

const NO_EVSES: ReadonlySet<number> = new Set();

/** The rows of the form by the station they name. */
function slotsByStation(
  slots: readonly BulkReservationSlotState[],
): Map<string, BulkReservationSlotState[]> {
  const byStation = new Map<string, BulkReservationSlotState[]>();
  for (const slot of slots) {
    if (slot.station == null) continue;
    const rows = byStation.get(slot.station.id);
    if (rows == null) byStation.set(slot.station.id, [slot]);
    else rows.push(slot);
  }
  return byStation;
}

/** The other rows of the form that name the station of this row. */
function otherSlotsAtStation(
  byStation: ReadonlyMap<string, BulkReservationSlotState[]>,
  slot: BulkReservationSlotState,
): BulkReservationSlotState[] {
  if (slot.station == null) return [];
  return (byStation.get(slot.station.id) ?? []).filter((other) => other.id !== slot.id);
}

/** The EVSEs those rows picked. One set for "none", so most rows need no new render. */
function pickedEvses(slots: readonly BulkReservationSlotState[]): ReadonlySet<number> {
  const evseIds = slots.flatMap((slot) => evseIdOfChoice(slot.connectorKey) ?? []);
  return evseIds.length === 0 ? NO_EVSES : new Set(evseIds);
}

export function FleetReservationsTab({ fleetId }: FleetReservationsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const userTimezone = useUserTimezone();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const canWrite = useHasPermission('reservations:write');
  const { reservationEnabled } = useFeatureFlags().flags;
  const { page, setPage, pageSize: limit, pageCount } = useListPage();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [cancelling, setCancelling] = useState<FleetReservation | null>(null);
  // Per-slot outcome of a create with rejected slots, shown until dismissed.
  const [createResult, setCreateResult] = useState<CreateResult | null>(null);

  // Form state. Defaults pre-fill startsAt = now + 5min (rounded to next 5-min)
  // and expiresAt = startsAt + 1h, mirroring the single-reservation create
  // form. Operators almost never want "now"; they want a tidy near-future slot.
  const [name, setName] = useState('');
  // Null: the default moment, which stays the same moment when the zone changes;
  // a time the operator entered stays as entered.
  const [defaultStart, setDefaultStart] = useState(() => defaultStartInstant(userTimezone));
  const [startsAtPick, setStartsAt] = useState<string | null>(null);
  const [expiresAtPick, setExpiresAt] = useState<string | null>(null);
  const [slots, setSlots] = useState<BulkReservationSlotState[]>(() => [
    emptyBulkReservationSlot(),
  ]);
  const stationSlots = slotsByStation(slots);
  // The times are in the zone of the sites when all chosen stations share one,
  // else in the user's; the form always names it.
  const slotZones = new Set(
    slots.flatMap((s) => (s.station != null ? [s.station.siteTimezone ?? userTimezone] : [])),
  );
  const [sharedZone] = slotZones;
  const formTimezone = slotZones.size === 1 && sharedZone != null ? sharedZone : userTimezone;
  const startsAt = startsAtPick ?? toZonedInput(defaultStart, formTimezone);
  const expiresAt =
    expiresAtPick ?? getDefaultExpiresAt(toZonedInput(defaultStart, formTimezone), formTimezone);
  const [hasSubmitted, setHasSubmitted] = useState(false);

  // System reservation policy (max-hours cap). Same source as the single
  // reservation create form so the hint and validation stay consistent.
  const policyQuery = useQuery({
    queryKey: ['reservation-policy'],
    queryFn: () => api.get<{ reservationMaxHours: number }>('/v1/portal/features'),
    staleTime: 5 * 60_000,
  });
  const maxHours = policyQuery.data?.reservationMaxHours ?? 0;

  const dateValidation = validateReservationDateRange({
    startsAt,
    expiresAt,
    timezone: formTimezone,
    maxHours,
    startsAtRequired: false,
  });
  const dateErrorLabel: Record<string, string> = {
    required: t('validation.required'),
    invalid: t('validation.required'),
    startsInPast: t('reservations.startsAtPastError'),
    expiresTooSoon: t('reservations.expiresTooSoonError'),
    windowTooShort: t('reservations.windowTooShortError'),
    tooLong: t('reservations.tooLongError', { hours: maxHours }),
  };

  const listSort = useListSort(
    FLEET_RESERVATION_SORT_KEYS,
    { status: textsAt(t, 'fleets.bookingStatus') },
    { name: t('common.unnamedReservation') },
  );
  // A new sort starts again at page 1.
  const sort: ListSort<FleetReservationSortKey> = {
    ...listSort,
    toggle: (key) => {
      setPage(1);
      listSort.toggle(key);
    },
  };
  const listQuery = new URLSearchParams({
    page: String(page),
    limit: String(limit),
    ...listSort.params,
  });

  const {
    data: response,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [...fleetReservationsKey(fleetId), page, limit, listSort.params],
    queryFn: () =>
      api.get<{ data: FleetReservation[]; total: number }>(
        `/v1/fleets/${fleetId}/reservations?${listQuery.toString()}`,
      ),
  });

  const totalPages = pageCount(response?.total ?? 0);

  const createMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.post<CreateResult>(`/v1/fleets/${fleetId}/reservations`, body),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: fleetReservationsKey(fleetId) });
      setDialogOpen(false);
      resetForm();
      toast({
        title: t('fleets.newBulkReservation'),
        description: `${t('fleets.slotsConfirmed', { confirmed: data.confirmed })}${data.failed > 0 ? `, ${t('fleets.slotsFailed', { failed: data.failed })}` : ''}`,
        variant: data.failed > 0 ? 'warning' : 'success',
      });
      if (data.failed > 0) setCreateResult(data);
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (id: string) =>
      api.delete<{ status: string; cancelledCount: number }>(`/v1/fleet-reservations/${id}`),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: fleetReservationsKey(fleetId) });
      setCancelling(null);
      toast({
        title: t('fleets.cancelFleetReservation'),
        description: `${String(data.cancelledCount)} ${t('reservations.cancelled')}`,
        variant: 'success',
      });
    },
  });

  function resetForm(): void {
    setName('');
    setDefaultStart(defaultStartInstant(userTimezone));
    setStartsAt(null);
    setExpiresAt(null);
    setSlots([emptyBulkReservationSlot()]);
    setHasSubmitted(false);
  }

  // The same functions on every render, so a change renders its own row only.
  const updateSlot = useCallback((next: BulkReservationSlotState): void => {
    setSlots((prev) => prev.map((s) => (s.id === next.id ? next : s)));
  }, []);
  const removeSlot = useCallback((id: number): void => {
    setSlots((prev) => prev.filter((s) => s.id !== id));
  }, []);

  function addSlot(): void {
    setSlots((prev) =>
      prev.length >= MAX_BULK_RESERVATION_SLOTS ? prev : [...prev, emptyBulkReservationSlot()],
    );
  }

  const nameError =
    name.length > NAME_MAX_LENGTH ? t('validation.maxLength', { max: NAME_MAX_LENGTH }) : undefined;

  function handleSubmit(): void {
    setHasSubmitted(true);
    if (
      dateValidation.startsAtError != null ||
      dateValidation.expiresAtError != null ||
      nameError != null ||
      slots.some((s) => s.station == null)
    ) {
      return;
    }
    if (expiresAt === '') return;
    // Two rows of one station each need a connector: the server refuses the whole station beside one.
    if (
      slots.some(
        (slot) => slot.connectorKey === '' && otherSlotsAtStation(stationSlots, slot).length > 0,
      )
    ) {
      return;
    }
    // A row whose connectors are still loading or failed (it shows that) would reserve the
    // whole station.
    const connectorsUnknown = slots.some((slot) => {
      if (slot.station == null) return false;
      const state = queryClient.getQueryState(stationConnectorsKey(slot.station.id));
      return state != null && state.data === undefined;
    });
    if (connectorsUnknown) return;

    const slotPayload = slots.flatMap((s) => {
      if (s.station == null) return [];
      const entry: Record<string, unknown> = { stationOcppId: s.station.stationId };
      const evseId = evseIdOfChoice(s.connectorKey);
      if (evseId != null) entry['evseId'] = evseId;
      if (s.driver != null) entry['driverId'] = s.driver.id;
      return [entry];
    });

    const body: Record<string, unknown> = {
      slots: slotPayload,
      expiresAt: zonedInputToIso(expiresAt, formTimezone),
    };
    if (name !== '') body['name'] = name;
    if (startsAt !== '') body['startsAt'] = zonedInputToIso(startsAt, formTimezone);

    createMutation.mutate(body);
  }

  // A booking with a live slot can be cancelled; completed, expired and cancelled are final.
  const canCancel = (status: string): boolean =>
    status === 'scheduled' || status === 'active' || status === 'partial';
  const statusLabel = (status: string): string => {
    switch (status) {
      case 'scheduled':
        return t('fleets.bookingStatus.scheduled');
      case 'active':
        return t('fleets.bookingStatus.active');
      case 'partial':
        return t('fleets.bookingStatus.partial');
      case 'completed':
        return t('fleets.bookingStatus.completed');
      case 'expired':
        return t('fleets.bookingStatus.expired');
      case 'cancelled':
        return t('fleets.bookingStatus.cancelled');
      default:
        return status;
    }
  };

  return (
    <>
      <TabPanel
        title={t('fleets.bulkReservations')}
        actions={
          canWrite && reservationEnabled ? (
            <CreateButton
              access="reservations:write"
              label={t('fleets.newBulkReservation')}
              onClick={() => {
                resetForm();
                createMutation.reset();
                setDialogOpen(true);
              }}
            />
          ) : undefined
        }
      >
        <ReservationsOffNote className="mb-3" />
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="name" sort={sort}>
                  {t('fleets.fleetReservationName')}
                </SortableTableHead>
                <SortableTableHead sortKey="status" sort={sort}>
                  {t('common.status')}
                </SortableTableHead>
                <SortableTableHead sortKey="reservationCount" sort={sort}>
                  {t('reservations.reservationCount')}
                </SortableTableHead>
                <SortableTableHead sortKey="startsAt" sort={sort}>
                  {t('reservations.startsAt')}
                </SortableTableHead>
                <SortableTableHead sortKey="expiresAt" sort={sort}>
                  {t('reservations.expiresAt')}
                </SortableTableHead>
                <SortableTableHead sortKey="createdAt" sort={sort}>
                  {t('reservations.createdAt')}
                </SortableTableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={7}>
                  <LoadingState />
                </TableStateRow>
              )}
              {isError && (
                <TableStateRow colSpan={7}>
                  <ErrorState
                    onRetry={() => {
                      void refetch();
                    }}
                  />
                </TableStateRow>
              )}
              {response?.data.map((fr) => (
                <TableRow key={fr.id}>
                  <TableCell className="whitespace-nowrap">
                    <span className="block max-w-xs truncate" title={fr.name ?? undefined}>
                      {fr.name != null && fr.name !== '' ? fr.name : t('common.unnamedReservation')}
                    </span>
                    {fr.movedSlots != null && fr.movedSlots.length > 0 && (
                      <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
                        {fr.movedSlots.map((slot) => (
                          <li key={slot.id}>
                            <EntityLink
                              to={`/reservations/${slot.id}`}
                              className="text-link hover:underline"
                            >
                              {slot.evseId != null
                                ? `${slot.stationOcppId}, ${t('reservations.evse')} ${String(slot.evseId)}`
                                : slot.stationOcppId}
                            </EntityLink>
                            {`: ${[slot.startsAt, slot.expiresAt]
                              .filter((at) => at != null)
                              .map((at) => formatDateTime(at, slot.siteTimezone ?? userTimezone))
                              .join(' - ')}`}
                          </li>
                        ))}
                      </ul>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant={fleetReservationStatusVariant(fr.status)}>
                      {statusLabel(fr.status)}
                    </Badge>
                  </TableCell>
                  <TableCell>{fr.reservationCount}</TableCell>
                  <TableCell>
                    {/* Without a start time the booking starts when it is made. */}
                    {formatDateTime(reservationStart(fr), userTimezone)}
                  </TableCell>
                  <TableCell>{formatDateTime(fr.expiresAt, userTimezone)}</TableCell>
                  <TableCell>{formatDateTime(fr.createdAt, userTimezone)}</TableCell>
                  <TableCell className="text-right">
                    {canWrite && canCancel(fr.status) && (
                      <RemoveIconButton
                        access="reservations:write"
                        title={t('fleets.cancelFleetReservation')}
                        onClick={() => {
                          setCancelling(fr);
                        }}
                      />
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {response?.data.length === 0 && (
                <TableStateRow colSpan={7}>
                  <EmptyState>{t('reservations.noReservations')}</EmptyState>
                </TableStateRow>
              )}
            </TableBody>
          </Table>
        </div>
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </TabPanel>

      {/* New Bulk Reservation Dialog */}
      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open) setDialogOpen(false);
        }}
      >
        <DialogContent className="max-w-[95vw] md:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('fleets.newBulkReservation')}</DialogTitle>
            <DialogDescription>{t('fleets.bulkReservations')}</DialogDescription>
          </DialogHeader>

          <form
            noValidate
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              handleSubmit();
            }}
          >
            <FormField
              id="fleet-reservation-name"
              label={t('fleets.fleetReservationName')}
              error={hasSubmitted ? nameError : undefined}
            >
              <Input
                id="fleet-reservation-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
                placeholder={t('fleets.fleetReservationName')}
              />
            </FormField>

            <SiteTimeZone timezone={formTimezone}>
              <DateTimeRangeControl
                id="fleet-reservation"
                from={startsAt}
                to={expiresAt}
                onFromChange={setStartsAt}
                onToChange={setExpiresAt}
                alwaysNameZone
                labels={{
                  from: t('reservations.startsAt'),
                  to: `${t('reservations.expiresAt')} *`,
                }}
                errors={{
                  from:
                    hasSubmitted && dateValidation.startsAtError != null
                      ? dateErrorLabel[dateValidation.startsAtError]
                      : undefined,
                  to:
                    hasSubmitted && dateValidation.expiresAtError != null
                      ? dateErrorLabel[dateValidation.expiresAtError]
                      : undefined,
                }}
              />
            </SiteTimeZone>

            {maxHours > 0 && (
              <InfoNote>{t('reservations.maxHoursHint', { hours: maxHours })}</InfoNote>
            )}

            {/* Station slots */}
            <FormField id="field-fleets-stations" label={t('fleets.stations')} as="group">
              <div className="grid gap-3">
                {slots.map((slot) => {
                  // A station can appear in several slots, but each connector
                  // only once: hide the connectors other slots picked here.
                  const others = otherSlotsAtStation(stationSlots, slot);
                  return (
                    <BulkReservationSlotRow
                      key={slot.id}
                      fleetId={fleetId}
                      slot={slot}
                      onChange={updateSlot}
                      onRemove={slots.length > 1 ? removeSlot : null}
                      takenEvses={pickedEvses(others)}
                      stationShared={others.length > 0}
                      submitted={hasSubmitted}
                    />
                  );
                })}
              </div>
              <div>
                <CreateButton
                  access="local"
                  label={t('fleets.addStation')}
                  variant="outline"
                  size="sm"
                  onClick={addSlot}
                  disabled={slots.length >= MAX_BULK_RESERVATION_SLOTS}
                />
              </div>
              {slots.length >= MAX_BULK_RESERVATION_SLOTS && (
                <p className="text-sm text-muted-foreground">
                  {t('fleets.maxSlotsReached', { max: MAX_BULK_RESERVATION_SLOTS })}
                </p>
              )}
            </FormField>

            {createMutation.isError && <SaveError error={createMutation.error} />}
            <DialogFooter>
              <CancelButton
                onClick={() => {
                  setDialogOpen(false);
                }}
              />
              <CreateButton
                access="reservations:write"
                type="submit"
                disabled={createMutation.isPending}
                label={t('common.create')}
                pending={createMutation.isPending}
              />
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Per-slot result of a create with rejected slots */}
      <Dialog
        open={createResult != null}
        onOpenChange={(open) => {
          if (!open) setCreateResult(null);
        }}
      >
        <DialogContent className="max-w-[95vw] md:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('fleets.bulkResultTitle')}</DialogTitle>
            <DialogDescription>
              {createResult != null
                ? `${t('fleets.slotsConfirmed', { confirmed: createResult.confirmed })}, ${t('fleets.slotsFailed', { failed: createResult.failed })}`
                : ''}
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm font-medium">{t('fleets.bulkResultRejected')}</p>
          <ul className="grid gap-2 text-sm" data-testid="bulk-reservation-rejected">
            {createResult?.results
              .filter((r) => r.status === 'rejected')
              .map((r, i) => (
                <li key={`${r.stationOcppId}-${String(i)}`} className="rounded-md border p-2">
                  <div className="font-medium wrap-anywhere">
                    {r.stationOcppId}
                    {r.evseId != null ? ` (${t('reservations.evse')} ${String(r.evseId)})` : ''}
                  </div>
                  {r.error != null && (
                    <div className="text-muted-foreground wrap-anywhere">
                      {refusalMessage({ code: r.code, error: r.error, details: r.details }, t)}
                    </div>
                  )}
                </li>
              ))}
          </ul>
          <DialogFooter>
            <Button
              type="button"
              onClick={() => {
                setCreateResult(null);
              }}
            >
              {t('common.close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Cancel Confirmation Dialog */}
      <ConfirmDialog
        open={cancelling != null}
        onOpenChange={(open) => {
          if (open) return;
          setCancelling(null);
          cancelMutation.reset();
        }}
        title={t('fleets.cancelFleetReservation')}
        description={t('fleets.confirmCancelBooking', {
          count: cancelling?.openReservationCount ?? 0,
        })}
        confirmLabel={t('fleets.cancelFleetReservation')}
        cancelLabel={t('fleets.keepBooking')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        isPending={cancelMutation.isPending}
        onConfirm={() => {
          if (cancelling != null) cancelMutation.mutate(cancelling.id);
          return false;
        }}
      >
        {cancelMutation.isError && <SaveError error={cancelMutation.error} />}
      </ConfirmDialog>
    </>
  );
}
