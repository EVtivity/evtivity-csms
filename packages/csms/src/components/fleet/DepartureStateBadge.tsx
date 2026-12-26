// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { isMissed, isSocUnknown, readinessVariant, type Departure } from './departure-types';

/**
 * The state of a departure, the same in every list: its readiness while it is ahead and
 * planned, then Completed or Missed, or Cancelled.
 */
export function DepartureStateBadge({
  departure,
  planning,
}: {
  departure: Departure;
  planning: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  if (isMissed(departure)) {
    return <Badge variant="destructive">{t('fleets.departures.missed')}</Badge>;
  }
  if (isSocUnknown(departure)) {
    return <Badge variant="warning">{t('fleets.departures.reasons.unknown_soc')}</Badge>;
  }
  if (departure.status !== 'scheduled') {
    return (
      <Badge variant={departure.status === 'cancelled' ? 'outline' : 'secondary'}>
        {t(`fleets.departures.statuses.${departure.status}`)}
      </Badge>
    );
  }
  if (!planning || departure.readiness == null) return <>-</>;
  return (
    <Badge variant={readinessVariant(departure.readiness)}>
      {t(`fleets.departures.readiness.${departure.readiness}`)}
    </Badge>
  );
}
