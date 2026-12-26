// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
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
  parseSlotEvseId,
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
import { api, ApiError } from '@/lib/api';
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
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { CancelButton } from '@/components/cancel-button';
import { FormField } from '@/components/ui/form-field';
import { useListPage } from '@/hooks/use-list-page';
import { fleetReservationsKey } from '@/lib/list-query-keys';

/** The API accepts at most this many slots per bulk reservation. */
export const MAX_BULK_RESERVATION_SLOTS = 100;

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
  }>;
}

interface FleetReservationsTabProps {
  fleetId: string;
}

/** The tidy start a new booking opens with, as an instant. */
function defaultStartInstant(timezone: string): Date {
  return fromZonedInput(getDefaultStartsAt(timezone), timezone);
}

export function FleetReservationsTab({ fleetId }: FleetReservationsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const userTimezone = useUserTimezone();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const canWrite = useHasPermission('reservations:write');
  const { page, setPage, pageSize: limit, pageCount } = useListPage();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [cancelId, setCancelId] = useState<string | null>(null);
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
  const [slots, setSlots] = useState<BulkReservationSlotState[]>([emptyBulkReservationSlot()]);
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

  const listSort = useListSort(FLEET_RESERVATION_SORT_KEYS);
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
    isError,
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
    onError: (error) => {
      const message =
        error instanceof ApiError
          ? ((error.body as Record<string, string> | null)?.error ?? error.message)
          : error.message;
      toast({
        title: t('common.error'),
        description: message,
        variant: 'destructive',
      });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (id: string) =>
      api.delete<{ status: string; cancelledCount: number }>(`/v1/fleet-reservations/${id}`),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: fleetReservationsKey(fleetId) });
      setCancelId(null);
      toast({
        title: t('fleets.cancelFleetReservation'),
        description: `${String(data.cancelledCount)} ${t('reservations.cancelled')}`,
        variant: 'success',
      });
    },
    onError: (error) => {
      const message =
        error instanceof ApiError
          ? ((error.body as Record<string, string> | null)?.error ?? error.message)
          : error.message;
      toast({
        title: t('common.error'),
        description: message,
        variant: 'destructive',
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

  function updateSlot(index: number, next: BulkReservationSlotState): void {
    setSlots((prev) => prev.map((s, i) => (i === index ? next : s)));
  }

  function removeSlot(index: number): void {
    setSlots((prev) => prev.filter((_, i) => i !== index));
  }

  function addSlot(): void {
    setSlots((prev) =>
      prev.length >= MAX_BULK_RESERVATION_SLOTS ? prev : [...prev, emptyBulkReservationSlot()],
    );
  }

  function handleSubmit(): void {
    setHasSubmitted(true);
    if (
      dateValidation.startsAtError != null ||
      dateValidation.expiresAtError != null ||
      slots.every((s) => s.station == null)
    ) {
      return;
    }
    if (expiresAt === '') return;

    const slotPayload = slots
      .filter((s) => s.station != null)
      .map((s) => {
        const station = s.station;
        if (station == null) return null;
        const entry: Record<string, unknown> = { stationOcppId: station.stationId };
        const evseId = parseSlotEvseId(s.connectorKey);
        if (evseId != null) entry['evseId'] = evseId;
        if (s.driver != null) entry['driverId'] = s.driver.id;
        return entry;
      })
      .filter((e): e is Record<string, unknown> => e != null);

    if (slotPayload.length === 0) return;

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
          canWrite ? (
            <CreateButton
              access="reservations:write"
              label={t('fleets.newBulkReservation')}
              onClick={() => {
                resetForm();
                setDialogOpen(true);
              }}
            />
          ) : undefined
        }
      >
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
                    {fr.name != null && fr.name !== '' ? fr.name : t('common.unnamedReservation')}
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
                    {fr.startsAt != null ? (
                      formatDateTime(fr.startsAt, userTimezone)
                    ) : (
                      <span className="text-muted-foreground">{t('common.na')}</span>
                    )}
                  </TableCell>
                  <TableCell>{formatDateTime(fr.expiresAt, userTimezone)}</TableCell>
                  <TableCell>{formatDateTime(fr.createdAt, userTimezone)}</TableCell>
                  <TableCell className="text-right">
                    {canWrite && canCancel(fr.status) && (
                      <RemoveIconButton
                        access="reservations:write"
                        title={t('fleets.cancelFleetReservation')}
                        onClick={() => {
                          setCancelId(fr.id);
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
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              handleSubmit();
            }}
          >
            <FormField id="fleet-reservation-name" label={t('fleets.fleetReservationName')}>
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
                {slots.map((slot, index) => {
                  // A station can appear in several slots, but each connector
                  // only once: hide the connectors other slots picked here.
                  const others = new Set<string>();
                  for (let j = 0; j < slots.length; j++) {
                    if (j === index) continue;
                    const other = slots[j];
                    if (
                      other?.station != null &&
                      other.station.id === slot.station?.id &&
                      other.connectorKey !== ''
                    ) {
                      others.add(other.connectorKey);
                    }
                  }
                  return (
                    <BulkReservationSlotRow
                      key={index}
                      slot={slot}
                      onChange={(next) => {
                        updateSlot(index, next);
                      }}
                      onRemove={
                        slots.length > 1
                          ? () => {
                              removeSlot(index);
                            }
                          : null
                      }
                      excludeConnectorKeys={others}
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
                    <div className="text-muted-foreground wrap-anywhere">{r.error}</div>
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
        open={cancelId != null}
        onOpenChange={(open) => {
          if (!open) setCancelId(null);
        }}
        title={t('fleets.cancelFleetReservation')}
        description={t('reservations.confirmCancel')}
        confirmLabel={t('fleets.cancelFleetReservation')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        isPending={cancelMutation.isPending}
        onConfirm={() => {
          if (cancelId != null) {
            cancelMutation.mutate(cancelId);
          }
        }}
      />
    </>
  );
}
