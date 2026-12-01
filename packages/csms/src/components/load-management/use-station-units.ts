// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { type CircuitStationStatus } from './CircuitStationTable';
import { unitBudgetsQueryKey, type UnitBudgetUnit } from './StationUnitBudgetRows';

interface UnitBudgetsReply {
  stationId: string;
  defaultPhases: number | null;
  units: UnitBudgetUnit[];
}

/** The units of a station with their budgets; the tree reads the same cache entry. */
export function useStationUnits(siteId: string, station: CircuitStationStatus) {
  return useQuery({
    queryKey: unitBudgetsQueryKey(siteId, station.id),
    queryFn: () =>
      api.get<UnitBudgetsReply>(`/v1/sites/${siteId}/stations/${station.id}/unit-budgets`),
    staleTime: 30_000,
    enabled: station.usesUnits === true,
  });
}
