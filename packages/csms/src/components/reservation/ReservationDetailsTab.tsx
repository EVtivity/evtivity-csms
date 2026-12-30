// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { reservationStatusLabel } from '@/lib/reservation-status-label';
import { isOpenReservation, operatorTone } from '@evtivity/lib/record-status';
import { useState, useMemo } from 'react';
import { EntityLink } from '@/components/entity-link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowRightLeft, Ban } from 'lucide-react';
import { EditButton } from '@/components/edit-button';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { Button } from '@/components/ui/button';
import { DateTimeRangeControl } from '@/components/ui/date-time-range-control';
import { dateTimeRangeError, endNotAfterStart } from '@/lib/date-time-range';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { ConnectorSelect } from '@/components/connector-select';
import { DriverCombobox } from '@/components/driver-combobox';
import { StationCombobox } from '@/components/station-combobox';
import { useToast } from '@/components/ui/toast';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api, getApiErrorCode } from '@/lib/api';
import { toZonedInput, zonedInputToIso } from '@evtivity/lib/timezone';
import { formatDateTime } from '@/lib/timezone';
import { formatCents } from '@/lib/formatting';
import { reservationFeeLabel } from '@/lib/reservation-fee';
import type { CancellationFeeNow, ReservationCancellationFee } from '@/lib/reservation-fee';
import { evseIdOfChoice, useConnectorChoices } from '@/hooks/use-connector-choices';
import { usePortLabel } from '@/hooks/use-port-label';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { useHasPermission } from '@/lib/auth';
import { reservationFeePaymentsKey } from './ReservationFeePayments';
import { ReservationCancelNotice, type ReservationCancelResult } from './ReservationCancelNotice';
import { reservationStart } from '@evtivity/lib/reservation-window';

/** The cancellation fee as the operator saw it when ticking the box. */
interface AgreedFee {
  cents: number;
  currency: string;
  driverId: string | null;
  stationId: string;
}

interface ReservationData {
  id: string;
  reservationId: number;
  stationId: string;
  stationOcppId: string;
  siteId: string | null;
  siteName: string | null;
  evseId: string | null;
  evseOcppId: number | null;
  connectorType: string | null;
  connectorMaxPowerKw: string | null;
  driverId: string | null;
  driverFirstName: string | null;
  driverLastName: string | null;
  tokenId: string | null;
  tokenIdToken: string | null;
  tokenType: string | null;
  status: string;
  startsAt: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  cancelledBy: string | null;
  cancelReason: string | null;
  cancelNote: string | null;
  cancellationFeeCents: number;
  /** The currency of its payment record; null without one. */
  cancellationFeeCurrency?: string | null;
  /**
   * The fee of a cancel inside the cancellation window, tax included, on the
   * terms snapshotted when the reservation was made. Null when it is not open,
   * has no driver or no fee.
   */
  cancellationFee: ReservationCancellationFee | null;
  /** What cancelling charges now; absent when the server could not work it out. */
  cancellationFeeNow?: CancellationFeeNow | null;
  sessionId: string | null;
  sessionStatus: string | null;
  sessionEnergyWh: string | null;
  sessionCostCents: number | null;
  sessionStartedAt: string | null;
  sessionEndedAt: string | null;
}

export interface ReservationDetailsTabProps {
  reservation: ReservationData;
  timezone: string;
}

/** The station did not take the change: the reservation is the one there was. */
const STATION_SAID_NO = new Set(['RESERVATION_REJECTED', 'RESERVATION_TIMEOUT', 'STATION_OFFLINE']);

function ChangeError({ error }: { error: unknown }): React.JSX.Element | null {
  const { t } = useTranslation();
  if (error == null) return null;
  return (
    <div className="space-y-1">
      <SaveError error={error} />
      {STATION_SAID_NO.has(getApiErrorCode(error) ?? '') && (
        <p className="text-sm text-muted-foreground">{t('reservations.staysAsItWas')}</p>
      )}
    </div>
  );
}

