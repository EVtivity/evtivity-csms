// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  FIRST_VEHICLE_YEAR,
  isVehicleYear,
  lastVehicleYear,
  vehicleYearOptions,
} from '@evtivity/lib/vehicle-year';
import { modelForMake } from '@evtivity/lib/vehicle-model';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Car } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { CreateButton } from '@/components/create-button';
import { Card, CardContent } from '@/components/ui/card';
import { Combobox } from '@/components/ui/combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { api, ApiError } from '@/lib/api';
import { changedFields } from '@/hooks/use-loaded-values';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import { getErrorMessage } from '@/lib/error-message';
import { formatDate } from '@/lib/utils';
import { useDriverTimezone } from '@/lib/timezone';
import { formatVehicleId } from '@evtivity/lib/vehicle-id';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { isVehicleBodyType, isVehicleColor } from '@evtivity/lib/vehicle-appearance';
import { VehicleAppearanceSelects, type VehicleAppearance } from './VehicleAppearanceSelects';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { FieldError, SaveError } from '@/components/ui/field-error';

const YEAR_OPTIONS = vehicleYearOptions();
interface Vehicle {
  id: string;
  make: string | null;
  model: string | null;
  year: string | null;
  color?: string | null;
  bodyType?: string | null;
  vin?: string | null;
  evccid?: string | null;
  autochargeEnabled?: boolean;
  autochargeBlocked?: boolean;
  lastSeen?: { stationId: string; siteName: string | null; at: string } | null;
}

interface VehicleLookup {
  makes: string[];
  models: { make: string; model: string }[];
}

function appearanceOf(vehicle: Vehicle): VehicleAppearance {
  return {
    color: isVehicleColor(vehicle.color) ? vehicle.color : null,
    bodyType: isVehicleBodyType(vehicle.bodyType) ? vehicle.bodyType : null,
  };
}

