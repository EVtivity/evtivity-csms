// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { EntityLink } from '@/components/entity-link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { Trash2 } from 'lucide-react';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { CopyableId } from '@/components/copyable-id';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { Input } from '@/components/ui/input';
import { Combobox } from '@/components/ui/combobox';
import { TabPanel } from '@/components/ui/tab-panel';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { BlockButton, UnblockButton } from '@/components/block-button';
import { EntityHistoryTab } from '@/components/EntityHistoryTab';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { useTab } from '@/hooks/use-tab';
import { LoadingLogo } from '@/components/loading-logo';
import { formatVehicleId, isTypedEvccid, normalizeEvccid } from '@evtivity/lib/vehicle-id';
import { isVehicleBodyType, isVehicleColor } from '@evtivity/lib/vehicle-appearance';
import {
  VehicleAppearanceFields,
  vehicleAppearanceLabel,
  type VehicleAppearance,
} from '@/components/VehicleAppearanceFields';
import {
  VehicleBatteryFields,
  batteryBodyValue,
  batteryInputValue,
  formatBatteryValue,
  vehicleBatteryErrors,
  type VehicleBattery,
} from '@/components/VehicleBatteryFields';
import {
  VehicleAcPhasesField,
  acPhasesOf,
  vehicleAcPhasesLabel,
  type VehicleAcPhases,
} from '@/components/VehicleAcPhasesField';
import {
  VehiclePreconditioningFields,
  formatPreconditioningPower,
  preconditioningInputValues,
  preconditioningMinutesBody,
  preconditioningPowerBody,
  vehiclePreconditioningErrors,
  type VehiclePreconditioning,
} from '@/components/VehiclePreconditioningFields';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { LoadingState } from '@/components/ui/content-state';
import { FormField } from '@/components/ui/form-field';
import { InfoNote } from '@/components/ui/info-note';

interface Vehicle {
  id: string;
  driverId: string;
  make: string | null;
  model: string | null;
  year: string | null;
  vin: string | null;
  licensePlate: string | null;
  color: string | null;
  bodyType: string | null;
  batteryCapacityKwh: number | null;
  maxChargePowerKw: number | null;
  acPhases?: number | null;
  preconditioningPowerKw?: number | null;
  preconditioningMinutes?: number;
  evccid: string | null;
  autochargeEnabled: boolean;
  autochargeBlockedAt: string | null;
  lastSeen: { stationId: string; siteName: string | null; at: string } | null;
}

/** What a delete takes along and the sessions that stay, at the viewer's sites. */
interface VehicleUsage {
  plannedDepartures: number | null;
  schedules: number | null;
  sessions: number | null;
  usedAtOtherSites: boolean;
}

interface VehicleLookup {
  makes: string[];
  models: { make: string; model: string }[];
}

const CURRENT_YEAR = new Date().getFullYear();
const YEAR_OPTIONS: string[] = Array.from({ length: CURRENT_YEAR + 1 - 2010 + 1 }, (_, i) =>
  String(CURRENT_YEAR + 1 - i),
);

interface Driver {
  id: string;
  firstName: string;
  lastName: string;
}

