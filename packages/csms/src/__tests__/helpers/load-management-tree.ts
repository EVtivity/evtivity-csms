// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { CircuitStationStatus } from '@/components/load-management/CircuitStationTable';
import type { DetailNode } from '@/components/load-management/infrastructure-detail-tree';

/** A panel with one circuit that holds the station: a managed station of the details pane. */
export function hierarchyWithStation(station: CircuitStationStatus): DetailNode[] {
  return [
    {
      type: 'panel',
      id: 'pnl_test',
      name: 'Main',
      breakerRatingAmps: 400,
      voltageV: 230,
      phases: 3,
      maxContinuousKw: 220,
      safetyMarginKw: 0,
      oversubscriptionRatio: 1,
      currentDrawKw: 0,
      availableKw: 220,
      utilization: 0,
      totalConnectedKw: 0,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      circuits: [
        {
          id: 'cir_test',
          name: 'Circuit 1',
          breakerRatingAmps: 100,
          maxContinuousKw: 55,
          currentDrawKw: 0,
          availableKw: 55,
          unmanagedLoads: [],
          stations: [station],
        },
      ],
      childPanels: [],
      unmanagedLoads: [],
    },
  ];
}
