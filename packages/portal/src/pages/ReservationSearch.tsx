// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@/components/PageHeader';
import { StationSearchList } from '@/components/StationSearchList';
import { InfoNote } from '@/components/ui/info-note';
import { usePortalFeatures } from '@/hooks/use-portal-features';
import { chargerUnitQuery } from '@/lib/station-units';

export function ReservationSearch(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: features } = usePortalFeatures();
  if (features?.reservationEnabled === false) {
    return (
      <div className="space-y-4">
        <PageHeader backTo="/reservations" title={t('reservations.findStation')} />
        <InfoNote>{t('reservations.newTurnedOff')}</InfoNote>
      </div>
    );
  }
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
