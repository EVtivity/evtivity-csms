// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { CreateButton } from '@/components/create-button';
import { TabPanel } from '@/components/ui/tab-panel';
import { StationsTable } from '@/components/StationsTable';
import type { Station } from '@/components/StationsTable';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { Pagination } from '@/components/ui/pagination';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';

interface FleetStationsTabProps {
  fleetId: string;
}

export function FleetStationsTab({ fleetId }: FleetStationsTabProps): React.JSX.Element {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const timezone = useUserTimezone();

  const [removeStationId, setRemoveStationId] = useState<string | null>(null);

  const {
    data: stations,
    page,
    totalPages,
    setPage,
    isLoading,
    isError,
    refetch,
  } = usePaginatedQuery<Station>(['fleets', fleetId, 'stations'], `/v1/fleets/${fleetId}/stations`);

  // A removal that empties the last page steps back to the page before it.
  useEffect(() => {
    if (stations != null && page > totalPages) setPage(totalPages);
  }, [stations, page, totalPages, setPage]);

  const canWrite = useHasPermission('fleets:write');

  const removeStationMutation = useMutation({
    mutationFn: (stationId: string) => api.delete(`/v1/fleets/${fleetId}/stations/${stationId}`),
    onSuccess: () => {
      setRemoveStationId(null);
      void queryClient.invalidateQueries({ queryKey: ['fleets', fleetId, 'stations'] });
    },
  });

  return (
    <>
      <TabPanel
        title={t('fleets.stations')}
        actions={
          <CreateButton
            access="fleets:write"
            label={t('fleets.addStation')}
            onClick={() => {
              void navigate(`/fleets/${fleetId}/stations/add`);
            }}
          />
        }
      >
        <StationsTable
          stations={stations}
          timezone={timezone}
          showSite
          emptyMessage={t('fleets.noStations')}
          isLoading={isLoading}
          isError={isError}
          onRetry={refetch}
          {...(canWrite
            ? {
                onRemove: (station: Station) => {
                  setRemoveStationId(station.id);
                },
              }
            : {})}
        />
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </TabPanel>

      <ConfirmDialog
        open={removeStationId != null}
        onOpenChange={(open) => {
          if (open) return;
          setRemoveStationId(null);
          removeStationMutation.reset();
        }}
        title={t('fleets.removeStation')}
        description={t('fleets.confirmRemoveStation')}
        confirmLabel={t('fleets.removeStation')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        isPending={removeStationMutation.isPending}
        onConfirm={() => {
          if (removeStationId != null) removeStationMutation.mutate(removeStationId);
          return false;
        }}
      >
        {removeStationMutation.isError && <SaveError error={removeStationMutation.error} />}
      </ConfirmDialog>
    </>
  );
}
