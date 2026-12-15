// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { TabPanel } from '@/components/ui/tab-panel';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { SaveError } from '@/components/ui/field-error';

export interface StationPortalListingCardProps {
  stationId: string;
  portalListed: boolean;
}

/**
 * Station detail > QR codes: whether the driver portal lists the station in
 * its search, map and location pages. An unlisted station stays reachable by
 * its QR code, a link or a driver's favorite, RFID and app starts still work,
 * and roaming partners still see it while its site is published to them.
 */
export function StationPortalListingCard({
  stationId,
  portalListed,
}: StationPortalListingCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('stations:write');

  const mutation = useMutation({
    mutationFn: (listed: boolean) =>
      api.patch(`/v1/stations/${stationId}`, { portalListed: listed }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['stations', stationId] });
      void queryClient.invalidateQueries({ queryKey: ['audit'] });
    },
  });

  return (
    <TabPanel title={t('stations.portalListing.title')}>
      <SettingToggleRow
        id="station-portal-listing"
        confirm={false}
        label={t('stations.portalListing.label')}
        description={t('stations.portalListing.help')}
        checked={portalListed}
        onCheckedChange={
          canWrite
            ? () => {
                mutation.mutate(!portalListed);
              }
            : undefined
        }
        disabled={!canWrite || mutation.isPending}
      />
      {mutation.isError && <SaveError error={mutation.error} className="mt-2" />}
    </TabPanel>
  );
}