export function VehicleDetail(): React.JSX.Element {
  const { id, vehicleId } = useParams<{ id: string; vehicleId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const { toast } = useToast();
  const timezone = useUserTimezone();
  const canWrite = useHasPermission('drivers:write');
  const canReadAudit = useHasPermission('audit:read');
  const [activeTab, setActiveTab] = useTab('details');
  const [blockOpen, setBlockOpen] = useState(false);
  const [evccid, setEvccid] = useState('');

  const [editing, setEditing] = useState(false);
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState('');
  const [vin, setVin] = useState('');
  const [licensePlate, setLicensePlate] = useState('');
  const [appearance, setAppearance] = useState<VehicleAppearance>({
    color: null,
    bodyType: null,
  });
  const [battery, setBattery] = useState<VehicleBattery>({
    batteryCapacityKwh: '',
    maxChargePowerKw: '',
  });
  const [acPhases, setAcPhases] = useState<VehicleAcPhases | null>(null);
  const [preconditioning, setPreconditioning] = useState<VehiclePreconditioning>(
    preconditioningInputValues(),
  );
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const { data: vehicle, isLoading } = useQuery({
    queryKey: ['drivers', id, 'vehicles', vehicleId],
    queryFn: () => api.get<Vehicle>(`/v1/drivers/${id ?? ''}/vehicles/${vehicleId ?? ''}`),
    enabled: id != null && vehicleId != null,
  });

  const { data: driver } = useQuery({
    queryKey: ['drivers', id],
    queryFn: () => api.get<Driver>(`/v1/drivers/${id ?? ''}`),
    enabled: id != null,
  });

  const { data: lookup } = useQuery({
    queryKey: ['vehicle-lookup'],
    queryFn: () => api.get<VehicleLookup>('/v1/vehicles/lookup'),
    staleTime: 5 * 60 * 1000,
  });

  const filteredModels = useMemo(() => {
    if (lookup == null) return [];
    const trimmed = make.trim().toLowerCase();
    if (trimmed === '') return lookup.models.map((m) => m.model);
    return lookup.models.filter((m) => m.make.toLowerCase() === trimmed).map((m) => m.model);
  }, [lookup, make]);

  const autochargeMutation = useMutation({
    mutationFn: (enabled: boolean) =>
      api.patch<Vehicle>(`/v1/drivers/${id ?? ''}/vehicles/${vehicleId ?? ''}`, {
        autochargeEnabled: enabled,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['drivers', id, 'vehicles'] });
    },
    onError: (err) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  const blockMutation = useMutation({
    mutationFn: (blocked: boolean) =>
      api.post<Vehicle>(
        `/v1/drivers/${id ?? ''}/vehicles/${vehicleId ?? ''}/${blocked ? 'block' : 'unblock'}`,
        {},
      ),
    onSuccess: (_data, blocked) => {
      void queryClient.invalidateQueries({ queryKey: ['drivers', id, 'vehicles'] });
      toast({
        variant: 'success',
        title: t(blocked ? 'vehicles.blockedToast' : 'vehicles.unblockedToast'),
      });
      setBlockOpen(false);
    },
  });

  const updateMutation = useMutation({
    mutationFn: (body: {
      make?: string;
      model?: string;
      year?: string | null;
      vin?: string | null;
      licensePlate?: string | null;
      evccid?: string | null;
      color?: string | null;
      bodyType?: string | null;
      batteryCapacityKwh?: number | null;
      maxChargePowerKw?: number | null;
      acPhases?: VehicleAcPhases | null;
      preconditioningPowerKw?: number | null;
      preconditioningMinutes?: number;
    }) => api.patch<Vehicle>(`/v1/drivers/${id ?? ''}/vehicles/${vehicleId ?? ''}`, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['drivers', id, 'vehicles', vehicleId] });
      void queryClient.invalidateQueries({ queryKey: ['drivers', id, 'vehicles'] });
      setEditing(false);
      setHasSubmitted(false);
    },
  });

  const {
    data: usage,
    isLoading: usageLoading,
    isError: usageFailed,
  } = useQuery({
    queryKey: ['drivers', id, 'vehicles', vehicleId, 'usage'],
    queryFn: () =>
      api.get<VehicleUsage>(`/v1/drivers/${id ?? ''}/vehicles/${vehicleId ?? ''}/usage`),
    enabled: deleteOpen,
    // The question names what a delete takes now, never a number of an earlier visit.
    staleTime: 0,
    gcTime: 0,
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.delete<undefined>(`/v1/drivers/${id ?? ''}/vehicles/${vehicleId ?? ''}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['drivers', id, 'vehicles'] });
      void navigate(`/drivers/${id ?? ''}?tab=vehicles`);
    },
  });

  function startEdit(): void {
    if (vehicle == null) return;
    setMake(vehicle.make ?? '');
    setModel(vehicle.model ?? '');
    setYear(vehicle.year ?? '');
    setVin(vehicle.vin ?? '');
    setLicensePlate(vehicle.licensePlate ?? '');
    setAppearance({
      color: isVehicleColor(vehicle.color) ? vehicle.color : null,
      bodyType: isVehicleBodyType(vehicle.bodyType) ? vehicle.bodyType : null,
    });
    setBattery({
      batteryCapacityKwh: batteryInputValue(vehicle.batteryCapacityKwh),
      maxChargePowerKw: batteryInputValue(vehicle.maxChargePowerKw),
    });
    setAcPhases(acPhasesOf(vehicle.acPhases));
    setPreconditioning(preconditioningInputValues(vehicle));
    setEvccid(vehicle.evccid != null ? formatVehicleId(vehicle.evccid) : '');
    setHasSubmitted(false);
    updateMutation.reset();
    setEditing(true);
  }

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!make.trim()) errors.make = t('validation.required');
    if (!model.trim()) errors.model = t('validation.required');
    if (year.trim() !== '' && !/^\d{4}$/.test(year.trim())) {
      errors.year = t('vehicles.yearFormat');
    }
    if (vin.trim() !== '' && !/^[A-HJ-NPR-Z0-9]{17}$/i.test(vin.trim())) {
      errors.vin = t('vehicles.vinFormat');
    }
    // An id the station sent stays valid; only a changed one is checked.
    if (
      evccid.trim() !== '' &&
      normalizeEvccid(evccid) !== vehicle?.evccid &&
      !isTypedEvccid(evccid)
    ) {
      errors.evccid = t('vehicles.evccidFormat');
    }
    Object.assign(errors, vehicleBatteryErrors(battery, t));
    Object.assign(errors, vehiclePreconditioningErrors(preconditioning, t));
    return errors;
  }

  const validationErrors = getValidationErrors();

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(validationErrors).length > 0) return;
    // An emptied optional field removes the stored value.
    const optional = (value: string, stored: string | null): string | null | undefined => {
      const trimmed = value.trim();
      if (trimmed !== '') return trimmed;
      return stored != null ? null : undefined;
    };
    const yearValue = optional(year, vehicle?.year ?? null);
    const vinValue = optional(vin, vehicle?.vin ?? null);
    const plateValue = optional(licensePlate, vehicle?.licensePlate ?? null);
    const evccidValue = optional(evccid, vehicle?.evccid ?? null);
    const capacityValue = batteryBodyValue(battery.batteryCapacityKwh);
    const maxPowerValue = batteryBodyValue(battery.maxChargePowerKw);
    const preconditioningPowerValue = preconditioningPowerBody(preconditioning);
    const preconditioningMinutesValue = preconditioningMinutesBody(preconditioning);
    updateMutation.mutate({
      make,
      model,
      ...(yearValue !== undefined ? { year: yearValue } : {}),
      ...(vinValue !== undefined ? { vin: vinValue } : {}),
      ...(plateValue !== undefined ? { licensePlate: plateValue } : {}),
      ...(evccidValue !== undefined ? { evccid: evccidValue } : {}),
      ...(appearance.color !== (vehicle?.color ?? null) ? { color: appearance.color } : {}),
      ...(appearance.bodyType !== (vehicle?.bodyType ?? null)
        ? { bodyType: appearance.bodyType }
        : {}),
      ...(capacityValue !== (vehicle?.batteryCapacityKwh ?? null)
        ? { batteryCapacityKwh: capacityValue }
        : {}),
      ...(maxPowerValue !== (vehicle?.maxChargePowerKw ?? null)
        ? { maxChargePowerKw: maxPowerValue }
        : {}),
      ...(acPhases !== acPhasesOf(vehicle?.acPhases) ? { acPhases } : {}),
      ...(preconditioningPowerValue !== (vehicle?.preconditioningPowerKw ?? null)
        ? { preconditioningPowerKw: preconditioningPowerValue }
        : {}),
      ...(preconditioningMinutesValue !== (vehicle?.preconditioningMinutes ?? 30)
        ? { preconditioningMinutes: preconditioningMinutesValue }
        : {}),
    });
  }

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (vehicle == null) {
    return <FieldError>{t('vehicles.vehicleNotFound')}</FieldError>;
  }

  const displayName = [vehicle.make, vehicle.model].filter(Boolean).join(' ') || '-';
  const blocked = vehicle.autochargeBlockedAt != null;
  const hasVehicleId = vehicle.vin != null || vehicle.evccid != null;

  return (
    <DetailPage
      backTo={`/drivers/${id ?? ''}?tab=vehicles`}
      title={displayName}
      subtitle={<CopyableId id={vehicle.id} />}
      badges={blocked && <Badge variant="destructive">{t('vehicles.blocked')}</Badge>}
    >
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="details">{t('common.details')}</TabsTrigger>
          {canReadAudit && <TabsTrigger value="history">{t('audit.history')}</TabsTrigger>}
        </TabsList>

        <TabsContent value="details">
          <TabPanel
            title={t('common.details')}
            actions={
              <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
                {!editing && (
                  <EditButton access="drivers:write" label={t('common.edit')} onClick={startEdit} />
                )}
                <RemoveButton
                  access="drivers:write"
                  label={t('common.delete')}
                  onClick={() => {
                    setDeleteOpen(true);
                  }}
                />
              </div>
            }
          >
            {editing ? (
              <form onSubmit={handleSave} noValidate className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
                  <FormField
                    id="edit-make"
                    label={t('vehicles.make')}
                    error={hasSubmitted && validationErrors.make}
                  >
                    <Combobox
                      id="edit-make"
                      value={make}
                      onChange={setMake}
                      options={lookup?.makes ?? []}
                    />
                  </FormField>
                  <FormField
                    id="edit-model"
                    label={t('vehicles.model')}
                    error={hasSubmitted && validationErrors.model}
                  >
                    <Combobox
                      id="edit-model"
                      value={model}
                      onChange={setModel}
                      options={filteredModels}
                    />
                  </FormField>
                  <FormField
                    id="edit-year"
                    label={t('vehicles.year')}
                    error={hasSubmitted && validationErrors.year}
                  >
                    <Combobox
                      id="edit-year"
                      value={year}
                      onChange={setYear}
                      options={YEAR_OPTIONS}
                      inputMode="numeric"
                      maxLength={4}
                    />
                  </FormField>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                  <FormField
                    id="edit-vin"
                    label={t('vehicles.vin')}
                    error={hasSubmitted && validationErrors.vin}
                  >
                    <Input
                      id="edit-vin"
                      value={vin}
                      onChange={(e) => {
                        setVin(e.target.value);
                      }}
                      maxLength={17}
                    />
                  </FormField>
                  <FormField id="edit-plate" label={t('vehicles.licensePlate')}>
                    <Input
                      id="edit-plate"
                      value={licensePlate}
                      onChange={(e) => {
                        setLicensePlate(e.target.value);
                      }}
                    />
                  </FormField>
                  <VehicleAppearanceFields
                    idPrefix="edit"
                    value={appearance}
                    onChange={setAppearance}
                  />
                  <VehicleBatteryFields
                    idPrefix="edit"
                    value={battery}
                    onChange={setBattery}
                    errors={hasSubmitted ? vehicleBatteryErrors(battery, t) : undefined}
                  />
                  <VehicleAcPhasesField idPrefix="edit" value={acPhases} onChange={setAcPhases} />
                  <VehiclePreconditioningFields
                    idPrefix="edit"
                    value={preconditioning}
                    onChange={setPreconditioning}
                    errors={
                      hasSubmitted ? vehiclePreconditioningErrors(preconditioning, t) : undefined
                    }
                  />
                  <FormField
                    id="edit-evccid"
                    label={t('vehicles.evccid')}
                    help={t('vehicles.evccidHelp')}
                    error={hasSubmitted && validationErrors.evccid}
                    className="md:col-span-2"
                  >
                    <Input
                      id="edit-evccid"
                      value={evccid}
                      onChange={(e) => {
                        setEvccid(e.target.value);
                      }}
                      maxLength={255}
                      invalid={hasSubmitted && validationErrors.evccid != null}
                    />
                  </FormField>
                </div>
                {updateMutation.isError && <SaveError error={updateMutation.error} />}
                <div className="flex justify-end gap-2">
                  <CancelButton
                    onClick={() => {
                      setEditing(false);
                      setHasSubmitted(false);
                    }}
                  />
                  <SaveButton access="drivers:write" isPending={updateMutation.isPending} />
                </div>
              </form>
            ) : (
              <DescriptionList layout="grid">
                <DescriptionItem label={t('vehicles.make')}>{vehicle.make ?? '-'}</DescriptionItem>
                <DescriptionItem label={t('vehicles.model')}>
                  {vehicle.model ?? '-'}
                </DescriptionItem>
                <DescriptionItem label={t('vehicles.year')}>{vehicle.year ?? '-'}</DescriptionItem>
                <DescriptionItem label={t('vehicles.vin')}>{vehicle.vin ?? '-'}</DescriptionItem>
                <DescriptionItem label={t('vehicles.licensePlate')}>
                  {vehicle.licensePlate ?? '-'}
                </DescriptionItem>
                <DescriptionItem label={t('vehicles.color')}>
                  {vehicleAppearanceLabel(t, 'colors', vehicle.color)}
                </DescriptionItem>
                <DescriptionItem label={t('vehicles.bodyType')}>
                  {vehicleAppearanceLabel(t, 'bodyTypes', vehicle.bodyType)}
                </DescriptionItem>
                <DescriptionItem label={t('vehicles.batteryCapacityKwh')}>
                  {formatBatteryValue(vehicle.batteryCapacityKwh, 'kWh') ?? '-'}
                </DescriptionItem>
                <DescriptionItem label={t('vehicles.maxChargePowerKw')}>
                  {formatBatteryValue(vehicle.maxChargePowerKw, 'kW') ?? '-'}
                </DescriptionItem>
                <DescriptionItem label={t('vehicles.acPhases')}>
                  {vehicleAcPhasesLabel(vehicle.acPhases, t)}
                </DescriptionItem>
                <DescriptionItem label={t('vehicles.preconditioningPowerKw')}>
                  {formatPreconditioningPower(vehicle.preconditioningPowerKw) ?? '-'}
                </DescriptionItem>
                <DescriptionItem label={t('vehicles.preconditioningMinutes')}>
                  {t('vehicles.preconditioningMinutesValue', {
                    count: vehicle.preconditioningMinutes ?? 30,
                  })}
                </DescriptionItem>
                <DescriptionItem label={t('vehicles.evccid')} valueClassName="font-mono">
                  {vehicle.evccid != null ? formatVehicleId(vehicle.evccid) : '-'}
                </DescriptionItem>
                <DescriptionItem label={t('vehicles.owner')}>
                  {driver != null ? (
                    <EntityLink to={`/drivers/${driver.id}`} className="text-link hover:underline">
                      {driver.firstName} {driver.lastName}
                    </EntityLink>
                  ) : (
                    '-'
                  )}
                </DescriptionItem>
              </DescriptionList>
            )}
          </TabPanel>

          <TabPanel
            title={t('vehicles.autocharge')}
            bodyClassName="space-y-4"
            actions={
              canWrite ? (
                blocked ? (
                  <UnblockButton
                    access="drivers:write"
                    label={t('vehicles.unblock')}
                    onClick={() => {
                      setBlockOpen(true);
                    }}
                  />
                ) : (
                  <BlockButton
                    access="drivers:write"
                    label={t('vehicles.block')}
                    onClick={() => {
                      setBlockOpen(true);
                    }}
                  />
                )
              ) : undefined
            }
          >
            <SettingToggleRow
              label={t('vehicles.autocharge')}
              description={
                hasVehicleId ? t('vehicles.autochargeHelp') : t('vehicles.autochargeNeedsId')
              }
              confirm={false}
              checked={vehicle.autochargeEnabled}
              disabled={!canWrite || autochargeMutation.isPending || !hasVehicleId}
              onCheckedChange={
                canWrite
                  ? (checked) => {
                      autochargeMutation.mutate(checked);
                    }
                  : undefined
              }
            />
            {blocked && <FieldError>{t('vehicles.blockedDescription')}</FieldError>}
            <DescriptionList layout="grid">
              <DescriptionItem label={t('vehicles.lastSeen')}>
                {vehicle.lastSeen != null
                  ? t('vehicles.lastSeenValue', {
                      station: vehicle.lastSeen.stationId,
                      time: formatDateTime(vehicle.lastSeen.at, timezone),
                    })
                  : t('vehicles.neverSeen')}
              </DescriptionItem>
            </DescriptionList>
          </TabPanel>
        </TabsContent>

        {canReadAudit && (
          <TabsContent value="history">
            <EntityHistoryTab entityType="vehicle" entityId={vehicle.id} />
          </TabsContent>
        )}
      </Tabs>

      <ConfirmDialog
        open={blockOpen}
        onOpenChange={setBlockOpen}
        variant={blocked ? 'default' : 'destructive'}
        title={t(blocked ? 'vehicles.unblock' : 'vehicles.block')}
        description={t(blocked ? 'vehicles.confirmUnblockDesc' : 'vehicles.confirmBlockDesc')}
        confirmLabel={t(blocked ? 'vehicles.unblock' : 'vehicles.block')}
        isPending={blockMutation.isPending}
        onConfirm={() => {
          blockMutation.mutate(!blocked);
          return false;
        }}
      >
        {blockMutation.isError && <SaveError error={blockMutation.error} />}
      </ConfirmDialog>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('vehicles.deleteVehicle')}
        description={t('vehicles.confirmDeleteDesc')}
        confirmLabel={t('common.delete')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          deleteMutation.mutate();
        }}
      >
        {usageLoading && <LoadingState />}
        {usageFailed && <InfoNote tone="warning">{t('vehicles.deleteUsageUnknown')}</InfoNote>}
        {(usage?.plannedDepartures ?? 0) + (usage?.schedules ?? 0) > 0 && (
          <InfoNote tone="warning">
            {t('vehicles.deleteTakesAlong', {
              departures: usage?.plannedDepartures ?? 0,
              schedules: usage?.schedules ?? 0,
            })}
          </InfoNote>
        )}
        {(usage?.sessions ?? 0) > 0 && (
          <InfoNote>{t('vehicles.deleteKeepsSessions', { count: usage?.sessions ?? 0 })}</InfoNote>
        )}
        {usage?.usedAtOtherSites === true && (
          <InfoNote tone="warning">{t('vehicles.deleteOtherSites')}</InfoNote>
        )}
        {deleteMutation.isError && <SaveError error={deleteMutation.error} />}
      </ConfirmDialog>
    </DetailPage>
  );
}
