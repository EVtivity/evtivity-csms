// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { departureSourceLabel, type Departure } from './departure-types';

/**
 * Where a departure came from: Manual, Schedule, Import, Vehicle or Bus Depot
 * System (with the system's name when the reader may see it).
 */
export function DepartureSourceBadge({
  departure,
}: {
  departure: Pick<Departure, 'source' | 'depotSystemName'>;
}): React.JSX.Element {
  const { t } = useTranslation();
  const depot = departure.source === 'depot_system';
  return (
    <Badge
      variant={depot ? 'info' : 'outline'}
      // A long system name wraps: a pill would cut its lines at the corners. The fixed names
      // are one short word and stay whole.
      className={cn(
        'max-w-full rounded-md normal-case',
        depot ? 'whitespace-normal wrap-anywhere' : 'whitespace-nowrap',
      )}
      data-testid={depot ? 'depot-system-badge' : 'departure-source-badge'}
    >
      {departureSourceLabel(t, departure)}
    </Badge>
  );
}
