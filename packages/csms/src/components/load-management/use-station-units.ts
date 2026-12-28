// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { queryOptions, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { type CircuitStationStatus } from './CircuitStationTable';
import { unitBudgetsQueryKey, type UnitBudgetUnit } from './unit-budget-types';

interface UnitBudgetsReply {
  stationId: string;
  defaultPhases: number | null;
  units: UnitBudgetUnit[];
}

/** The one request for the units of a station: the tree, its search and the details share it. */
export function stationUnitsQuery(siteId: string, stationId: string) {
  return queryOptions({
    queryKey: unitBudgetsQueryKey(siteId, stationId),
    queryFn: () =>
      api.get<UnitBudgetsReply>(`/v1/sites/${siteId}/stations/${stationId}/unit-budgets`),
    staleTime: 30_000,
  });
}

/** The units of a station with their budgets. */
export function useStationUnits(siteId: string, station: CircuitStationStatus) {
  return useQuery({
    ...stationUnitsQuery(siteId, station.id),
    enabled: station.usesUnits === true,
  });
}
