// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { TabPanel } from '@/components/ui/tab-panel';
import { ReservationsTable } from '@/components/ReservationsTable';
import { ReservationsOffNote } from '@/components/reservation/ReservationsOffNote';
import { api } from '@/lib/api';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { useHasPermission } from '@/lib/auth';

interface Station {
  id: string;
  stationId: string;
  reservationsEnabled: boolean;
}

export interface StationReservationsTabProps {
  station: Station;
  timezone: string;
}

export function StationReservationsTab({
  station,
  timezone,
}: StationReservationsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('stations:write');

  const reservationToggleMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: (enabled: boolean) =>
      api.patch(`/v1/stations/${station.id}`, { reservationsEnabled: enabled }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['stations', station.id] });
    },
  });

  return (
    <>
      <TabPanel title={t('reservations.title')}>
        <SettingToggleRow
          id="stations-reservations-enabled"
          confirm={false}
          label={t('stations.reservationsEnabled')}
          description={t('stations.reservationsEnabledHelp')}
          checked={station.reservationsEnabled}
          onCheckedChange={
            canWrite
              ? () => {
                  reservationToggleMutation.mutate(!station.reservationsEnabled);
                }
              : undefined
          }
          disabled={!canWrite || reservationToggleMutation.isPending}
        />
        <ReservationsOffNote className="mt-3" />
      </TabPanel>
      <ReservationsTable stationId={station.id} timezone={timezone} hideStationName />
    </>
  );
}
