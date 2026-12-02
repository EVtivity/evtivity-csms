// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { formatNumber } from '@/lib/formatting';
import type { FormulaText } from './formula-text';
import { FormulaFigure } from './FormulaLabel';
import { drawPercent, drawPercentFormula } from './infrastructure-formulas';

/**
 * A capacity with the draw merged in, "213.8 kW · Draw 0.0 kW (0%)". The
 * capacity's calculation sits on the label of the row that shows it (`tip` of
 * `FactRow` or `FactPair`), the draw's on its Draw label.
 */
export function CapacityValue({
  capacityKw,
  drawKw,
  drawTip,
}: {
  capacityKw: number;
  drawKw: number;
  drawTip: FormulaText | null;
}): React.JSX.Element {
  const { t } = useTranslation();
  const percentTip = drawPercentFormula(t, drawKw, capacityKw);
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1">
      <span className="tabular-nums">{`${formatNumber(capacityKw, 1)} kW`}</span>
      <span aria-hidden="true">·</span>
      <FormulaFigure
        label={t('loadManagement.barDraw')}
        tip={drawTip == null ? percentTip : [drawTip, percentTip]}
      >
        {t('loadManagement.drawValue', {
          kw: formatNumber(drawKw, 1),
          percent: String(drawPercent(drawKw, capacityKw)),
        })}
      </FormulaFigure>
    </span>
  );
}
