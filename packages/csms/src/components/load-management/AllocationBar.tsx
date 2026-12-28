// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FormulaText } from './formula-text';
import { PowerBar } from './PowerBar';

/**
 * The one bar of a value against its limit on the Load Management tab: the
 * value, then Limit and Max (both the limit), on one row under the bar. Used
 * for node capacities, the station Allocated row, the station limit summary of
 * a station without units and each unit box row.
 */
export function AllocationBar({
  value,
  limit,
  max = limit,
  unit = 'kW',
  creditKw = 0,
  valueTip = null,
  limitTip = null,
  showFigures = true,
}: {
  value: number;
  limit: number;
  /** The full capacity, when the limit is below it (a safety margin). */
  max?: number;
  unit?: 'kW' | 'A';
  /** Battery and solar supply on top of the capacity (see PowerBar). */
  creditKw?: number;
  valueTip?: FormulaText | readonly FormulaText[] | null;
  limitTip?: FormulaText | readonly FormulaText[] | null;
  /** False draws the bar alone (see PowerBar). */
  showFigures?: boolean;
}): React.JSX.Element {
  return (
    <div data-testid="allocation-bar">
      <PowerBar
        currentKw={value}
        limitKw={limit}
        maxKw={max}
        unit={unit}
        creditKw={creditKw}
        tips={{ current: valueTip, limit: limitTip, max: limitTip }}
        showFigures={showFigures}
      />
    </div>
  );
}
