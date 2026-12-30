// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Textarea } from '@/components/ui/textarea';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { Input } from '@/components/ui/input';
import { TabPanel } from '@/components/ui/tab-panel';
import { StatTile } from '@/components/ui/stat-tile';
import { EnergyChart } from '@/components/charts/EnergyChart';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api, ApiError } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { formatEnergy, formatDurationMinutes, sessionSuccessText } from '@/lib/formatting';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { useSavedToast } from '@/components/saved-message';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Fleet {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

interface FleetMetrics {
  totalSessions: number;
  completedSessions: number;
  endedSessions: number;
  faultedSessions: number;
  sessionSuccessPercent: number;
  totalEnergyWh: number;
  avgSessionDurationMinutes: number;
  activeDrivers: number;
  totalDrivers: number;
  totalVehicles: number;
  periodMonths: number;
}

interface FleetDetailsTabProps {
  fleetId: string;
  fleet: Fleet;
}

function fleetForm(fleet: Fleet) {
  return {
    name: fleet.name,
    description: fleet.description ?? '',
  };
}

export function FleetDetailsTab({ fleetId, fleet }: FleetDetailsTabProps): React.JSX.Element {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  // Deleting a fleet removes its links at every site: all-site users only.
  const hasAllSiteAccess = useHasAllSiteAccess();
  // Editing needs fleets:write, as the API (fleet users and viewers read only).
  const canWrite = useHasPermission('fleets:write');
  const timezone = useUserTimezone();

  const [editing, setEditing] = useState(false);
  const [form, setForm, , base] = useLoadedValues(fleetForm(fleet), undefined, {
    recordId: editing ? fleet.id : 'closed',
  });
  const { name, description } = form;
  const setField = fieldSetter(setForm);
  const setName = setField('name');
  const setDescription = setField('description');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const {
    data: metrics,
    isLoadingError: metricsError,
    error: metricsFailure,
    refetch: refetchMetrics,
  } = useQuery({
    queryKey: ['fleets', fleetId, 'metrics'],
    queryFn: () => api.get<FleetMetrics>(`/v1/fleets/${fleetId}/metrics`),
    refetchInterval: 60_000,
  });

  const { data: energyData } = useQuery({
    queryKey: ['fleets', fleetId, 'energy-history'],
    queryFn: () =>
      api.get<{ date: string; energyWh: number }[]>(`/v1/fleets/${fleetId}/energy-history?days=7`),
  });

  const { data: driversResponse } = useQuery({
    queryKey: ['fleets', fleetId, 'drivers', 1],
    queryFn: () =>
      api.get<{ data: unknown[]; total: number }>(`/v1/fleets/${fleetId}/drivers?page=1&limit=1`),
  });

  const updateMutation = useMutation({
    mutationFn: (body: { name?: string; description?: string }) =>
      api.patch<Fleet>(`/v1/fleets/${fleetId}`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['fleets'] });
      void queryClient.invalidateQueries({ queryKey: ['fleets'] });
      setEditing(false);
      setHasSubmitted(false);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.delete<Fleet>(`/v1/fleets/${fleetId}`),
    onSuccess: () => {
      setDeleteOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['fleets'] });
      void navigate('/fleets');
    },
  });

  function startEdit(): void {
    setHasSubmitted(false);
    updateMutation.reset();
    setEditing(true);
  }

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (name.trim() === '') {
      errors.name = t('validation.required');
    }
    return errors;
  }

  const errors = getValidationErrors();

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    updateMutation.mutate(changedFields(form, base));
  }

  const driverCount = driversResponse?.total ?? 0;

  return (
    <div className="space-y-6">
      <TabPanel
        title={t('common.details')}
        actions={
          <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
            {canWrite && !editing && (
              <EditButton access="fleets:write" label={t('common.edit')} onClick={startEdit} />
            )}
            {hasAllSiteAccess && (
              <DisabledWithReason
                reason={driverCount > 0 ? t('fleets.removeDriversFirst') : ''}
                active={driverCount > 0}
              >
                <RemoveButton
                  access="fleets:write"
                  label={t('common.delete')}
                  onClick={() => {
                    deleteMutation.reset();
                    setDeleteOpen(true);
                  }}
                  disabled={deleteMutation.isPending || driverCount > 0}
                />
              </DisabledWithReason>
            )}
          </div>
        }
      >
        {editing ? (
          <form onSubmit={handleSave} noValidate className="space-y-4">
            <FormField id="edit-name" label={t('common.name')} error={hasSubmitted && errors.name}>
              <Input
                id="edit-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>
            <FormField id="edit-desc" label={t('common.description')}>
              <Textarea
                id="edit-desc"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                }}
              />
            </FormField>
            {updateMutation.isError && <SaveError error={updateMutation.error} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditing(false);
                }}
              />
              <SaveButton access="fleets:write" isPending={updateMutation.isPending} />
            </div>
          </form>
        ) : (
          <DescriptionList layout="grid">
            <DescriptionItem label={t('common.name')}>{fleet.name}</DescriptionItem>
            <DescriptionItem label={t('common.description')}>
              {/* Rows saved before v0.1.57 can hold an empty text. */}
              {fleet.description === '' ? '-' : (fleet.description ?? '-')}
            </DescriptionItem>
            <DescriptionItem label={t('common.created')}>
              {formatDateTime(fleet.createdAt, timezone)}
            </DescriptionItem>
            <DescriptionItem label={t('common.lastUpdated')}>
              {formatDateTime(fleet.updatedAt, timezone)}
            </DescriptionItem>
            <DescriptionItem label={t('fleets.totalDrivers')}>
              {driversResponse?.total ?? t('common.na')}
            </DescriptionItem>
          </DescriptionList>
        )}
      </TabPanel>

      {metricsError && (
        <TabPanel
          title={t('fleets.metrics')}
          isError
          {...(metricsFailure instanceof ApiError && metricsFailure.status === 404
            ? { errorMessage: getErrorMessage(metricsFailure, t) }
            : { onRetry: () => void refetchMetrics() })}
        />
      )}
      {metrics != null && (
        <TabPanel title={t('fleets.metrics')}>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
            <StatTile label={t('fleets.totalSessions')} value={String(metrics.totalSessions)} />
            <StatTile label={t('fleets.totalEnergy')} value={formatEnergy(metrics.totalEnergyWh)} />
            <StatTile
              label={t('fleets.avgSessionDuration')}
              value={formatDurationMinutes(metrics.avgSessionDurationMinutes)}
            />
            <StatTile label={t('fleets.activeDrivers')} value={String(metrics.activeDrivers)} />
            <StatTile
              label={t('fleets.sessionSuccess')}
              value={sessionSuccessText(metrics, t('common.na'))}
              hint={`${String(metrics.completedSessions)}/${String(metrics.endedSessions)}`}
            />
            <StatTile label={t('fleets.totalVehicles')} value={String(metrics.totalVehicles)} />
          </div>
        </TabPanel>
      )}

      {energyData?.some((day) => day.energyWh > 0) === true && <EnergyChart data={energyData} />}
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('fleets.deleteFleetTitle')}
        description={t('fleets.deleteFleetDescription', { name: fleet.name })}
        confirmLabel={t('common.delete')}
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          deleteMutation.mutate();
          return false;
        }}
      >
        {/* 409 FLEET_HAS_OPEN_BILLING or FLEET_HAS_RESERVATIONS: the fleet stays. */}
        {deleteMutation.isError && <SaveError error={deleteMutation.error} />}
      </ConfirmDialog>
    </div>
  );
}
