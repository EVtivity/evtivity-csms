// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
  unit = 'kW',
  valueTip = null,
  limitTip = null,
  showFigures = true,
}: {
  value: number;
  limit: number;
  unit?: 'kW' | 'A';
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
        maxKw={limit}
        unit={unit}
        tips={{ current: valueTip, limit: limitTip, max: limitTip }}
        showFigures={showFigures}
      />
    </div>
  );
}
