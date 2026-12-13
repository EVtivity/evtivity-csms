// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createContext, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { ArrowDown, ArrowRight, ArrowUp, ArrowUpRight } from 'lucide-react';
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

/**
 * True inside a row of stat tiles (the Dashboard `StatGrid`): each tile then spans
 * three rows of the row's grid as a subgrid (header, value, hint), so every tile of
 * a row has one height, the titles start at the top, the values share a line and
 * the hints start level, whatever wraps in a neighbour.
 */
export const StatTileRowContext = createContext(false);

/** The Card classes of a tile in a `StatTileRowContext` row: three subgrid rows. */
export const STAT_TILE_ROW_CLASS = 'row-span-3 grid grid-rows-subgrid gap-0';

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
  /**
   * The list this stat counts: the whole tile becomes one link to it (hover and
   * focus ring on the tile, a small arrow in the header corner, no visible link text).
   */
  linkTo?: string | undefined;
  /**
   * Screen-reader text after the label in the link's name ("View Invoices"), so the
   * name says where the tile leads. Never shown.
   */
  linkLabel?: string | undefined;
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
          // Above a linked tile's link layer, so its tooltip still opens.
          'relative z-10 inline-flex cursor-default items-center',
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
 * value, always in the shared `Card` with the `stat` header. With `linkTo` the whole
 * tile is one link: the label is the link and its `after:` layer covers the card, so
 * the info and delta tooltips and a Retry button sit above it (`relative z-10`).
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
  linkTo,
  linkLabel,
  className,
  testId,
}: StatTileProps): React.JSX.Element {
  const inRow = useContext(StatTileRowContext);
  const linked = linkTo != null;
  const arrow = linked ? (
    <ArrowUpRight
      aria-hidden="true"
      data-testid="stat-tile-link-arrow"
      className="h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground"
    />
  ) : null;
  return (
    <Card
      className={cn(
        inRow ? STAT_TILE_ROW_CLASS : 'flex flex-col',
        linked &&
          'group relative transition-colors hover:bg-accent has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring',
        className,
      )}
      data-testid={testId}
    >
      <CardHeader variant="stat" className={cn(inRow && 'self-start')}>
        <CardTitle variant="stat">
          {linked ? (
            <Link
              to={linkTo}
              className="focus-visible:outline-hidden after:absolute after:inset-0 after:rounded-lg"
            >
              {label}
              {linkLabel != null && <span className="sr-only">{`, ${linkLabel}`}</span>}
            </Link>
          ) : (
            label
          )}
          {info != null && (
            <span className="relative z-10 inline-flex">
              <InfoTooltip content={<div className="max-w-56">{info}</div>} />
            </span>
          )}
        </CardTitle>
        {icon != null && arrow != null ? (
          <div className="flex shrink-0 items-center gap-2">
            {icon}
            {arrow}
          </div>
        ) : (
          (icon ?? arrow)
        )}
      </CardHeader>
      <CardContent className="@container pb-0">
        {state?.isLoading === true ? (
          <LoadingState />
        ) : state?.isError === true ? (
          <div className="relative z-10">
            <ErrorState onRetry={state.onRetry} />
          </div>
        ) : delta == null ? (
          <p className={cn(STAT_VALUE_CLASS, TONE[tone])}>{value}</p>
        ) : (
          // The arrow wraps below the value when the card is too narrow.
          <div className={cn(STAT_VALUE_CLASS, 'flex flex-wrap items-center gap-x-2')}>
            <span className={TONE[tone]}>{value}</span>
            <DeltaArrow {...delta} />
          </div>
        )}
      </CardContent>
      {/* The third row: hint and extra content, empty while the value loads or failed. */}
      <div className="px-6 pb-6" data-slot="stat-tile-footer">
        {state?.isLoading !== true && state?.isError !== true && (
          <>
            {hint != null && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
            {children != null && <div className="mt-2 space-y-2">{children}</div>}
          </>
        )}
      </div>
    </Card>
  );
}
