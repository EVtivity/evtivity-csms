// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

/** The last fault of one EVSE, or of the station itself (EVSE 0), from `GET /v1/stations/:id/faults`. */
export interface StationFault {
  evseId: number;
  code: string | null;
  detail: string | null;
  component: string | null;
  faultedAt: string;
}

/** The last faults of a station, newest first; the key sits under `stations`, so live events refresh it. */
export function useStationFaults(stationId: string): StationFault[] {
  const { data } = useQuery({
    queryKey: ['stations', stationId, 'faults'],
    queryFn: () => api.get<StationFault[]>(`/v1/stations/${stationId}/faults`),
    enabled: stationId !== '',
  });
  return data ?? [];
}
