// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Select } from '@/components/ui/select';
import {
  isUnitRatingMissing,
  UnitRatingError,
} from '@/components/load-management/UnitRatingNotice';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { CreateButton } from '@/components/create-button';
import { useToast } from '@/components/ui/toast';
import { positionErrors } from '@/lib/position-errors';
import { changedFields } from '@/hooks/use-loaded-values';
import { api, ApiError, getApiErrorCode } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { useSavedToast } from '@/components/saved-message';
import type { StationUnit } from '@/lib/station-units';
import { apiFieldErrors } from '@evtivity/lib/api-field-errors';
import { FormField } from '@/components/ui/form-field';

/** The longest unit name the API stores (after trimming). */
const UNIT_NAME_MAX = 50;
/** The longest serial number the API stores (after trimming). */
const UNIT_SERIAL_MAX = 64;
/** The longest IPv6 text (an IPv4-mapped address in full form). */
const UNIT_IP_MAX = 45;
/** The longest unit model the API stores (OCPP 1.6 chargePointModel). */
const UNIT_MODEL_MAX = 20;

/**
 * A unit being added (`id` null) or edited: its name and the optional admin
 * metadata (serial number, IP address; an empty field means none).
 */
export interface UnitNameDraft {
  id: string | null;
  name: string;
  serialNumber: string;
  ipAddress: string;
  model: string;
  latitude: string;
  longitude: string;
  /** The fields of an edited unit as they were opened: a save sends the edited ones. */
  opened?: UnitNameDraft;
}

/** A draft for a new unit: every field empty. */
export function emptyUnitDraft(): UnitNameDraft {
  return {
    id: null,
    name: '',
    serialNumber: '',
    ipAddress: '',
    model: '',
    latitude: '',
    longitude: '',
  };
}

/** The draft of an existing unit, its empty fields as empty strings. */
export function unitDraftOf(unit: StationUnit): UnitNameDraft {
  const fields: UnitNameDraft = {
    id: unit.id,
    name: unit.name,
    serialNumber: unit.serialNumber ?? '',
    ipAddress: unit.ipAddress ?? '',
    model: unit.model ?? '',
    latitude: unit.latitude ?? '',
    longitude: unit.longitude ?? '',
  };
  return { ...fields, opened: fields };
}

/** The body of a create (empty fields left out) or an edit (empty fields clear). */
export function unitDraftBody(draft: UnitNameDraft): Record<string, string> {
  const fields = {
    serialNumber: draft.serialNumber.trim(),
    ipAddress: draft.ipAddress.trim(),
    model: draft.model.trim(),
    latitude: draft.latitude.trim(),
    longitude: draft.longitude.trim(),
  };
  if (draft.id == null) {
    return {
      name: draft.name,
      ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== '')),
    };
  }
  return { name: draft.name, ...fields };
}

interface UnitEvse {
  evseId: number;
  unitId?: string | null;
}

/** Reloads the units, the EVSEs and the station lists after a unit change. */
function useUnitRefresh(stationId: string): () => void {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'units'] });
    void queryClient.invalidateQueries({ queryKey: ['stations', stationId, 'connectors'] });
    void queryClient.invalidateQueries({ queryKey: ['stations'] });
  };
}

function useUnitError(): (err: unknown) => void {
  const { t } = useTranslation();
  const { toast } = useToast();
  return (err: unknown) => {
    toast({ variant: 'destructive', title: getErrorMessage(err, t) });
  };
}

/** Sets the unit of one EVSE (`PUT /v1/stations/:id/evses/:evseId/unit`). */
function useAssignEvseUnit(stationId: string, onDone?: () => void) {
  const refresh = useUnitRefresh(stationId);
  const onError = useUnitError();
  const savedToast = useSavedToast();
  return useMutation({
    mutationFn: ({ evseId, unitId }: { evseId: number; unitId: string | null }) =>
      api.put(`/v1/stations/${stationId}/evses/${String(evseId)}/unit`, { unitId }),
    onSuccess: () => {
      onDone?.();
      refresh();
      savedToast();
    },
    // The dialog shows which EVSEs lack a value, with the way to them.
    onError: (err: unknown) => {
      if (!isUnitRatingMissing(err)) onError(err);
    },
  });
}

