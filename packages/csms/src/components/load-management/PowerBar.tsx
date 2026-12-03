// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { formatNumber } from '@/lib/formatting';
import type { FormulaText } from './formula-text';
import { FormulaFigure } from './FormulaLabel';

interface PowerBarProps {
  currentKw: number;
  limitKw: number;
  maxKw: number;
  label?: string;
  /**
   * Battery and solar supply credited on top of the grid capacity, kW. Drawn
   * as its own segment after `maxKw`, so the grid capacity and the local
   * supply read apart.
   */
  creditKw?: number;
  /** Unit of the figures: kW (the default) or A (a unit box against its fuse). */
  unit?: 'kW' | 'A';
  /** The calculations of the shown figures, each behind the help icon of its label. */
  tips?: {
    current?: FormulaText | readonly FormulaText[] | null;
    limit?: FormulaText | readonly FormulaText[] | null;
    max?: FormulaText | readonly FormulaText[] | null;
  };
  /** False draws the bar alone, for a summary whose text already states the figures. */
  showFigures?: boolean;
  /**
   * How the bar is colored: `capacity` (default) warns from 80 percent of the limit and turns red
   * from 95; `limit` stays green up to the limit and turns red only above it, for a station that
   * load management holds at its limit.
   */
  colorScale?: 'capacity' | 'limit';
}

// Draw, Limit and Max share one row on every width: each "Label value" stays on one line and
// wraps the value under its label only when its column is too narrow.
const FIGURE_CELL = {
  start: 'flex min-w-0 flex-wrap items-center justify-start gap-x-1 text-left',
  center: 'flex min-w-0 flex-wrap items-center justify-center gap-x-1 text-center',
  end: 'flex min-w-0 flex-wrap items-center justify-end gap-x-1 text-right',
} as const;

function getBarColor(percentage: number): string {
  if (percentage >= 95) return 'bg-destructive';
  if (percentage >= 80) return 'bg-warning';
  return 'bg-success';
}

/** Green while the draw is at or below the limit as shown (one decimal), red above it. */
function getLimitBarColor(currentKw: number, usableKw: number): string {
  if (usableKw <= 0) return 'bg-success';
  const shown = (value: number): number => Math.round(value * 10);
  return shown(currentKw) > shown(usableKw) ? 'bg-destructive' : 'bg-success';
}

export function PowerBar({
  currentKw,
  limitKw,
  maxKw,
  label,
  creditKw = 0,
  unit = 'kW',
  tips,
  showFigures = true,
  colorScale = 'capacity',
}: PowerBarProps): React.JSX.Element {
  const { t } = useTranslation();
  const figure = (value: number): string => `${formatNumber(value, 1)} ${unit}`;
  const credit = creditKw > 0 ? creditKw : 0;
  const effectiveMax = maxKw > 0 ? maxKw : Math.max(currentKw, limitKw, 1);
  const total = effectiveMax + credit;
  const currentPercent = Math.min(100, (currentKw / total) * 100);
  const limitPercent = limitKw > 0 ? Math.min(100, (limitKw / total) * 100) : 0;
  const gridPercent = (effectiveMax / total) * 100;
  const usableKw = limitKw > 0 ? limitKw + credit : 0;
  const usagePercent = usableKw > 0 ? (currentKw / usableKw) * 100 : 0;

  return (
    <div className="space-y-1">
      {label != null && <p className="text-xs text-muted-foreground">{label}</p>}
      <div className="relative h-6 w-full rounded-sm bg-muted overflow-hidden">
        {credit > 0 && (
          <div
            data-testid="power-bar-credit"
            className="absolute top-0 h-full bg-info/25 border-l-2 border-info"
            style={{ left: `${String(gridPercent)}%`, width: `${String(100 - gridPercent)}%` }}
          />
        )}
        <div
          className={cn(
            'relative h-full rounded-l-sm transition-all duration-500',
            colorScale === 'limit'
              ? getLimitBarColor(currentKw, usableKw)
              : getBarColor(usagePercent),
          )}
          style={{ width: `${String(currentPercent)}%` }}
        />
        {limitPercent > 0 && (
          // At the right end (a limit equal to the maximum) the line is pinned inside the bar:
          // drawn at left 100% it falls outside the clipped box and never shows.
          <div
            className="absolute top-0 h-full w-0.5 border-l-2 border-dashed border-foreground/50"
            data-testid="power-bar-limit"
            style={limitPercent >= 100 ? { right: 0 } : { left: `${String(limitPercent)}%` }}
          />
        )}
      </div>
      {showFigures && (
        <div
          className="grid grid-cols-3 gap-x-2 text-xs text-muted-foreground"
          data-testid="power-bar-figures"
        >
          <FormulaFigure
            className={FIGURE_CELL.start}
            label={t('loadManagement.barDraw')}
            tip={tips?.current}
          >
            {figure(currentKw)}
          </FormulaFigure>
          {limitKw > 0 || (limitKw === 0 && maxKw > 0) ? (
            <FormulaFigure
              className={FIGURE_CELL.center}
              label={t('loadManagement.barLimit')}
              tip={tips?.limit}
            >
              {figure(limitKw)}
            </FormulaFigure>
          ) : (
            <span aria-hidden="true" />
          )}
          {maxKw > 0 ? (
            <FormulaFigure
              className={FIGURE_CELL.end}
              label={t('loadManagement.barMax')}
              tip={tips?.max}
            >
              {figure(maxKw)}
            </FormulaFigure>
          ) : (
            <span aria-hidden="true" />
          )}
        </div>
      )}
      {showFigures && credit > 0 && (
        <div className="flex justify-end text-xs text-info">
          <FormulaFigure label={t('loadManagement.barLocalSupply')} tip={null}>
            {figure(credit)}
          </FormulaFigure>
        </div>
      )}
    </div>
  );
}
