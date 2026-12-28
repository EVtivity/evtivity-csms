// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { CreateButton } from '@/components/create-button';
import { Info, Zap } from 'lucide-react';
import { EntityLink } from '@/components/entity-link';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { limitCheckPath } from '@/components/station/limit-check/limit-check-types';
import { api } from '@/lib/api';
import { EmptyState } from '@/components/ui/content-state';
import { FormField } from '@/components/ui/form-field';
import { SearchCombobox, SearchComboboxSelection } from '@/components/ui/search-combobox';
import { getErrorMessage } from '@/lib/error-message';
import { StationOnlineBadge } from '@/components/StationOnlineBadge';
import { CancelButton } from '@/components/cancel-button';
import { SaveError } from '@/components/ui/field-error';

interface StationStatus {
  id: string;
  stationId: string;
  currentDrawKw: number;
  allocatedLimitKw: number | null;
  maxPowerKw: number;
  loadPriority: number;
  isOnline: boolean;
  hasActiveSession: boolean;
}

interface AssignStationDialogProps {
  siteId: string;
  circuitId: string;
  stations: StationStatus[];
  assignedStationIds: string[];
  open: boolean;
  onClose: () => void;
  onAssigned: () => void;
}

export function AssignStationDialog({
  siteId,
  circuitId,
  stations,
  assignedStationIds,
  open,
  onClose,
  onAssigned,
}: AssignStationDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');

  const assignedSet = new Set(assignedStationIds);
  const unassigned = stations.filter((s) => !assignedSet.has(s.id));
  const selected = unassigned.find((s) => s.id === selectedId) ?? null;
  const availableStations = unassigned.filter(
    (s) => filter.trim() === '' || s.stationId.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  const mutation = useMutation({
    mutationFn: (stationId: string) =>
      api.patch(`/v1/sites/${siteId}/stations/${stationId}/circuit`, { circuitId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
      onAssigned();
      close();
    },
  });

  // The next opening starts empty, also after a cancelled one.
  function close(): void {
    mutation.reset();
    setSelectedId(null);
    setFilter('');
    onClose();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent scrollable className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('loadManagement.addStation')}</DialogTitle>
        </DialogHeader>

        <DialogBody className="space-y-4">
          <Alert variant="info" className="items-start" data-testid="assign-station-limit-check">
            <Info className="mt-0.5 h-4 w-4" aria-hidden="true" />
            <AlertDescription>
              {t('loadManagement.addStationLimitCheckNote')}{' '}
              {selectedId != null && (
                <EntityLink
                  fallback={null}
                  to={limitCheckPath(siteId, selectedId)}
                  onClick={close}
                  className="text-link hover:underline"
                >
                  {t('loadManagement.runLimitCheck')}
                </EntityLink>
              )}
            </AlertDescription>
          </Alert>

          <FormField id="assign-station-pick" label={t('loadManagement.station')} as="custom">
            {selected != null ? (
              <SearchComboboxSelection
                id="assign-station-pick"
                value={selected.stationId}
                clearLabel={t('common.clear')}
                onClear={() => {
                  setSelectedId(null);
                  mutation.reset();
                }}
              />
            ) : (
              <SearchCombobox
                id="assign-station-pick"
                query={filter}
                onQueryChange={setFilter}
                items={availableStations}
                searched={unassigned.length > 0}
                getKey={(station) => station.id}
                placeholder={t('loadManagement.searchComponents')}
                onSelect={(station) => {
                  setSelectedId(station.id);
                  setFilter('');
                  mutation.reset();
                }}
                renderItem={(station) => (
                  <span className="flex items-center gap-2">
                    <Zap className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 break-words font-medium">{station.stationId}</span>
                    <StationOnlineBadge isOnline={station.isOnline} className="ml-auto shrink-0" />
                  </span>
                )}
              />
            )}
            {selected == null && unassigned.length === 0 && (
              <EmptyState>{t('loadManagement.noAvailableStations')}</EmptyState>
            )}
          </FormField>
        </DialogBody>

        {mutation.isError && (
          <SaveError>{getErrorMessage(mutation.error, t, 'loadManagement.saveFailed')}</SaveError>
        )}

        <DialogFooter>
          <CancelButton
            onClick={() => {
              mutation.reset();
              close();
            }}
          />
          <CreateButton
            access="loadManagement:write"
            label={t('loadManagement.addStation')}
            disabled={selectedId == null || mutation.isPending}
            onClick={() => {
              if (selectedId != null) mutation.mutate(selectedId);
            }}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
