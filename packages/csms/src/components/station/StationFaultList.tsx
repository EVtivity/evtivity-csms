// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useStationFaults } from '@/hooks/use-station-faults';
import { stationFaultText } from '@/lib/station-fault-text';
import { formatDateTime } from '@/lib/timezone';

/** The last fault of the station and of each EVSE with its cause, for the Details tab. */
export function StationFaultList({
  stationId,
  timezone,
}: {
  stationId: string;
  timezone: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const faults = useStationFaults(stationId);
  if (faults.length === 0) return <>{t('stations.noRecentFault')}</>;
  return (
    <ul className="space-y-1" data-testid="station-fault-list">
      {faults.map((fault) => (
        <li key={fault.evseId}>
          {fault.evseId > 0 && `${t('charts.evse', { id: fault.evseId })}: `}
          {stationFaultText(fault, t)}
          <span className="block text-xs font-normal text-muted-foreground">
            {formatDateTime(fault.faultedAt, timezone)}
          </span>
        </li>
      ))}
    </ul>
  );
}