/** The Create Unit and Edit Unit dialog. Open while `draft` is set. */
export function StationUnitNameDialog({
  stationId,
  draft,
  onDraftChange,
}: {
  stationId: string;
  draft: UnitNameDraft | null;
  onDraftChange: (draft: UnitNameDraft | null) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const refresh = useUnitRefresh(stationId);
  const onError = useUnitError();
  const save = useMutation({
    mutationFn: (value: UnitNameDraft) =>
      value.id == null
        ? api.post(`/v1/stations/${stationId}/units`, unitDraftBody(value))
        : api.patch(
            `/v1/stations/${stationId}/units/${value.id}`,
            changedFields(unitDraftBody(value), unitDraftBody(value.opened ?? value)),
          ),
    onSuccess: () => {
      savedToast();
      onDraftChange(null);
      refresh();
    },
    onError: (err) => {
      if (getApiErrorCode(err) === 'STATION_UNIT_NAME_IN_USE') {
        // Another person may have named the other unit meanwhile.
        refresh();
      } else if (apiFieldErrors(err instanceof ApiError ? err.body : null)['ipAddress'] == null) {
        onError(err);
      }
    },
  });
  // The draft whose save was refused for its position: a new or reopened draft starts without it.
  const [refusedId, setRefusedId] = useState<string | null | undefined>(undefined);
  const placeErrors = positionErrors(t, draft?.latitude ?? '', draft?.longitude ?? '');
  const showPlaceErrors = draft != null && refusedId === draft.id;
  // The field takes the whole name and says that it is too long, so nothing is left out silently.
  const nameLength = draft?.name.length ?? 0;
  const nameTooLong = nameLength > UNIT_NAME_MAX;
  // A name in use and a refused IP address show at their fields, any other refusal as a message.
  const nameInUse = getApiErrorCode(save.error) === 'STATION_UNIT_NAME_IN_USE';
  const close = (): void => {
    save.reset();
    onDraftChange(null);
  };
  const ipRefused =
    apiFieldErrors(save.error instanceof ApiError ? save.error.body : null)['ipAddress'] != null;
  return (
    <Dialog
      open={draft != null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {draft?.id == null ? t('stationUnits.createUnit') : t('stationUnits.editUnit')}
          </DialogTitle>
          {draft?.id == null && (
            <DialogDescription>{t('stationUnits.createUnitDescription')}</DialogDescription>
          )}
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft == null || nameTooLong) return;
            if (Object.keys(placeErrors).length > 0) {
              setRefusedId(draft.id);
              return;
            }
            save.mutate(draft);
          }}
        >
          <FormField
            id="station-unit-name"
            label={t('stationUnits.unitName')}
            help={nameTooLong ? undefined : t('stationUnits.unitNameHint', { max: UNIT_NAME_MAX })}
            error={
              nameTooLong
                ? t('stationUnits.unitNameTooLong', { max: UNIT_NAME_MAX, count: nameLength })
                : nameInUse && getErrorMessage(save.error, t)
            }
          >
            <Input
              id="station-unit-name"
              value={draft?.name ?? ''}
              onChange={(e) => {
                if (nameInUse) save.reset();
                if (draft != null) onDraftChange({ ...draft, name: e.target.value });
              }}
            />
          </FormField>
          <FormField id="station-unit-model" label={t('stations.model')}>
            <Input
              id="station-unit-model"
              maxLength={UNIT_MODEL_MAX}
              autoComplete="off"
              value={draft?.model ?? ''}
              onChange={(e) => {
                if (draft != null) onDraftChange({ ...draft, model: e.target.value });
              }}
            />
          </FormField>
          <FormField id="station-unit-serial" label={t('stationUnits.serialNumber')}>
            <Input
              id="station-unit-serial"
              maxLength={UNIT_SERIAL_MAX}
              autoComplete="off"
              value={draft?.serialNumber ?? ''}
              onChange={(e) => {
                if (draft != null) onDraftChange({ ...draft, serialNumber: e.target.value });
              }}
            />
          </FormField>
          <FormField
            id="station-unit-ip"
            label={t('stationUnits.ipAddress')}
            help={t('stationUnits.ipAddressHint')}
            error={ipRefused ? t('stationUnits.ipAddressInvalid') : undefined}
          >
            <Input
              id="station-unit-ip"
              maxLength={UNIT_IP_MAX}
              autoComplete="off"
              spellCheck={false}
              placeholder="192.168.1.20"
              value={draft?.ipAddress ?? ''}
              onChange={(e) => {
                save.reset();
                if (draft != null) onDraftChange({ ...draft, ipAddress: e.target.value });
              }}
            />
          </FormField>
          <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
            <FormField
              id="station-unit-latitude"
              label={t('stations.latitude')}
              error={showPlaceErrors && placeErrors.latitude}
            >
              <DecimalInput
                id="station-unit-latitude"
                grouping={false}
                value={draft?.latitude ?? ''}
                onChange={(value) => {
                  if (draft != null) onDraftChange({ ...draft, latitude: value });
                }}
                placeholder="47.995910"
                allowNegative
              />
            </FormField>
            <FormField
              id="station-unit-longitude"
              label={t('stations.longitude')}
              error={showPlaceErrors && placeErrors.longitude}
            >
              <DecimalInput
                id="station-unit-longitude"
                grouping={false}
                value={draft?.longitude ?? ''}
                onChange={(value) => {
                  if (draft != null) onDraftChange({ ...draft, longitude: value });
                }}
                placeholder="7.852220"
                allowNegative
              />
            </FormField>
          </div>
          <p className="text-xs text-muted-foreground">{t('stationUnits.positionHint')}</p>
          <DialogFooter>
            <CancelButton onClick={close} />
            <SaveButton
              access="stations:write"
              isPending={save.isPending}
              disabled={(draft?.name.trim() ?? '') === ''}
            />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The Delete Unit confirmation. Open while `unit` is set. */
export function StationUnitDeleteDialog({
  stationId,
  unit,
  onClose,
}: {
  stationId: string;
  unit: StationUnit | null;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const refresh = useUnitRefresh(stationId);
  const onError = useUnitError();
  const remove = useMutation({
    mutationFn: (unitId: string) => api.delete(`/v1/stations/${stationId}/units/${unitId}`),
    onSuccess: () => {
      onClose();
      refresh();
    },
    onError,
  });
  return (
    <ConfirmDialog
      open={unit != null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('stationUnits.deleteUnit')}
      description={t('stationUnits.deleteConfirm', { name: unit?.name ?? '' })}
      confirmLabel={t('stationUnits.deleteUnit')}
      variant="destructive"
      isPending={remove.isPending}
      onConfirm={() => {
        if (unit != null) remove.mutate(unit.id);
      }}
    />
  );
}

/**
 * The EVSEs a unit's Assign EVSE picker offers: every EVSE not in the unit,
 * the EVSEs without a unit first, then the EVSEs of the other units in the
 * station's unit order, each in EVSE number order.
 */
export function assignableEvses<E extends UnitEvse>(
  evses: readonly E[],
  units: readonly StationUnit[],
  unitId: string,
): E[] {
  const order = new Map(
    [...units]
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
      .map((u, i) => [u.id, i]),
  );
  const rank = (e: E): number =>
    e.unitId == null || !order.has(e.unitId) ? -1 : (order.get(e.unitId) ?? 0);
  return evses
    .filter((e) => e.unitId !== unitId)
    .sort((a, b) => rank(a) - rank(b) || a.evseId - b.evseId);
}

/**
 * The Assign EVSE dialog of a unit card: picks an EVSE that is not in the
 * unit and moves it there. An EVSE of another unit leaves that unit, since an
 * EVSE belongs to one unit only. Open while `unit` is set.
 */
export function StationUnitAssignDialog({
  stationId,
  unit,
  units,
  evses,
  onClose,
}: {
  stationId: string;
  unit: StationUnit | null;
  units: StationUnit[];
  evses: UnitEvse[];
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [evseId, setEvseId] = useState('');
  const close = (): void => {
    setEvseId('');
    assign.reset();
    onClose();
  };
  const assign = useAssignEvseUnit(stationId, close);
  const options = unit == null ? [] : assignableEvses(evses, units, unit.id);
  const unitName = (id: string | null | undefined): string =>
    units.find((u) => u.id === id)?.name ?? t('stationUnits.noUnit');
  return (
    <Dialog
      open={unit != null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('stationUnits.assignEvse')}</DialogTitle>
          <DialogDescription>
            {t('stationUnits.assignEvseDescription', { name: unit?.name ?? '' })}
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (unit != null && evseId !== '') {
              assign.mutate({ evseId: Number(evseId), unitId: unit.id });
            }
          }}
        >
          <FormField id="station-unit-assign-evse" label={t('stationUnits.evse')}>
            <Select
              id="station-unit-assign-evse"
              value={evseId}
              onChange={(e) => {
                assign.reset();
                setEvseId(e.target.value);
              }}
            >
              <option value="" disabled>
                {t('stationUnits.chooseEvse')}
              </option>
              {options.map((evse) => (
                <option key={evse.evseId} value={String(evse.evseId)}>
                  {t('stationUnits.evseInUnit', {
                    evse: t('charts.evse', { id: evse.evseId }),
                    unit: unitName(evse.unitId),
                  })}
                </option>
              ))}
            </Select>
          </FormField>
          {isUnitRatingMissing(assign.error) && (
            <UnitRatingError error={assign.error} stationDbId={stationId} />
          )}
          <DialogFooter>
            <CancelButton onClick={close} />
            <SaveButton
              access="stations:write"
              isPending={assign.isPending}
              disabled={evseId === ''}
            />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The Remove EVSE dialog of a unit card: picks one of the unit's EVSEs and
 * takes it out of the unit, so it moves to the EVSEs Without a Unit card.
 * Open while `unit` is set.
 */
export function StationUnitRemoveEvseDialog({
  stationId,
  unit,
  evses,
  onClose,
}: {
  stationId: string;
  unit: StationUnit | null;
  evses: UnitEvse[];
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [evseId, setEvseId] = useState('');
  const close = (): void => {
    setEvseId('');
    onClose();
  };
  const assign = useAssignEvseUnit(stationId, close);
  const options =
    unit == null
      ? []
      : evses.filter((e) => e.unitId === unit.id).sort((a, b) => a.evseId - b.evseId);
  return (
    <Dialog
      open={unit != null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('stationUnits.removeEvse')}</DialogTitle>
          <DialogDescription>
            {t('stationUnits.removeEvseDescription', { name: unit?.name ?? '' })}
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (unit != null && evseId !== '') {
              assign.mutate({ evseId: Number(evseId), unitId: null });
            }
          }}
        >
          <FormField id="station-unit-remove-evse" label={t('stationUnits.evse')}>
            <Select
              id="station-unit-remove-evse"
              value={evseId}
              onChange={(e) => {
                setEvseId(e.target.value);
              }}
            >
              <option value="" disabled>
                {t('stationUnits.chooseEvse')}
              </option>
              {options.map((evse) => (
                <option key={evse.evseId} value={String(evse.evseId)}>
                  {t('charts.evse', { id: evse.evseId })}
                </option>
              ))}
            </Select>
          </FormField>
          <DialogFooter>
            <CancelButton onClick={close} />
            <SaveButton
              access="stations:write"
              isPending={assign.isPending}
              disabled={evseId === ''}
            />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Create Unit on the EVSE & Connectors tab header, before Create EVSE, with its name
 * dialog. Renders nothing without `stations:write`.
 */
export function StationCreateUnitButton({
  stationId,
}: {
  stationId: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const canWrite = useHasPermission('stations:write');
  const [draft, setDraft] = useState<UnitNameDraft | null>(null);
  if (!canWrite) return null;
  return (
    <>
      <CreateButton
        access="stations:write"
        label={t('stationUnits.createUnit')}
        variant="outline"
        onClick={() => {
          setDraft(emptyUnitDraft());
        }}
      />
      <StationUnitNameDialog stationId={stationId} draft={draft} onDraftChange={setDraft} />
    </>
  );
}
