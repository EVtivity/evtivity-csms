// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ContinuousLoad } from '@evtivity/load-rules/load-allocation';

interface UnitBudgetValue {
  kind: 'ac' | 'dc';
  maxCurrentA: number | null;
  phases: number | null;
  maxPowerKw: number | null;
  /** Continuous Load (%) set on the box; null uses the site country default. */
  continuousLoadPercent?: number | null;
  /** The Continuous Load (%) in force: set on the box, else the site country default. */
  continuousLoad?: ContinuousLoad | null;
}

/** A unit of `GET /v1/sites/:id/stations/:stationId/unit-budgets`. */
export interface UnitBudgetUnit {
  unitId: string;
  name: string;
  /** The status the unit shows: the station status rule over its EVSEs. */
  status?: string;
  evseNumbers: number[];
  chargingKind: 'ac' | 'dc' | 'mixed' | null;
  budget: UnitBudgetValue | null;
}

export function unitBudgetsQueryKey(siteId: string, stationId: string): unknown[] {
  return ['sites', siteId, 'load-management', 'unit-budgets', stationId];
}