function reservationForm(reservation: ReservationData, timezone: string) {
  return {
    // The EVSE alone: a reservation stores no connector, and its first one need not be number 1.
    editConnectorKey: reservation.evseOcppId != null ? String(reservation.evseOcppId) : '',
    editStartsAt: toZonedInput(reservationStart(reservation), timezone),
    editExpiresAt: toZonedInput(reservation.expiresAt, timezone),
    editDriver:
      reservation.driverId != null && reservation.driverFirstName
        ? {
            id: reservation.driverId,
            name: `${reservation.driverFirstName} ${reservation.driverLastName ?? ''}`.trim(),
          }
        : null,
  };
}

export function ReservationDetailsTab({
  reservation,
  timezone,
}: ReservationDetailsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const canWriteReservations = useHasPermission('reservations:write');
  const portLabel = usePortLabel();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [editing, setEditing] = useState(false);
  const [form, setForm, , base] = useLoadedValues(
    reservationForm(reservation, timezone),
    undefined,
    {
      recordId: editing ? reservation.id : 'closed',
    },
  );
  const { editConnectorKey, editStartsAt, editExpiresAt, editDriver } = form;
  const setField = fieldSetter(setForm);
  const setEditConnectorKey = setField('editConnectorKey');
  const setEditStartsAt = setField('editStartsAt');
  const setEditExpiresAt = setField('editExpiresAt');
  const setEditDriver = setField('editDriver');
  const [editSubmitted, setEditSubmitted] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  // The fee the operator agreed to charge, to whom and at which station, as it was shown;
  // another one of these unchecks the box.
  const [agreedFee, setAgreedFee] = useState<AgreedFee | null>(null);
  const [cancelNote, setCancelNote] = useState('');
  const [reassignOpen, setReassignOpen] = useState(false);
  const [reassignStation, setReassignStation] = useState<{ id: string; stationId: string } | null>(
    null,
  );
  const [reassignConnectorKey, setReassignConnectorKey] = useState('');

  const connectorChoices = useConnectorChoices(reservation.stationId, editing);

  const editMutation = useMutation({
    mutationFn: (body: {
      driverId?: string | null;
      evseId?: number | null;
      expiresAt?: string;
      startsAt?: string;
    }) => api.patch(`/v1/reservations/${reservation.id}`, body),
    onSuccess: () => {
      setEditing(false);
      setEditSubmitted(false);
    },
    // Also after a refusal: it can mean that the page shows an old status.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['reservations'] }),
  });

  const cancelMutation = useMutation({
    // The reservation it was for: Next and Previous show another one in the same tab.
    mutationFn: ({ id, fee }: { id: string; fee: AgreedFee | null }) =>
      api.delete<ReservationCancelResult>(`/v1/reservations/${id}`, {
        chargeCancellationFee: fee != null,
        // What was shown: another amount, currency, driver or station now cancels and charges
        // nothing.
        ...(fee != null
          ? {
              agreedFeeCents: fee.cents,
              agreedCurrency: fee.currency,
              agreedDriverId: fee.driverId,
              agreedStationId: fee.stationId,
            }
          : {}),
        reason: cancelNote.trim() === '' ? undefined : cancelNote.trim(),
      }),
    onSuccess: () => {
      setCancelOpen(false);
      setCancelNote('');
    },
    // Also after a failure: the answer can be lost after the cancel, or the fee is another one.
    onSettled: (_reply, _error, { id }) => {
      setAgreedFee(null);
      void queryClient.invalidateQueries({ queryKey: ['reservations'] });
      void queryClient.invalidateQueries({ queryKey: reservationFeePaymentsKey(id) });
    },
  });

  // Cancellation policy is system-wide. Reuse the public /portal/features
  // endpoint (no auth): the cancellation window and the currency a fee of now
  // is charged in. The fee amount comes with the reservation (its own terms).
  const policyQuery = useQuery({
    queryKey: ['reservation-cancellation-policy'],
    queryFn: () =>
      api.get<{
        reservationCancellationWindowMinutes: number;
        currency: string;
      }>('/v1/portal/features'),
    staleTime: 5 * 60_000,
  });
  const policyWindowMinutes = policyQuery.data?.reservationCancellationWindowMinutes ?? 0;
  const companyCurrency = policyQuery.data?.currency;
  const reservationFee = reservation.cancellationFee;
  const policyActive = reservationFee != null && policyWindowMinutes > 0;
  const policyFeeLabel =
    reservationFee != null && companyCurrency != null
      ? reservationFeeLabel(t, reservationFee, companyCurrency)
      : '';
  // A charged fee keeps the currency of its payment; the company can have changed its own.
  const chargedFeeCurrency = reservation.cancellationFeeCurrency ?? companyCurrency;
  const feeNow = reservation.cancellationFeeNow;
  const feeDue = feeNow != null && feeNow.grossCents > 0;
  const chargeFee =
    feeDue &&
    agreedFee?.cents === feeNow.grossCents &&
    agreedFee.currency === feeNow.currency &&
    agreedFee.driverId === reservation.driverId &&
    agreedFee.stationId === reservation.stationId;

  /** Why the fee is not offered; null when the reservation has none. */
  function noFeeText(): string | null {
    if (feeNow === null) return null;
    if (feeNow === undefined) return t('reservations.noFeeNow.unknown');
    switch (feeNow.noFeeReason) {
      case 'no_driver':
        return t('reservations.noFeeNow.no_driver');
      case 'no_payment_method':
        return t('reservations.noFeeNow.no_payment_method');
      case 'payments_not_configured':
        return t('reservations.noFeeNow.payments_not_configured');
      case 'payout_not_ready':
        return t('reservations.noFeeNow.payout_not_ready');
      case 'not_chargeable':
        return t('reservations.noFeeNow.not_chargeable');
      case 'too_early':
        return t('reservations.noFeeNow.too_early', {
          time: feeNow.feeFrom != null ? formatDateTime(feeNow.feeFrom, timezone) : '',
        });
      default:
        // A reservation without a fee: nothing to speak of.
        return null;
    }
  }
  const noFeeReason = noFeeText();

  const reassignMutation = useMutation({
    mutationFn: (body: { newStationOcppId: string; newEvseId?: number }) =>
      api.post(`/v1/reservations/${reservation.id}/reassign`, body),
    // Also after a refusal: it can mean that the page shows an old status.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['reservations'] }),
    onSuccess: () => {
      setReassignOpen(false);
      setReassignStation(null);
      setReassignConnectorKey('');
      toast({ title: t('reservations.reassignSuccess'), variant: 'success' });
    },
    // Errors are rendered inline inside the Reassign dialog; no toast here to
    // avoid showing the same message twice (and especially not stacking it on
    // every retry click).
  });

  const reassignChoices = useConnectorChoices(reassignStation?.id);
  const ownStation = useMemo(() => new Set([reservation.stationId]), [reservation.stationId]);

  const startsAt = reservationStart(reservation);
  // The station holds an active reservation: ReserveNow has no start time, so
  // the start is fixed (409 RESERVATION_START_FIXED).
  const startFixed = reservation.status !== 'scheduled';

  function startEdit(): void {
    editMutation.reset();
    setEditSubmitted(false);
    setEditing(true);
  }

  const reservationBody = (values: typeof form) => ({
    // From the key itself: the options may still load.
    evseId: evseIdOfChoice(values.editConnectorKey),
    startsAt: zonedInputToIso(values.editStartsAt, timezone, startsAt),
    expiresAt: zonedInputToIso(values.editExpiresAt, timezone, reservation.expiresAt),
    driverId: values.editDriver?.id ?? null,
  });

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setEditSubmitted(true);
    if (editExpiresAt.trim() === '') return;
    if (!startFixed && editStartsAt.trim() === '') return;
    if (endNotAfterStart(editStartsAt, editExpiresAt, timezone)) return;

    const { startsAt: editedStart, ...edited } = changedFields(
      reservationBody(form),
      reservationBody(base),
    );
    editMutation.mutate({
      ...edited,
      ...(!startFixed && editedStart !== undefined ? { startsAt: editedStart } : {}),
    });
  }

  const driverName =
    reservation.driverId != null && reservation.driverFirstName
      ? `${reservation.driverFirstName} ${reservation.driverLastName ?? ''}`.trim()
      : null;

  return (
    <>
      <TabPanel
        title={t('reservations.detailsTab')}
        actions={
          canWriteReservations && !editing && isOpenReservation(reservation.status) ? (
            <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
              <EditButton
                access="reservations:write"
                label={t('common.edit')}
                onClick={startEdit}
              />
              <Button
                variant="outline"
                className="gap-1.5"
                onClick={() => {
                  reassignMutation.reset();
                  setReassignStation(null);
                  setReassignConnectorKey('');
                  setReassignOpen(true);
                }}
              >
                <ArrowRightLeft className="h-4 w-4" />
                {t('reservations.reassign')}
              </Button>
              <Button
                variant="destructive"
                className="gap-1.5"
                onClick={() => {
                  // What the cancel costs is asked again now, not taken from an open page.
                  void queryClient.invalidateQueries({
                    queryKey: ['reservations', reservation.id],
                    exact: true,
                  });
                  cancelMutation.reset();
                  setCancelOpen(true);
                }}
              >
                <Ban className="h-4 w-4" />
                {t('reservations.cancelReservation')}
              </Button>
            </div>
          ) : undefined
        }
      >
        {cancelMutation.data != null && cancelMutation.variables.id === reservation.id && (
          <ReservationCancelNotice
            result={cancelMutation.data}
            feeAsked={cancelMutation.variables.fee != null}
            reservation={reservation}
            timezone={timezone}
          />
        )}
        {editing ? (
          <form onSubmit={handleSave} noValidate className="space-y-4">
            <FormField id="edit-connector-select" label={t('reservations.connector')}>
              <ConnectorSelect
                id="edit-connector-select"
                hasStation
                choices={connectorChoices}
                value={editConnectorKey}
                onChange={setEditConnectorKey}
              />
            </FormField>
            {startFixed && (
              <FormField
                id="edit-reservation-start"
                label={t('reservations.startsAt')}
                help={t('reservations.startFixedHint')}
                as="group"
              >
                <p className="text-sm">{formatDateTime(startsAt, timezone)}</p>
              </FormField>
            )}
            <DateTimeRangeControl
              id="edit-reservation"
              startHidden={startFixed}
              from={editStartsAt}
              to={editExpiresAt}
              onFromChange={setEditStartsAt}
              onToChange={setEditExpiresAt}
              labels={{ from: t('reservations.startsAt'), to: t('reservations.expiresAtLabel') }}
              errors={{
                from:
                  editSubmitted && editStartsAt.trim() === ''
                    ? t('validation.required')
                    : undefined,
                to:
                  editSubmitted && editExpiresAt.trim() === ''
                    ? t('validation.required')
                    : startFixed
                      ? dateTimeRangeError(editStartsAt, editExpiresAt, timezone, t)
                      : undefined,
              }}
            />
            <FormField id="reservations-driver-label" label={t('reservations.driverLabel')}>
              <DriverCombobox
                id="reservations-driver-label"
                value={editDriver}
                onSelect={setEditDriver}
              />
            </FormField>
            <ChangeError error={editMutation.error} />
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditing(false);
                  setEditSubmitted(false);
                }}
              />
              <SaveButton access="reservations:write" isPending={editMutation.isPending} />
            </div>
          </form>
        ) : (
          <DescriptionList layout="grid">
            <DescriptionItem label={t('stations.site')}>
              {reservation.siteName ?? '-'}
            </DescriptionItem>
            <DescriptionItem label={t('reservations.stationLabel')}>
              <EntityLink to={`/stations/${reservation.stationId}`} className="hover:underline">
                {reservation.stationOcppId}
              </EntityLink>
            </DescriptionItem>
            <DescriptionItem label={t('reservations.connector')}>
              {reservation.evseOcppId != null
                ? portLabel({
                    id: reservation.evseOcppId,
                    connectorType: reservation.connectorType,
                    maxPowerKw: reservation.connectorMaxPowerKw,
                  })
                : '-'}
            </DescriptionItem>
            <DescriptionItem label={t('reservations.statusLabel')}>
              <Badge variant={operatorTone('reservation', reservation.status)}>
                {reservationStatusLabel(reservation.status, t)}
              </Badge>
            </DescriptionItem>
            <DescriptionItem label={t('reservations.startsAt')}>
              {formatDateTime(startsAt, timezone)}
            </DescriptionItem>
            <DescriptionItem label={t('reservations.expiresAtLabel')}>
              {formatDateTime(reservation.expiresAt, timezone)}
            </DescriptionItem>
            <DescriptionItem label={t('reservations.driverLabel')}>
              {driverName != null ? (
                <EntityLink
                  to={`/drivers/${reservation.driverId ?? ''}`}
                  className="hover:underline"
                >
                  {driverName}
                </EntityLink>
              ) : (
                <span className="text-muted-foreground">{t('reservations.noDriver')}</span>
              )}
            </DescriptionItem>
            <DescriptionItem label={t('reservations.token')}>
              {reservation.tokenId != null && reservation.tokenIdToken != null ? (
                <EntityLink
                  to={`/tokens/${reservation.tokenId}`}
                  className="text-link hover:underline"
                >
                  <span>{reservation.tokenIdToken}</span>
                  {reservation.tokenType != null && (
                    <span className="ml-1 text-xs text-muted-foreground">
                      ({reservation.tokenType})
                    </span>
                  )}
                </EntityLink>
              ) : (
                <span className="text-muted-foreground">-</span>
              )}
            </DescriptionItem>
            <DescriptionItem label={t('reservations.createdAtLabel')}>
              {formatDateTime(reservation.createdAt, timezone)}
            </DescriptionItem>
            {reservation.status === 'cancelled' && reservation.cancelledBy != null && (
              <>
                <DescriptionItem label={t('reservations.cancelledByLabel')}>
                  {/* Dynamic key per actor enum value. */}
                  {t(`reservations.cancelledByActor.${reservation.cancelledBy}` as never)}
                </DescriptionItem>
                {reservation.cancelReason != null && (
                  <DescriptionItem label={t('reservations.cancelReasonLabel')}>
                    {/* Dynamic key per cancel-reason enum value. */}
                    {t(`reservations.cancelReason.${reservation.cancelReason}` as never)}
                  </DescriptionItem>
                )}
                {reservation.cancelNote != null && reservation.cancelNote.trim() !== '' && (
                  <DescriptionItem
                    label={t('reservations.cancelNoteLabel')}
                    span={2}
                    valueClassName="whitespace-pre-wrap"
                  >
                    {reservation.cancelNote}
                  </DescriptionItem>
                )}
                {reservation.cancellationFeeCents > 0 && chargedFeeCurrency != null && (
                  <DescriptionItem label={t('reservations.cancellationFee')}>
                    {formatCents(reservation.cancellationFeeCents, chargedFeeCurrency)}
                  </DescriptionItem>
                )}
              </>
            )}
            {policyActive && companyCurrency != null && reservation.status !== 'cancelled' && (
              <DescriptionItem label={t('reservations.cancellationPolicy')} span={2}>
                {t('reservations.cancellationPolicyText', {
                  fee: policyFeeLabel,
                  minutes: policyWindowMinutes,
                })}
              </DescriptionItem>
            )}
          </DescriptionList>
        )}
      </TabPanel>

      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={(open) => {
          setCancelOpen(open);
          if (!open) {
            setAgreedFee(null);
            setCancelNote('');
          }
        }}
        title={t('reservations.cancelReservation')}
        description={t('reservations.confirmCancel')}
        confirmLabel={t('reservations.cancel')}
        cancelLabel={t('reservations.keep')}
        variant="destructive"
        isPending={cancelMutation.isPending}
        // Closes with the answer (`onSuccess`): a failed cancel keeps the note.
        onConfirm={() => {
          cancelMutation.mutate({
            id: reservation.id,
            fee: chargeFee ? agreedFee : null,
          });
          return false;
        }}
      >
        <div className="grid gap-3">
          {feeDue ? (
            <CheckboxField
              id="reservation-cancel-charge-fee"
              label={t('reservations.chargeCancellationFeeLabel', {
                fee: reservationFeeLabel(t, feeNow, feeNow.currency),
              })}
              labelClassName="font-normal leading-5"
              rowClassName="items-start"
              checked={chargeFee}
              onChange={(e) => {
                setAgreedFee(
                  e.target.checked
                    ? {
                        cents: feeNow.grossCents,
                        currency: feeNow.currency,
                        driverId: reservation.driverId,
                        stationId: reservation.stationId,
                      }
                    : null,
                );
              }}
            />
          ) : (
            noFeeReason != null && (
              <p className="text-sm text-muted-foreground" data-testid="no-cancellation-fee">
                {noFeeReason}
              </p>
            )
          )}
          <FormField
            id="cancel-note"
            label={t('reservations.cancelReasonNoteLabel')}
            labelClassName="text-sm"
            compact
          >
            <Textarea
              id="cancel-note"
              value={cancelNote}
              onChange={(e) => {
                setCancelNote(e.target.value);
              }}
              placeholder={t('reservations.cancelReasonNotePlaceholder')}
              rows={3}
              maxLength={500}
            />
          </FormField>
          <SaveError error={cancelMutation.error} />
        </div>
      </ConfirmDialog>

      <Dialog open={reassignOpen} onOpenChange={setReassignOpen}>
        <DialogContent className="max-w-[95vw] md:max-w-lg overflow-visible">
          <DialogHeader>
            <DialogTitle>{t('reservations.reassignTitle')}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-4">
            <FormField id="reservations-station-label" label={t('reservations.stationLabel')}>
              <StationCombobox
                id="reservations-station-label"
                value={reassignStation}
                // A move within the station is an edit of its connector.
                excludeIds={ownStation}
                onSelect={(s) => {
                  setReassignStation(s);
                  setReassignConnectorKey('');
                }}
              />
            </FormField>
            <FormField id="reassign-connector-select" label={t('reservations.connector')}>
              <ConnectorSelect
                id="reassign-connector-select"
                hasStation={reassignStation != null}
                choices={reassignChoices}
                value={reassignConnectorKey}
                onChange={setReassignConnectorKey}
              />
            </FormField>
            <ChangeError error={reassignMutation.error} />
          </div>
          <DialogFooter>
            <CancelButton
              onClick={() => {
                setReassignOpen(false);
              }}
            />
            {canWriteReservations && (
              <Button
                className="relative"
                onClick={() => {
                  if (reassignStation == null) return;
                  const body: { newStationOcppId: string; newEvseId?: number } = {
                    newStationOcppId: reassignStation.stationId,
                  };
                  const newEvseId = evseIdOfChoice(reassignConnectorKey);
                  if (newEvseId != null) body.newEvseId = newEvseId;
                  reassignMutation.mutate(body);
                }}
                disabled={
                  reassignMutation.isPending || reassignStation == null || !reassignChoices.isLoaded
                }
              >
                <ButtonPendingLabel pending={reassignMutation.isPending}>
                  {t('common.confirm')}
                </ButtonPendingLabel>
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
