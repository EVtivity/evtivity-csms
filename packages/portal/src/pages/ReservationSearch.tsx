// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { StationSearchList } from '@/components/StationSearchList';
import { chargerUnitQuery } from '@/lib/station-units';

export function ReservationSearch(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <div className="flex flex-1 min-h-0 flex-col gap-3">
      <StationSearchList
        backTo="/reservations"
        title={t('reservations.findStation')}
        searchPlaceholder={t('reservations.searchPlaceholder')}
        hideRoamingTab
        onSelect={(stationId, unitId) => {
          void navigate(`/reservations/new/${stationId}${chargerUnitQuery(unitId)}`);
        }}
      />
    </div>
  );
}
