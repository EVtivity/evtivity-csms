// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowRight, ArrowUp } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorState, LoadingState } from '@/components/ui/content-state';
import { InfoTooltip } from '@/components/ui/info-tooltip';
import { formatNumberUpTo } from '@/lib/formatting';
import { cn } from '@/lib/utils';

/**
 * A stat value stays on one line, so its size follows the card, not the viewport:
 * the card content is a size container (text-base, text-lg from 6.5rem, text-2xl
 * from 9rem of content width).
 */
export const STAT_VALUE_CLASS =
  'text-base @min-[6.5rem]:text-lg @min-[9rem]:text-2xl font-bold whitespace-nowrap';

export type StatTileTone = 'default' | 'success' | 'warning' | 'destructive' | 'muted';

const TONE: Record<StatTileTone, string> = {
  default: '',
  success: 'text-success',
  warning: 'text-warning-text',
  destructive: 'text-destructive',
  muted: 'text-muted-foreground',
};

/** The change of a stat since the comparison day, drawn as an arrow beside the value. */
export interface StatTileDelta {
  /** The change in percent (0: no change). */
  value: number;
  /** The compared period, in the arrow's tooltip ("today vs yesterday"). */
  range: string;
  /** A rise is good (green) unless false (faults: a rise is red). */
  positiveIsGood?: boolean | undefined;
}

/** The query behind the value: its loading mark or load error (with Retry) replace the value. */
export interface StatTileState {
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
}

interface StatTileProps {
  /** The stat name, in the stat card header. */
  label: React.ReactNode;
  value: React.ReactNode;
  /** The value color. */
  tone?: StatTileTone | undefined;
  /** An icon on the right of the header. */
  icon?: React.ReactNode;
  /** A help text behind an info icon beside the label. */
  info?: React.ReactNode;
  /** A small muted line under the value (a count, a note). */
  hint?: React.ReactNode;
  /** The day-over-day change arrow beside the value; none when null. */
  delta?: StatTileDelta | null | undefined;
  /** The query state of the value. */
  state?: StatTileState | undefined;
  /** Content under the value and hint, such as a sparkline. */
  children?: React.ReactNode;
  className?: string | undefined;
  testId?: string | undefined;
}

function DeltaArrow({ value, range, positiveIsGood = true }: StatTileDelta): React.JSX.Element {
  const { t } = useTranslation();
  const isPositive = value > 0;
  const isNegative = value < 0;
  const isGood = positiveIsGood ? isPositive : isNegative;
  const isBad = positiveIsGood ? isNegative : isPositive;
  const text =
    value === 0
      ? t('dashboard.deltaNoChange', { range })
      : t('dashboard.deltaChange', {
          value: `${isPositive ? '+' : ''}${formatNumberUpTo(value, 1)}`,
          range,
        });
  const Icon = isPositive ? ArrowUp : isNegative ? ArrowDown : ArrowRight;
  return (
    <InfoTooltip content={<div className="whitespace-nowrap">{text}</div>} showOnMobile>
      <span
        className={cn(
          'inline-flex cursor-default items-center',
          isGood ? 'text-success' : isBad ? 'text-destructive' : 'text-muted-foreground',
        )}
        data-testid="stat-delta"
      >
        <Icon className="h-4 w-4" />
      </span>
    </InfoTooltip>
  );
}

/**
 * A stat tile (owner decision 11 of the UI consolidation): a muted label over a bold
 * value, always in the shared `Card` with the `stat` header.
 */
export function StatTile({
  label,
  value,
  tone = 'default',
  icon,
  info,
  hint,
  delta,
  state,
  children,
  className,
  testId,
}: StatTileProps): React.JSX.Element {
  return (
    <Card className={className} data-testid={testId}>
      <CardHeader variant="stat">
        <CardTitle variant="stat">
          {label}
          {info != null && <InfoTooltip content={<div className="max-w-56">{info}</div>} />}
        </CardTitle>
        {icon}
      </CardHeader>
      <CardContent className="@container">
        {state?.isLoading === true ? (
          <LoadingState />
        ) : state?.isError === true ? (
          <ErrorState onRetry={state.onRetry} />
        ) : (
          <>
            {delta == null ? (
              <p className={cn(STAT_VALUE_CLASS, TONE[tone])}>{value}</p>
            ) : (
              // The arrow wraps below the value when the card is too narrow.
              <div className={cn(STAT_VALUE_CLASS, 'flex flex-wrap items-center gap-x-2')}>
                <span className={TONE[tone]}>{value}</span>
                <DeltaArrow {...delta} />
              </div>
            )}
            {hint != null && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
            {children != null && <div className="mt-2 space-y-2">{children}</div>}
          </>
        )}
      </CardContent>
    </Card>
  );
}