export function AccountVehicles(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState('');
  const [appearance, setAppearance] = useState<VehicleAppearance>({
    color: null,
    bodyType: null,
  });
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const timezone = useDriverTimezone();
  const {
    data: vehicles,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['portal-vehicles'],
    queryFn: () => api.get<Vehicle[]>('/v1/portal/vehicles'),
  });

  const { data: features } = usePortalFeatures();

  const autochargeMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.patch<Vehicle>(`/v1/portal/vehicles/${id}`, { autochargeEnabled: enabled }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['portal-vehicles'] });
    },
    onError: (err: unknown) => {
      toast({
        variant: 'destructive',
        title: getErrorMessage(err, t, 'vehicles.autochargeSaveFailed'),
      });
    },
  });

  const appearanceMutation = useMutation({
    mutationFn: ({ id, ...body }: { id: string } & Partial<VehicleAppearance>) =>
      api.patch<Vehicle>(`/v1/portal/vehicles/${id}`, body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['portal-vehicles'] });
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t, 'vehicles.saveFailed') });
    },
  });

  const { data: lookup } = useQuery({
    queryKey: ['portal-vehicle-lookup'],
    queryFn: () => api.get<VehicleLookup>('/v1/portal/vehicles/lookup'),
    staleTime: 5 * 60 * 1000,
  });

  const listedModels = lookup?.models;
  const filteredModels = useMemo(() => {
    if (listedModels == null) return [];
    const trimmed = make.trim().toLowerCase();
    if (trimmed === '') return listedModels.map((m) => m.model);
    return listedModels.filter((m) => m.make.toLowerCase() === trimmed).map((m) => m.model);
  }, [listedModels, make]);

  const yearError = year.trim() !== '' && !isVehicleYear(year.trim());

  const addMutation = useMutation({
    mutationFn: (body: {
      make: string;
      model: string;
      year?: string;
      color?: string;
      bodyType?: string;
    }) => api.post<Vehicle>('/v1/portal/vehicles', body),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['portal-vehicles'] });
      await queryClient.invalidateQueries({ queryKey: ['portal-vehicle-efficiency'] });
      setMake('');
      setModel('');
      setYear('');
      setAppearance({ color: null, bodyType: null });
      setHasSubmitted(false);
      setSubmitError(null);
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        const body = error.body as { code?: string } | null;
        if (body?.code === 'VALIDATION_ERROR' && yearError) {
          setSubmitError(
            t('vehicles.yearFormat', { from: FIRST_VEHICLE_YEAR, to: lastVehicleYear() }),
          );
          return;
        }
      }
      setSubmitError(t('vehicles.addFailed'));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/v1/portal/vehicles/${id}`),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['portal-vehicles'] });
      await queryClient.invalidateQueries({ queryKey: ['portal-vehicle-efficiency'] });
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t, 'vehicles.deleteFailed') });
      setPendingDeleteId(null);
    },
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    setSubmitError(null);
    if (make.trim() === '' || model.trim() === '') return;
    if (yearError) return;
    addMutation.mutate({
      make: make.trim(),
      model: model.trim(),
      ...(year.trim() !== '' ? { year: year.trim() } : {}),
      ...(appearance.color != null ? { color: appearance.color } : {}),
      ...(appearance.bodyType != null ? { bodyType: appearance.bodyType } : {}),
    });
  }

  function clearFeedback(): void {
    if (submitError != null) setSubmitError(null);
    if (addMutation.isError) addMutation.reset();
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">{t('vehicles.helper')}</p>

      {isLoading && <LoadingState />}

      {isError && (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      )}

      {vehicles != null && vehicles.length === 0 && (
        <EmptyState>{t('vehicles.noVehicles')}</EmptyState>
      )}

      {/* Card list mirrors Payment Methods / RFID Cards: Car icon + name on the
          left, year badge + trash on the right. */}
      <div className="space-y-2">
        {vehicles?.map((v) => {
          const label = [v.make ?? '', v.model ?? ''].filter((s) => s !== '').join(' ');
          const hasId = (v.vin ?? null) != null || (v.evccid ?? null) != null;
          // The switch shows where Autocharge is offered, and on a vehicle
          // that has it on (so the driver can always turn it off).
          const showAutocharge =
            hasId && (features?.autochargeEnabled === true || v.autochargeEnabled === true);
          return (
            <Card key={v.id} data-testid={`portal-vehicle-${v.id}`}>
              <CardContent className="space-y-3 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-3">
                    <Car className="h-5 w-5 shrink-0 text-muted-foreground" />
                    <p className="truncate text-sm font-medium">{label === '' ? '--' : label}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {v.year != null && v.year !== '' && <Badge variant="outline">{v.year}</Badge>}
                    <RemoveIconButton
                      title={t('vehicles.delete')}
                      onClick={() => {
                        setPendingDeleteId(v.id);
                      }}
                    />
                  </div>
                </div>
                <VehicleAppearanceSelects
                  label={label}
                  disabled={appearanceMutation.isPending}
                  value={appearanceOf(v)}
                  onChange={(next) => {
                    // Only the select that changed: the list may be older than the other one.
                    appearanceMutation.mutate({
                      id: v.id,
                      ...changedFields(next, appearanceOf(v)),
                    });
                  }}
                />
                {hasId && (
                  <DescriptionList className="space-y-1 text-xs">
                    {v.vin != null && (
                      <DescriptionItem label={t('vehicles.vin')} valueClassName="font-mono">
                        {v.vin}
                      </DescriptionItem>
                    )}
                    {v.evccid != null && (
                      <DescriptionItem label={t('vehicles.evccid')} valueClassName="font-mono">
                        {formatVehicleId(v.evccid)}
                      </DescriptionItem>
                    )}
                    {v.lastSeen != null && (
                      <DescriptionItem label={t('vehicles.lastSeen')} valueClassName="font-normal">
                        {t('vehicles.lastSeenValue', {
                          station: v.lastSeen.stationId,
                          time: formatDate(v.lastSeen.at, timezone),
                        })}
                      </DescriptionItem>
                    )}
                  </DescriptionList>
                )}
                {showAutocharge && (
                  <SettingToggleRow
                    label={t('vehicles.autocharge')}
                    description={
                      v.autochargeBlocked === true
                        ? t('vehicles.autochargeBlocked')
                        : t('vehicles.autochargeHelp')
                    }
                    aria-label={t('vehicles.autochargeFor', { vehicle: label })}
                    checked={v.autochargeEnabled === true}
                    disabled={
                      autochargeMutation.isPending ||
                      (v.autochargeBlocked === true && v.autochargeEnabled !== true)
                    }
                    onCheckedChange={(checked) => {
                      autochargeMutation.mutate({ id: v.id, enabled: checked });
                    }}
                  />
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <ConfirmDialog
        open={pendingDeleteId != null}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteId(null);
        }}
        title={t('vehicles.confirmDelete')}
        description={t('vehicles.confirmDeleteDesc')}
        confirmLabel={t('vehicles.delete')}
        variant="destructive"
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          if (pendingDeleteId == null) return;
          deleteMutation.mutate(pendingDeleteId, {
            onSuccess: () => {
              setPendingDeleteId(null);
            },
          });
          // Keep the dialog open until the mutation resolves; ConfirmDialog
          // closes itself on success when onConfirm doesn't return false.
          return false;
        }}
      />

      {/* Mobile-first form: each combobox + the submit button gets its own row
          on phones (where three side-by-side selects truncate the visible
          options to nothing), then collapses to a single row at sm+. */}
      <form onSubmit={handleSubmit} noValidate className="space-y-3">
        <div className="flex flex-col gap-2 sm:grid sm:grid-cols-3">
          <Combobox
            aria-label={t('vehicles.make')}
            placeholder={t('vehicles.make')}
            value={make}
            onChange={(v) => {
              setMake(v);
              clearFeedback();
            }}
            onCommit={(v) => {
              setModel(modelForMake(model, v, listedModels ?? []));
            }}
            options={lookup?.makes ?? []}
          />
          <Combobox
            aria-label={t('vehicles.model')}
            placeholder={t('vehicles.model')}
            value={model}
            onChange={(v) => {
              setModel(v);
              clearFeedback();
            }}
            options={filteredModels}
          />
          <Combobox
            aria-label={t('vehicles.year')}
            placeholder={t('vehicles.yearPlaceholder')}
            value={year}
            onChange={(v) => {
              setYear(v);
              clearFeedback();
            }}
            options={YEAR_OPTIONS}
            inputMode="numeric"
            maxLength={4}
            invalid={hasSubmitted && yearError}
          />
        </div>

        <VehicleAppearanceSelects
          value={appearance}
          onChange={(next) => {
            setAppearance(next);
            clearFeedback();
          }}
        />

        {hasSubmitted && yearError && (
          <FieldError>
            {t('vehicles.yearFormat', { from: FIRST_VEHICLE_YEAR, to: lastVehicleYear() })}
          </FieldError>
        )}
        {submitError != null && <SaveError>{submitError}</SaveError>}

        <CreateButton
          type="submit"
          label={t('vehicles.addVehicle')}
          fullWidth
          disabled={addMutation.isPending || make.trim() === '' || model.trim() === ''}
        />
      </form>
    </div>
  );
}
