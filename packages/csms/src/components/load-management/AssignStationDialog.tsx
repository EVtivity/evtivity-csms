// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
import { Button } from '@/components/ui/button';
import { CreateButton } from '@/components/create-button';
import { Badge } from '@/components/ui/badge';
import { Info, Zap } from 'lucide-react';
import { Link } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { limitCheckPath } from '@/components/station/limit-check/limit-check-types';
import { api } from '@/lib/api';
import { SearchInput } from '@/components/search-input';
import { getErrorMessage } from '@/lib/error-message';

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
  const availableStations = stations
    .filter((s) => !assignedSet.has(s.id))
    .filter(
      (s) =>
        filter.trim() === '' || s.stationId.toLowerCase().includes(filter.trim().toLowerCase()),
    );

  const mutation = useMutation({
    mutationFn: (stationId: string) =>
      api.patch(`/v1/sites/${siteId}/stations/${stationId}/circuit`, { circuitId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
      onAssigned();
      onClose();
      setSelectedId(null);
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) {
          mutation.reset();
          onClose();
        }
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
                <Link to={limitCheckPath(siteId, selectedId)} className="text-link hover:underline">
                  {t('loadManagement.runLimitCheck')}
                </Link>
              )}
            </AlertDescription>
          </Alert>

          <SearchInput
            value={filter}
            onDebouncedChange={setFilter}
            placeholder={t('loadManagement.searchComponents')}
            ariaLabel={t('loadManagement.searchComponents')}
            className="max-w-none"
          />

          {availableStations.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4 text-center">
              {filter.trim() === ''
                ? t('loadManagement.noAvailableStations')
                : t('loadManagement.noStationsMatch')}
            </p>
          ) : (
            <div className="space-y-1">
              {availableStations.map((station) => (
                <button
                  key={station.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(station.id);
                    mutation.reset();
                  }}
                  className={`w-full flex items-center gap-2 p-2 rounded-md text-sm transition-colors ${
                    selectedId === station.id
                      ? 'bg-primary/10 border border-primary'
                      : 'hover:bg-muted border border-transparent'
                  }`}
                >
                  <Zap className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 break-words text-left font-medium">
                    {station.stationId}
                  </span>
                  <Badge
                    variant={station.isOnline ? 'success' : 'outline'}
                    className="ml-auto shrink-0 text-xs"
                  >
                    {station.isOnline ? t('status.online') : t('status.offline')}
                  </Badge>
                </button>
              ))}
            </div>
          )}
        </DialogBody>

        {mutation.isError && (
          <p role="alert" className="text-sm text-destructive">
            {getErrorMessage(mutation.error, t, 'loadManagement.saveFailed')}
          </p>
        )}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              mutation.reset();
              onClose();
            }}
          >
            {t('common.cancel')}
          </Button>
          <CreateButton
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
